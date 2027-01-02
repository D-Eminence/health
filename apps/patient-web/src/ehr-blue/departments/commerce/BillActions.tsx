import { formatDateTime } from '@hid/ui/display'
import { useId, useRef, useState, type ReactNode } from 'react'
import { Ban, CircleCheck, Clock, Plus, Printer, Undo2, UserRound, X } from 'lucide-react'
import { Segmented } from '../../../kasuwa/interactive'
import { ConfirmSheet, ClosedSheet } from '../../../kasuwa/parts'
import { Alert, Button, Field, Input, Select, Textarea, cx } from '../../../kasuwa/ui'
import { useToast } from '../../../kasuwa/toast'
import { useFocusById } from '../../../staff/focus'
import { wholeNumber } from '../../../typedNumber'
import { useDeptAccess } from '../parts/access'
import {
  BILL_LINE_WORDS, commerce, dayTills, KIND_LABEL, METHOD_LABEL, billName, lineHoldsCover, voidTakesTill,
  type Bill, type BillLine, type BillPayerInput, type CatalogueItem, type CommerceResult, type Hmo, type HmoCover, type ListPage, type Payment, type PaymentSettings, type Till,
} from './api'
import { useAttemptKey } from './attemptKey'
import { refundedSale } from './billState'
import { RefundedNote, WaitingNote } from './ConfirmNote'
import { LIMITS, namesField, NOT_ACCEPTED } from './limits'
import { naira } from './money'
import { NotSaved } from './NotSaved'
import { NOT_SET_UP_UNSAVED } from './NotSwitchedOn'
import { reasonOf, useStillUnsure } from './stillUnsure'
import {
  canChoosePayer, HMO_REFERENCE_WORDS, HMO_WHOLE_BILL, hmoReferenceOk, labWork, otherPayer, PAYER_NOT_KNOWN, payerNote, payerOf, paysAsSent, referredTest,
} from './payer'
import { holdPayerUnsure, payerUnsure, settlePayer, usePayerUnsure } from './payerUnsure'
import { useCommerceRead } from './useCommerceRead'

/**
 * What can be done to one bill (hid-system BILL-1), each behind the code the backend checks and through a confirmation
 * that says what it does: confirm a transfer arrived, cancel a payment (a refund is a cancelled payment with "Refund:
 * …", BILL-4; a waiver took no money, so it is only cancelled, never refunded), cancel HMO cover, add or cancel a line,
 * "Bill follows" for an emergency, choose who pays while nothing was recorded, cancel a bill with nothing paid, and print
 * a payment's receipt. The backend refuses
 * the person who took a payment from cancelling or confirming it (SECOND_PERSON_REQUIRED); its words are shown as they
 * come. With a day per till, a payment is cancelled or refunded at a till, whose day records it. An action refused
 * because someone changed the bill meanwhile has the bill read again (`onStale`), and is sent again only when pressed
 * again, with the version read. One whose answer was lost is looked for on the bill read again (savedOn): found there, its
 * sheet closes and the page says it was saved; it is never called "not saved" only because no answer came.
 */

type Sheet =
  | { kind: 'confirm'; payment: Payment }
  | { kind: 'void-payment'; payment: Payment }
  | { kind: 'cancel-cover'; cover: HmoCover }
  | { kind: 'cancel-line'; line: BillLine }
  | { kind: 'void-bill' }
  | { kind: 'defer' }
  | { kind: 'add-line' }
  | { kind: 'payer' }

const REASON_MIN = 8
const REASON_MAX = 500
/** A refund is sent as "Refund: " and the reason, and the server takes 500 characters in all. */
const REFUND_PREFIX = 'Refund: '
/**
 * A payment's cancel button: money taken can be given back (a refund) or have been recorded by mistake; a waiver took no
 * money, so it is only ever cancelled, never refunded.
 */
const voidWord = (payment: Pick<Payment, 'method'>) => voidTakesTill(payment) ? 'Cancel or refund' : 'Cancel waiver'
/** Refused because the bill changed since it was read: it is read again at once, so the words say so. */
const BILL_CHANGED = 'Someone else changed this bill meanwhile. It has been read again: check it, then try again.'

export function BillActions({ bill, settings = null, onSettingsStale, onChanged, onPrint, onStale }: {
  readonly bill: Bill
  /** The payment setup: with a day per till, the tills a cancelled payment is recorded at. */
  readonly settings?: PaymentSettings | null
  /** The payment setup may not be as it was read: an HMO chosen from it is no longer in use. */
  readonly onSettingsStale?: () => void
  /** The bill as saved, put in its place at once. */
  readonly onChanged: (bill: Bill) => void
  /** Print one payment's receipt. */
  readonly onPrint?: (payment: Payment) => void
  /** The bill may not be as it was read (changed since, or an answer was lost): read it again, null when it can't be. */
  readonly onStale?: () => Promise<Bill | null>
}) {
  const { facilityId, permissions } = useDeptAccess()
  const unsure = usePayerUnsure(facilityId, bill.id)
  const focus = useFocusById()
  const payerId = `bill-payer-${bill.id}`
  const [sheet, setSheetTo] = useState<Sheet | null>(null)
  /** What became of an action whose answer was lost, until the next one is opened. */
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const setSheet = (next: Sheet | null) => { setSheetTo(next); setOutcome(null) }
  const can = (code: string) => permissions.includes(code)
  const open = bill.status !== 'void'
  const payments = bill.payments.filter(payment => !payment.voided)
  const covers = (bill.hmoCovers ?? []).filter(cover => cover.status === 'pending_claim')
  const lines = bill.lines.filter(line => !line.cancelled)
  const reversed = bill.lines.filter(line => line.dispensingReversed).map(line => line.name)
  const refundDue = bill.refundDueKobo ?? 0
  const coverOver = bill.coverOverKobo ?? 0
  const nothingTaken = payments.length === 0 && covers.length === 0

  return <section aria-labelledby={`bill-actions-${bill.id}`} className="flex flex-col gap-4">
    <h3 id={`bill-actions-${bill.id}`} className="m-0 text-title-3 text-ink">On this bill</h3>
    {outcome ? <Alert size="sm" intent={outcome.saved ? 'success' : 'warning'} title={outcome.title}>{outcome.text}</Alert> : null}
    {bill.deferred ? <Alert size="sm" intent="info" title="Bill follows">
      {bill.deferred.reason === 'unknown_patient' ? 'An unknown patient: served first, billed when they are identified.'
        : bill.deferred.reason === 'emergency' ? 'An emergency: served first, billed later. It can still be paid.' : 'Admitted: billed at discharge.'}
    </Alert> : null}
    {open ? <WaitingNote bill={bill} canConfirm={can('billing.payment.confirm')} /> : null}
    {refundedSale(bill) ? <RefundedNote here canCancel={can('billing.bill.adjust')} /> : null}
    {open && refundDue > 0 ? <Alert size="sm" intent="warning" live={false} title={<>Refund due <span className="tabular">{naira(refundDue)}</span></>}>
      {reversed.length > 0 ? <>The dispensing of {reversed.join(', ')} was reversed, so it is off the bill. </> : null}
      <span className="tabular">{naira(refundDue)}</span> was paid beyond what this bill now comes to. Give it back: choose
      Cancel or refund on the payment, then take again anything still owed.
    </Alert> : null}
    {open && coverOver > 0 ? <Alert size="sm" intent="warning" live={false} title="HMO cover or waiver is more than the bill">
      {reversed.length > 0 ? <>The dispensing of {reversed.join(', ')} was reversed, so it is off the bill. </> : null}
      The HMO cover or waiver is <span className="tabular">{naira(coverOver)}</span> more than this bill now comes to. Cancel
      it and record the right amount.
    </Alert> : null}

    {/* The button pressed can be gone after it: the keyboard then goes to what is said of who pays. */}
    <WhoPays id={payerId} bill={bill} onChoose={canChoosePayer(bill, permissions) ? () => setSheet({ kind: 'payer' }) : null}
      unsure={unsure} onReadAgain={async () => { await onStale?.(); focus(payerId, true) }} />

    {payments.length > 0 ? <ul aria-label="Payments" className="m-0 flex list-none flex-col divide-y divide-line rounded-lg p-0 ring-1 ring-line">
      {payments.map(payment => <li key={payment.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
        <span className="min-w-0 text-sm">
          <span className="block font-medium text-ink">{METHOD_LABEL[payment.method] ?? 'Payment'} <span className="tabular">{naira(payment.amountKobo)}</span>
            {payment.status === 'pending_check' ? <span className="font-normal text-ink-2"> · Waiting for check</span> : null}</span>
          <span className="block text-caption text-ink-3">{payment.receiptNumber ? `${payment.receiptNumber} · ` : ''}{payment.receivedBy} · {formatDateTime(payment.receivedAt)}</span>
        </span>
        <span className="flex flex-wrap gap-2">
          {payment.status === 'pending_check' && can('billing.payment.confirm') && open
            ? <Button size="sm" variant="soft" icon={CircleCheck} onClick={() => setSheet({ kind: 'confirm', payment })}>Confirm transfer</Button> : null}
          {onPrint && payment.receiptNumber ? <Button size="sm" icon={Printer} onClick={() => onPrint(payment)}>Receipt</Button> : null}
          {can('billing.payment.void') ? <Button size="sm" icon={Undo2} onClick={() => setSheet({ kind: 'void-payment', payment })}
            aria-label={`${voidWord(payment)}: ${voidTakesTill(payment) ? `${METHOD_LABEL[payment.method] ?? 'Payment'} ` : ''}${naira(payment.amountKobo)}`}>{voidWord(payment)}</Button> : null}
        </span>
      </li>)}
    </ul> : null}

    {covers.length > 0 ? <ul aria-label="HMO to pay" className="m-0 flex list-none flex-col divide-y divide-line rounded-lg p-0 ring-1 ring-line">
      {covers.map(cover => <li key={cover.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
        <span className="min-w-0 text-sm">
          <span className="block font-medium text-ink">HMO to pay · {cover.hmoName} <span className="tabular">{naira(cover.amountKobo)}</span></span>
          <span className="block text-caption text-ink-3">Owed by the HMO, not paid · code {cover.approvalCode} · {cover.recordedBy}</span>
        </span>
        {can('billing.payment.void') ? <Button size="sm" icon={X} onClick={() => setSheet({ kind: 'cancel-cover', cover })}
          aria-label={`Cancel HMO cover: ${cover.hmoName} ${naira(cover.amountKobo)}`}>Cancel HMO cover</Button> : null}
      </li>)}
    </ul> : null}

    {open && can('billing.bill.adjust') && lines.length > 0 ? <ul aria-label="Lines" className="m-0 flex list-none flex-col divide-y divide-line rounded-lg p-0 ring-1 ring-line">
      {lines.map(line => <li key={line.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <span className="min-w-0 text-sm text-ink">{line.quantity > 1 ? `${line.quantity} × ` : ''}{line.name} · <span className="tabular">{naira(line.totalKobo)}</span>
          {line.dispensingReversed ? <span className="text-warn-ink"> · dispensing reversed</span> : null}
          {(line.hmoCoveredKobo ?? 0) > 0 ? <span className="text-ink-2"> · HMO to pay <span className="tabular">{naira(line.hmoCoveredKobo!)}</span></span> : null}
          {(line.waivedKobo ?? 0) > 0 ? <span className="text-ink-2"> · Waived <span className="tabular">{naira(line.waivedKobo!)}</span></span> : null}</span>
        <Button size="sm" variant="ghost" icon={X} aria-label={`Cancel line: ${line.name}`} onClick={() => setSheet({ kind: 'cancel-line', line })}>Cancel line</Button>
      </li>)}
    </ul> : null}

    {open ? <div className="flex flex-wrap gap-2">
      {can('billing.bill.create') ? <Button icon={Plus} onClick={() => setSheet({ kind: 'add-line' })}>Add an item</Button> : null}
      {can('billing.bill.defer') && !bill.deferred && bill.dueKobo > 0
        ? <Button icon={Clock} onClick={() => setSheet({ kind: 'defer' })}>Emergency: bill follows</Button> : null}
      {can('billing.bill.adjust') && nothingTaken ? <Button icon={Ban} onClick={() => setSheet({ kind: 'void-bill' })}>Cancel bill</Button> : null}
    </div> : <p className="m-0 text-sm text-ink-2">This bill was cancelled. It keeps its number.</p>}

    {sheet ? <ActionSheet bill={bill} sheet={sheet} tills={dayTills(settings)} hmos={settings?.hmos} onStale={onStale} onSettingsStale={onSettingsStale}
      onClose={() => {
        setSheet(null)
        if (sheet.kind !== 'payer') return
        focus(payerId, true)
        if (facilityId && payerUnsure(facilityId, bill.id)) void onStale?.()
      }} onDone={next => { setSheet(null); onChanged(next); if (sheet.kind === 'payer') focus(payerId, true) }}
      onFound={found => { setSheet(null); setOutcome(found); if (sheet.kind === 'payer') focus(payerId, true) }} /> : null}
  </section>
}

/**
 * Who pays the bill, where the answer says so, and the button that changes it. A bill a facility or an HMO pays says not to
 * ask the patient; one whose referred test came off, or may have, while the facility is still named says to check (point 8).
 * While a choice was sent and never answered (`unsure`), nobody is named until the bill is read.
 */
function WhoPays({ id, bill, onChoose, unsure, onReadAgain }: {
  readonly id: string; readonly bill: Bill; readonly onChoose: (() => void) | null; readonly unsure: boolean; readonly onReadAgain: () => void
}) {
  const payer = payerOf(bill)
  if (!payer) return null
  if (unsure) return <div id={id} role="group" aria-label="Who pays" tabIndex={-1} className="outline-none">
    <Alert size="sm" intent="warning" title={PAYER_NOT_KNOWN} action={<Button size="sm" onClick={onReadAgain}>Try again</Button>}>
      Health ID didn’t answer. Don’t ask for this money before the bill is read again.</Alert>
  </div>
  const other = otherPayer(bill)
  const note = payerNote(bill)
  return <>
    {note?.check ? <Alert size="sm" intent="warning" live={false}>{note.words}</Alert> : null}
    <div id={id} role="group" aria-label="Who pays" tabIndex={-1} className="outline-none flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2.5 ring-1 ring-line">
      <span className="min-w-0 flex-[1_1_10rem] text-sm">
        <span className="block text-caption text-ink-3">Who pays</span>
        <span className="block break-words font-medium text-ink">{other ?? 'The patient'}</span>
        {payer.kind === 'referring_facility' ? <span className="block text-caption text-ink-3">The facility that referred the test</span> : null}
        {payer.kind === 'hmo' ? <span className="block break-words text-caption text-ink-3">HMO{payer.hmo?.reference ? ` · reference ${payer.hmo.reference}` : ''}</span> : null}
        {other && !note?.check && bill.status !== 'void' && bill.dueKobo > 0 ? <span className="mt-1 block text-ink-2">Don’t ask the patient for this money.</span> : null}
      </span>
      {onChoose ? <Button size="sm" icon={UserRound} onClick={onChoose}>Change who pays</Button> : null}
    </div>
  </>
}

/**
 * The same sheet as "Change who pays" on the bill, over the payment drawer.
 */
export function WhoPaysSheet({ bill, settings, onSettingsStale, onClose, onDone, onStale, onFound }: {
  readonly bill: Bill; readonly settings: PaymentSettings | null; readonly onSettingsStale: () => void; readonly onClose: () => void; readonly onDone: (bill: Bill) => void
  readonly onStale: () => Promise<Bill | null>
  /** Saved after all, though its answer was lost: the bill read again names the payer that was sent. */
  readonly onFound: () => void
}) {
  return <ActionSheet bill={bill} sheet={{ kind: 'payer' }} tills={[]} hmos={settings?.hmos} onStale={onStale} onSettingsStale={onSettingsStale} onClose={onClose} onDone={onDone} onFound={onFound} />
}

/** What the bill, read again after a lost answer, says of the action that was sent. */
interface Outcome { readonly saved: boolean; readonly title: string; readonly text: string }
/** An action as it was sent, and the lines the bill had before it. */
interface Sent {
  readonly what: string; readonly version: number; readonly known: ReadonlySet<string>
  readonly reason: string; readonly item: CatalogueItem | null; readonly quantity: number; readonly payer: BillPayerInput | null
}
/** Finds an action on the bill read since it was sent; null when the bill doesn't have it. */
function savedOn(bill: Bill, sheet: Sheet, sent: Sent): Outcome | null {
  const lost = 'The answer was lost on the way, but it was saved.'
  const saved = (text = `${lost} Don’t do it again.`): Outcome => ({ saved: true, title: DONE[sheet.kind], text })
  switch (sheet.kind) {
    case 'confirm':
    case 'void-payment': {
      const payment = bill.payments.find(entry => entry.id === sheet.payment.id)
      if (payment?.voided) {
        const refund = sent.reason.startsWith(REFUND_PREFIX)
        if (sheet.kind === 'void-payment' && payment.voidReason?.trim() === sent.reason) return { ...saved(refund ? `${lost} Don’t give the money back twice.` : undefined),
          title: voidTakesTill(payment) ? DONE['void-payment'] : WAIVER_DONE }
        const who = payment.voidedBy ?? 'Someone'
        return { saved: false, title: 'This payment was already cancelled', text: `${who} has cancelled or refunded it.${refund ? ' Ask them before you give any money back.' : ''}` }
      }
      return sheet.kind === 'confirm' && payment?.status === 'confirmed' ? saved() : null
    }
    case 'cancel-cover': return bill.hmoCovers?.some(cover => cover.id === sheet.cover.id && cover.status === 'cancelled') ? saved() : null
    case 'cancel-line': return bill.lines.some(line => line.id === sheet.line.id && line.cancelled) ? saved() : null
    case 'void-bill': return bill.status === 'void' ? saved() : null
    case 'defer': return bill.deferred ? saved() : null
    case 'payer': return sent.payer && paysAsSent(bill, sent.payer) ? saved() : null
    case 'add-line': {
      const line = bill.lines.find(entry => !sent.known.has(entry.id) && entry.catalogueItemId === sent.item?.id && entry.quantity === sent.quantity)
      if (!line) return null
      return line.cancelled ? { saved: false, title: 'Someone took this item off again', text: `${line.name} was added, and its line has been cancelled since.` }
        : saved(`The answer was lost on the way, but ${line.quantity} × ${line.name} is on the bill. Don’t add it again.`)
    }
  }
}

/**
 * One action's confirmation, with its reason where it needs one. The same action sent again (its answer was lost) goes
 * with the same Idempotency-Key, so it is done once; one with other words, or on the version read since, gets its own.
 */
function ActionSheet({ bill, sheet, tills, hmos = [], onStale, onSettingsStale, onClose, onDone, onFound }: {
  readonly bill: Bill; readonly sheet: Sheet; readonly tills: readonly Till[]
  /** The payment setup's HMOs, for who pays: only those in use are offered. */
  readonly hmos?: readonly Hmo[]
  readonly onStale?: () => Promise<Bill | null>
  readonly onSettingsStale?: () => void
  readonly onClose: () => void; readonly onDone: (bill: Bill) => void
  /** The answer was lost, and the bill read again says what became of it. */
  readonly onFound: (outcome: Outcome) => void
}) {
  const { facilityId } = useDeptAccess()
  const ids = useId()
  const toast = useToast()
  const focus = useFocusById()
  const keyFor = useAttemptKey()
  const stillUnsure = useStillUnsure()
  /**
   * The request whose answer was lost, until an answer settles it (stillUnsure.ts). The bill is read again behind the
   * sheet, which may move its version on; pressed again, the same request goes with the version and key it had, so the
   * server answers it as saved instead of doing it twice (an item added to the bill a second time).
   */
  const unanswered = useRef<Sent | null>(null)
  /** While it isn’t known: whether the bill could be read since, and doesn't have it. */
  const [lost, setLost] = useState<'unread' | 'not on it' | null>(null)
  /** The server refused what was typed in a box, until it is typed in again. */
  const [refused, setRefused] = useState<'reason' | 'till' | 'item' | 'payer' | null>(null)
  const [reason, setReason] = useState('')
  const [refund, setRefund] = useState<'refund' | 'cancel'>('refund')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** Refused for good: no other choice of payer would be taken either, so only Close is left. */
  const [over, setOver] = useState(false)
  const [tried, setTried] = useState(false)
  const [item, setItem] = useState<CatalogueItem | null>(null)
  const [quantity, setQuantity] = useState('1')
  const [tillPicked, setTillPicked] = useState('')
  const [payer, setPayer] = useState<PayerChoice>(() => {
    const now = payerOf(bill)
    return { kind: now?.kind ?? 'patient', hmoId: now?.hmo?.id ?? '', reference: now?.hmo?.reference ?? '' }
  })
  const payers = payerOptions(bill, hmos)
  const payerProblem = sheet.kind !== 'payer' ? null
    // The payer named now may be one that can no longer be chosen (its test came off): nothing is chosen for the user then.
    : !payers.some(option => option.kind === payer.kind) ? { at: 'kind' as const, words: 'Choose who pays.' }
    : payer.kind === 'hmo' ? !hmos.some(entry => entry.active !== false && entry.id === payer.hmoId) ? { at: 'hmo' as const, words: 'Choose the HMO.' }
      : !hmoReferenceOk(payer.reference) ? { at: 'reference' as const, words: HMO_REFERENCE_WORDS } : null : null
  const needsReason = sheet.kind === 'void-payment' || sheet.kind === 'cancel-cover' || sheet.kind === 'cancel-line' || sheet.kind === 'void-bill'
  // Only money taken can be given back: a waiver is cancelled, never "refunded" (its reason is sent as typed).
  const moneyVoid = sheet.kind === 'void-payment' && voidTakesTill(sheet.payment)
  const refunding = moneyVoid && refund === 'refund'
  const reasonMax = refunding ? REASON_MAX - REFUND_PREFIX.length : REASON_MAX
  const reasonError = needsReason && (reason.trim().length < REASON_MIN || reason.trim().length > reasonMax)
    ? `Say why, in ${REASON_MIN} to ${reasonMax} characters.` : null
  const reasonShown = (tried ? reasonError : null) ?? (refused === 'reason' ? NOT_ACCEPTED : null)
  const count = wholeNumber(quantity)
  const lineError = sheet.kind === 'add-line' ? !item ? 'Choose an item from the price list.'
    : !Number.isInteger(count) || count < 1 || count > LIMITS.saleQuantity ? 'Type how many, a whole number from 1 to 10,000.' : null : null
  // With a day per till, a cancelled payment (not a waiver) goes in the open day of the till it is given back from.
  const tillShown = sheet.kind === 'void-payment' && voidTakesTill(sheet.payment) && tills.length > 0
  const till = tillShown ? tills.find(entry => entry.id === tillPicked) ?? (tills.length === 1 ? tills[0]! : null) : null
  const tillError = tillShown && !till ? refunding ? 'Choose the till the money is given back from.' : 'Choose the till.' : null
  const tillErrorShown = (tried ? tillError : null) ?? (refused === 'till' ? NOT_ACCEPTED : null)

  async function run() {
    setTried(true)
    if (busy) return
    if (reasonError) { focus(`${ids}-reason`); return }
    if (tillError) { focus(`${ids}-till`); return }
    if (payerProblem) { focus(`${ids}-payer-${payerProblem.at}`); return }
    if (!facilityId || lineError) return
    setBusy(true); setProblem(null); setRefused(null); setLost(null)
    const why = reason.trim()
    const pays: BillPayerInput | null = sheet.kind !== 'payer' ? null
      : payer.kind === 'hmo' ? { kind: 'hmo', hmoId: payer.hmoId, reference: payer.reference.trim() } : { kind: payer.kind }
    const what = JSON.stringify([sheet.kind, refunding, why, till?.id ?? null, item?.id ?? null, count, ...(pays ? [pays] : [])])
    const sent: Sent = unanswered.current?.what === what ? unanswered.current
      : { what, version: bill.version, known: new Set(bill.lines.map(line => line.id)), reason: refunding ? `${REFUND_PREFIX}${why}` : why, item, quantity: count, payer: pays }
    const { version } = sent
    const key = keyFor(`${version} ${what}`)
    let result: CommerceResult<Bill>
    switch (sheet.kind) {
      case 'confirm': result = await commerce.confirmPayment(facilityId, bill.id, sheet.payment.id, version, key); break
      case 'void-payment': result = await commerce.voidPayment(facilityId, bill.id, sheet.payment.id, sent.reason,
        version, key, till?.id); break
      case 'cancel-cover': result = await commerce.cancelHmoCover(facilityId, bill.id, sheet.cover.id, why, version, key); break
      case 'cancel-line': result = await commerce.cancelLine(facilityId, bill.id, sheet.line.id, why, version, key); break
      case 'void-bill': result = await commerce.voidBill(facilityId, bill.id, why, version, key); break
      case 'defer': result = await commerce.deferBill(facilityId, bill.id, 'emergency', key); break
      case 'add-line': result = await commerce.addLine(facilityId, bill.id, { catalogueItemId: item!.id, quantity: count, expectedVersion: version }, key); break
      case 'payer': result = await commerce.setPayer(facilityId, bill.id, pays!, version, key); break
    }
    const unsure = stillUnsure(key, result)
    unanswered.current = unsure ? sent : null
    if (unsure) {
      // Not clear if it was saved: the bill, read again, says.
      const now = await onStale?.() ?? null
      const found = now && savedOn(now, sheet, sent)
      if (found) { onFound(found); return }
      setLost(now ? 'not on it' : 'unread')
      if (sheet.kind === 'payer' && !now) holdPayerUnsure(facilityId, bill.id)
    } else if (sheet.kind === 'payer') settlePayer(facilityId, bill.id)
    setBusy(false)
    if (result.ok) { toast.success({ title: sheet.kind === 'void-payment' && !moneyVoid ? WAIVER_DONE : DONE[sheet.kind], message: `Bill ${result.data.number}` }); onDone(result.data); return }
    if (unsure) { setProblem(reasonOf(result)); return }
    if (!result.notAvailable && (result.code === 'VERSION_CONFLICT' || result.code === 'PRECONDITION_FAILED')) {
      // Nothing was saved: the bill is read again, and the next press is a new request with the version read.
      setProblem(BILL_CHANGED); void onStale?.()
      return
    }
    // Something else was saved with this key, or the bill is not as it was read: the bill behind the sheet says.
    if (!result.notAvailable && (result.code === 'IDEMPOTENCY_KEY_REUSED' || (sheet.kind === 'payer' && PAYER_MOVED.has(result.code ?? '')))) void onStale?.()
    if (!result.notAvailable && sheet.kind === 'payer') { setOver(PAYER_OVER.has(result.code ?? '')); if (result.code === 'HMO_NOT_FOUND') onSettingsStale?.() }
    const box = namesField(result, 'reason') ? 'reason' : namesField(result, 'tillId') ? 'till' : namesField(result, 'catalogueItemId', 'quantity') ? 'item'
      : namesField(result, 'payer') ? 'payer' : null
    if (box) { setRefused(box); if (box === 'reason' || box === 'till') focus(`${ids}-${box}`) }
    // A line holding HMO cover or a waiver cannot be cancelled by hand (item 8): the same code as a line paid for beyond
    // what the bill would total, so the words follow the line as read.
    setProblem(result.notAvailable ? NOT_SET_UP_UNSAVED
      : result.code === 'LINE_CANCEL_BELOW_PAID' && sheet.kind === 'cancel-line' && lineHoldsCover(sheet.line) ? BILL_LINE_WORDS.LINE_CANCEL_BELOW_PAID
        : result.error)
  }

  const words = sheet.kind === 'void-payment' && !moneyVoid ? WAIVER_WORDS
    // Not the patient's to pay: what comes off the cover goes back on the bill, not on the patient.
    : sheet.kind === 'cancel-cover' && otherPayer(bill) ? { ...SHEET_WORDS['cancel-cover'], effect: 'The amount goes back on what is owed on this bill.' }
    : bill.referral?.open === false && referredTest(bill) !== 'off' && sheet.kind === 'void-bill' ? { ...SHEET_WORDS['void-bill'], undo: `${SHEET_WORDS['void-bill'].undo} ${CLOSED_ONCE}` }
    : bill.referral?.open === false && sheet.kind === 'cancel-line' && labWork(sheet.line) ? { ...SHEET_WORDS['cancel-line'], undo: CLOSED_LINE }
      : SHEET_WORDS[sheet.kind]
  let subject: ReactNode = <p className="m-0 text-sm text-ink-2">{billName(bill)} · Bill {bill.number}</p>
  if (sheet.kind === 'confirm' || sheet.kind === 'void-payment') subject = <p className="m-0 text-sm text-ink-2">{billName(bill)} · Bill {bill.number} · {METHOD_LABEL[sheet.payment.method] ?? 'Payment'} <span className="tabular">{naira(sheet.payment.amountKobo)}</span>{sheet.payment.reference ? ` · ref ${sheet.payment.reference}` : ''}</p>
  if (sheet.kind === 'cancel-cover') subject = <p className="m-0 text-sm text-ink-2">{sheet.cover.hmoName} · <span className="tabular">{naira(sheet.cover.amountKobo)}</span> · code {sheet.cover.approvalCode}</p>
  if (sheet.kind === 'cancel-line') subject = <p className="m-0 text-sm text-ink-2">{sheet.line.name} · <span className="tabular">{naira(sheet.line.totalKobo)}</span></p>

  if (over && problem) return <ClosedSheet onClose={onClose} title={words.title}>{subject}<NotSaved size="sm" lost={false}>{problem}</NotSaved></ClosedSheet>
  return <ConfirmSheet open onClose={() => { if (!busy) onClose() }} busy={busy} title={words.title} confirmLabel={words.confirm}
    destructive={sheet.kind === 'void-bill' || sheet.kind === 'void-payment'} subject={subject} effect={words.effect} undo={words.undo}
    onConfirm={() => { void run() }}>
    <div className="flex flex-col gap-4">
      {moneyVoid ? <Segmented ariaLabel="Why is it cancelled?" value={refund} onChange={setRefund} className="self-start"
        options={[{ value: 'refund', label: 'Money given back' }, { value: 'cancel', label: 'Recorded by mistake' }]} /> : null}
      {needsReason ? <Field label={refunding ? 'Why is it refunded?' : sheet.kind === 'void-payment' ? 'Why is it cancelled?' : 'Why?'} htmlFor={`${ids}-reason`}
        error={reasonShown} errorId={`${ids}-reason-error`}>
        <Textarea id={`${ids}-reason`} rows={3} maxLength={reasonMax} value={reason} onChange={event => { setReason(event.target.value); setRefused(null) }}
          aria-invalid={Boolean(reasonShown)} aria-describedby={reasonShown ? `${ids}-reason-error` : undefined} />
      </Field> : null}
      {tillShown ? <Field label="Till" htmlFor={`${ids}-till`} error={tillErrorShown} errorId={`${ids}-till-error`}
        hint={refunding ? 'The till the money is given back from.' : 'Recorded in this till’s day.'}>
        <Select id={`${ids}-till`} value={till?.id ?? ''} onChange={event => { setTillPicked(event.target.value); setRefused(null) }}
          aria-invalid={Boolean(tillErrorShown)} aria-describedby={tillErrorShown ? `${ids}-till-error` : undefined}>
          {tills.length > 1 ? <option value="">Choose the till</option> : null}
          {tills.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </Select>
      </Field> : null}
      {sheet.kind === 'add-line' ? <AddLineFields item={item} onItem={setItem} quantity={quantity} onQuantity={setQuantity} error={(tried ? lineError : null) ?? (refused === 'item' ? NOT_ACCEPTED : null)} /> : null}
      {sheet.kind === 'payer' ? <PayerFields ids={ids} options={payers} hmos={hmos.filter(entry => entry.active !== false)} value={payer}
        onChange={next => { setPayer(next); setRefused(null) }} problem={tried ? payerProblem : null} refused={refused === 'payer'} /> : null}
      {problem ? <NotSaved size="sm" lost={lost !== null} unknown={lost === 'not on it' ? 'Not on the bill yet' : undefined}
        again={`${lost === 'not on it' ? 'The bill was read again, and it doesn’t show this. ' : ''}Press ${words.confirm} again: it won’t be done twice.`}>{problem}</NotSaved> : null}
    </div>
  </ConfirmSheet>
}

const DONE: Readonly<Record<Sheet['kind'], string>> = {
  confirm: 'Transfer confirmed', 'void-payment': 'Payment cancelled', 'cancel-cover': 'HMO cover cancelled',
  'cancel-line': 'Line cancelled', 'void-bill': 'Bill cancelled', defer: 'Bill follows', 'add-line': 'Item added', payer: 'Who pays is saved',
}
/** A choice of payer refused because of what is on the bill now: it is read again. */
const PAYER_MOVED: ReadonlySet<string> = new Set(['PAYER_LOCKED', 'PAYER_NOT_REFERRED', 'BILL_VOID'])
/** After these nobody can be chosen any more. */
const PAYER_OVER: ReadonlySet<string> = new Set(['PAYER_LOCKED', 'BILL_VOID'])
const WAIVER_DONE = 'Waiver cancelled'
/** Cancelling a waiver: no money was taken, so none is given back. */
const WAIVER_WORDS = { title: 'Cancel this waiver?', confirm: 'Cancel waiver',
  effect: 'The waiver stays on the bill as cancelled, with your name and the reason. What it waived goes back on what is owed.',
  undo: 'It can’t be undone: record the waiver again if it was right. The person who recorded it can’t cancel it.' }
/** Of a bill whose referral has closed: what is cancelled here is lost for good. */
const CLOSED_ONCE = 'The referral has closed, so the referred test can’t be put on another bill.'
/** The bill doesn't say which of its lab tests is the referred one. */
const CLOSED_LINE = 'If this is the referred test, it can’t be put on a bill again: its referral has closed.'
const SHEET_WORDS: Readonly<Record<Sheet['kind'], { title: string; confirm: string; effect: string; undo: string }>> = {
  confirm: { title: 'Confirm this transfer?', confirm: 'Money arrived',
    effect: 'You checked the facility’s account and the money arrived with this reference.', undo: 'Only confirm money you can see in the account. The person who recorded it can’t confirm it.' },
  'void-payment': { title: 'Cancel this payment?', confirm: 'Cancel payment',
    effect: 'The payment stays on the bill as cancelled, with your name and the reason, and its receipt prints “Cancelled”. What it paid goes back on what is owed.',
    undo: 'It can’t be undone: take the payment again if it was right. The person who took it can’t cancel it.' },
  'cancel-cover': { title: 'Cancel this HMO cover?', confirm: 'Cancel HMO cover',
    effect: 'The amount goes back on what the patient owes.', undo: 'It can’t be undone: record the HMO cover again if it was right.' },
  'cancel-line': { title: 'Cancel this line?', confirm: 'Cancel line',
    effect: 'The line stays on the bill as cancelled and no longer counts. A pharmacy or lab item then shows “Not billed”.', undo: 'Add the item again if it was right.' },
  'void-bill': { title: 'Cancel this bill?', confirm: 'Cancel bill',
    effect: 'Nothing is paid on it. It keeps its number and shows as cancelled.', undo: 'A cancelled bill can’t be opened again.' },
  defer: { title: 'Serve now, bill follows?', confirm: 'Bill follows',
    effect: 'An emergency is served first and billed later. The bill can still be paid at any time.', undo: 'It stays “Bill follows” until it is paid.' },
  'add-line': { title: 'Add an item to this bill', confirm: 'Add to bill',
    effect: 'At today’s cash price from the price list.', undo: 'A billing officer can cancel a line added by mistake.' },
  payer: { title: 'Who pays this bill?', confirm: 'Save who pays',
    effect: 'This names who owes the whole bill. No payment is recorded.', undo: 'It can’t change once a payment or a waiver is recorded on the bill, even a cancelled one.' },
}

type PayerOption = { readonly kind: PayerChoice['kind']; readonly label: string }
/**
 * Who can be named: the patient; the referring facility, only where a test it referred is on the bill (by name once the
 * bill names it); and an HMO, where one is in use here.
 */
function payerOptions(bill: Bill, hmos: readonly Hmo[]): readonly PayerOption[] {
  const test = referredTest(bill)
  const facility = payerOf(bill)?.facility?.name
  return [
    { kind: 'patient', label: 'The patient' },
    ...(test === 'on' || test === 'perhaps' ? [{ kind: 'referring_facility' as const, label: facility ? `${facility}, which referred the test` : 'The facility that referred the test' }] : []),
    ...(hmos.some(entry => entry.active !== false) ? [{ kind: 'hmo' as const, label: 'An HMO' }] : []),
  ]
}
interface PayerChoice { readonly kind: 'patient' | 'referring_facility' | 'hmo'; readonly hmoId: string; readonly reference: string }

/** Who pays, and for an HMO which one and the reference it gave. */
function PayerFields({ ids, options, hmos, value, onChange, problem, refused }: {
  readonly ids: string; readonly options: readonly PayerOption[]; readonly hmos: readonly Hmo[]; readonly value: PayerChoice; readonly onChange: (next: PayerChoice) => void
  readonly problem: { readonly at: 'kind' | 'hmo' | 'reference'; readonly words: string } | null; readonly refused: boolean
}) {
  const hmoError = problem?.at === 'hmo' ? problem.words : null
  const referenceError = problem?.at === 'reference' ? problem.words : refused && value.kind === 'hmo' ? NOT_ACCEPTED : null
  return <>
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" aria-describedby={problem?.at === 'kind' ? `${ids}-payer-kind-error` : undefined}>
      <legend className="sr-only">Who pays</legend>
      {options.map((option, index) => <label key={option.kind} className={cx('flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ring-1 ring-inset',
        value.kind === option.kind ? 'bg-brand-soft ring-brand-line' : 'ring-line-strong hover:bg-subtle')}>
        <input id={index === 0 ? `${ids}-payer-kind` : undefined} type="radio" name={`${ids}-payer`} value={option.kind} checked={value.kind === option.kind} onChange={() => onChange({ ...value, kind: option.kind })}
          className="m-0 size-5 shrink-0 accent-[var(--color-brand)]" />
        <span className="min-w-0 break-words text-[15px] text-ink">{option.label}</span>
      </label>)}
      {problem?.at === 'kind' ? <p id={`${ids}-payer-kind-error`} className="m-0 text-xs font-medium text-danger-ink">{problem.words}</p> : null}
    </fieldset>
    {value.kind === 'hmo' ? <>
      <p className="m-0 text-body text-ink">{HMO_WHOLE_BILL}</p>
      <Field label="HMO" htmlFor={`${ids}-payer-hmo`} error={hmoError} errorId={`${ids}-payer-hmo-error`}>
        <Select id={`${ids}-payer-hmo`} value={hmos.some(entry => entry.id === value.hmoId) ? value.hmoId : ''} onChange={event => onChange({ ...value, hmoId: event.target.value })}
          aria-invalid={Boolean(hmoError)} aria-describedby={hmoError ? `${ids}-payer-hmo-error` : undefined}>
          <option value="">Choose the HMO</option>
          {hmos.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </Select>
      </Field>
      <Field label="Member number or approval code" htmlFor={`${ids}-payer-reference`} error={referenceError} errorId={`${ids}-payer-reference-error`} hintId={`${ids}-payer-reference-hint`}
        hint="At least three letters or digits.">
        <Input id={`${ids}-payer-reference`} autoComplete="off" maxLength={LIMITS.reference} value={value.reference} onChange={event => onChange({ ...value, reference: event.target.value })}
          aria-invalid={Boolean(referenceError)} aria-describedby={referenceError ? `${ids}-payer-reference-error` : `${ids}-payer-reference-hint`} />
      </Field>
    </> : null}
  </>
}

/** The price list searched by name (2 letters or more), from `start` and for one `kind` where given, and how many where asked. */
export function AddLineFields({ id, kind, start = '', item, onItem, quantity, onQuantity, error }: {
  readonly id?: string; readonly kind?: CatalogueItem['kind']; readonly start?: string
  readonly item: CatalogueItem | null; readonly onItem: (item: CatalogueItem | null) => void
  readonly quantity?: string; readonly onQuantity?: (value: string) => void; readonly error: string | null
}) {
  const { facilityId } = useDeptAccess()
  const own = useId()
  const ids = id ?? own
  const [q, setQ] = useState(start)
  const term = q.trim()
  const found = useCommerceRead<ListPage<CatalogueItem>>(facilityId && term.length >= 2 ? `add-line:${facilityId}:${kind ?? ''}:${term}` : null,
    signal => commerce.catalogueItems(facilityId!, { q: term, active: true, ...(kind ? { kind } : {}) }, signal))
  const items = found.data?.items ?? []
  return <>
    <Field label="Item" htmlFor={`${ids}-q`} hint="Type at least 2 letters of its name.">
      <Input id={`${ids}-q`} type="search" autoComplete="off" value={q} onChange={event => { setQ(event.target.value); onItem(null) }} />
    </Field>
    {term.length >= 2 ? found.status === 'error' ? <Alert size="sm" intent="error">{found.error}</Alert>
      : <Select aria-label="Choose the item" value={item?.id ?? ''} onChange={event => onItem(items.find(entry => entry.id === event.target.value) ?? null)}>
        <option value="">{found.status === 'loading' ? 'Searching…' : items.length ? 'Choose the item' : 'Nothing on the price list matches'}</option>
        {items.map(entry => <option key={entry.id} value={entry.id}>{entry.name}{entry.strength ? ` ${entry.strength}` : ''} · {KIND_LABEL[entry.kind]} · {naira(entry.prices.cashKobo)}</option>)}
      </Select> : null}
    {onQuantity ? <Field label="How many" htmlFor={`${ids}-n`}>
      <Input id={`${ids}-n`} type="text" inputMode="numeric" autoComplete="off" value={quantity} onChange={event => onQuantity(event.target.value)} />
    </Field> : null}
    {error ? <p role="alert" className="m-0 text-xs font-medium text-danger-ink">{error}</p> : null}
  </>
}

import { formatDate, lagosDay } from '@hid/ui/display'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, CircleCheck, FileText, PackageCheck, Pencil, Plus, RotateCcw, Search, Settings2, ShoppingBag, Trash2, UserRound, Wallet, X } from 'lucide-react'
import { Modal } from '../../../kasuwa/interactive'
import { FormActions, PageState } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, PageHeader } from '../../../kasuwa/ui'
import { useFocusById } from '../../../staff/focus'
import { billName, commerce, type Bill, type CatalogueItem, type ListPage, type PaymentSettings, type ReceiptData, type StockLine as StockRow, type WalkInOrder } from '../commerce/api'
import { billCleared, keptPaymentId, refundedSale, waitingForCheckKobo } from '../commerce/billState'
import { CancelledNote, RefundedNote } from '../commerce/ConfirmNote'
import { LIMITS, namesField, NOT_ACCEPTED } from '../commerce/limits'
import { naira } from '../commerce/money'
import { NotSaved } from '../commerce/NotSaved'
import { NOT_SET_UP_UNSAVED, NotSwitchedOn } from '../commerce/NotSwitchedOn'
import { useOrderPhotoUpload } from '../commerce/orderPhoto'
import { Receipt } from '../commerce/Receipt'
import { BillSummary, TakePayment } from '../commerce/TakePayment'
import { reasonOf, useStillUnsure } from '../commerce/stillUnsure'
import { billReadSince, hasLanded, unansweredOn } from '../commerce/unanswered'
import { newerBill } from '../commerce/useBillRead'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { useDeptAccess } from '../parts/access'
import { countText } from '../parts/format'
import { ItemCover, PaymentStep, usePaymentSettings } from './pointOfCare'
import { Breakable } from './PharmacyQueue'
import { drugFormFromCatalogue, summaryOf } from './pocFields'
import { useAskBeforeNext } from './newHealthId'
import { DIRECTION_WORDS, DIRECTIONS_ONLY_HERE, hasDirections, isMedicine, medicinesSold, MedicineList, NO_DIRECTIONS, OnlyCopyNote, PrintOrShare, typedDirections, type Directions } from './printOrShare'
import { GiveHealthId, SALE_CHANGED, SALE_MOVED, SALE_UNDER_NAME } from './saleAfter'
import {
  checkOutside, EMPTY_OUTSIDE, normalizeHealthId, normalizePhone, outsideBox, OutsideFields, outsideOrder, phoneError, PickCard, Stepper, useAttemptKey,
  type OutsideDraft, type OutsideErrors, type PickItem,
} from './walkIn'

const SEARCH_ID = 'sell-search'
const BASKET_ID = 'sell-basket-title'
const HEALTH_ID = /^HID-[A-Z0-9]{4,}$/

/** One item in the basket, with how it is taken: typed for any medicine, and never needed. */
interface Line extends Directions {
  readonly item: CatalogueItem
  readonly onHand: number | null
  readonly unit: string | null
  quantity: number
}
interface Customer { name: string; phone: string; healthId: string }
const NO_CUSTOMER: Customer = { name: '', phone: '', healthId: '' }
type Stage = 'basket' | 'pay' | 'handover' | 'done'

const label = (item: Pick<CatalogueItem, 'name' | 'strength'>) => `${item.name}${item.strength ? ` ${item.strength}` : ''}`
const today = () => lagosDay()
/** The most of one item a sale takes: what is on the shelf, and never more than the server's limit. */
const mostOf = (line: Pick<Line, 'onHand'>) => Math.min(line.onHand ?? LIMITS.saleQuantity, LIMITS.saleQuantity)
const TOO_MANY_LINES = `One sale takes up to ${LIMITS.saleLines} different items. Finish this one, then start another.`

/**
 * Sell, at the counter (POINT_OF_CARE_SPEC §4, the owner's order of 2026-10-31: work first, identity optional). The
 * search is focused as the page opens; results are big cards (picture or drawn form, price, stock) and a tap adds one to
 * the basket; Enter adds the one exact match, so a barcode scanner works. The basket keeps a running total, sticky at
 * the bottom on a phone and in the right column on a wide screen, and ends in one main action: Take payment (or Send to
 * cashier, by the payment setup). A prescription-only drug asks for the doctor's prescription as it is added. The
 * customer's name, phone or Health ID are optional, and so are the directions of each medicine. Then: pay → hand over →
 * the receipt or a Medicine list to print or share, and only then "Give them a Health ID". The sale is made once (POST walk-in-orders, `counter: true`, one Idempotency-Key per basket as typed).
 */
export function Sell() {
  const { facilityId, permissions } = useDeptAccess()
  if (!facilityId || !permissions.includes('pharmacy.walk-in.create')) return <div className="flex flex-col gap-6">
    <PageHeader title="Sell" />
    <EmptyState icon={ShoppingBag} title="You can’t sell here" description="Your role here does not include selling at the counter. Ask the pharmacist in charge." />
  </div>
  return <Counter key={facilityId} facilityId={facilityId} permissions={permissions} />
}

/** The price list's drugs and other items (never lab tests), searched as typed, with stock joined in where it is read. */
function useSellSearch(facilityId: string, query: string, withStock: boolean) {
  const [q, setQ] = useState(query.trim())
  useEffect(() => { const timer = setTimeout(() => setQ(query.trim()), 150); return () => clearTimeout(timer) }, [query])
  const items = useCommerceRead<ListPage<CatalogueItem>>(`sell:${facilityId}:${q}`, signal => commerce.catalogueItems(facilityId, { q }, signal))
  const stock = useCommerceRead<ListPage<StockRow>>(withStock ? `stock:${facilityId}:${q}` : null, signal => commerce.stock(facilityId, { q }, signal))
  const byId = new Map((stock.data?.items ?? []).map(line => [line.catalogueItemId, line]))
  const list: PickItem[] = (items.data?.items ?? []).filter(item => item.active && item.kind !== 'lab_test')
    .map(item => ({ item, stock: byId.get(item.id) ?? null }))
  return { q, list, status: items.status, error: items.error, reload: items.reload, settled: q === query.trim() && items.status !== 'loading' }
}

const available = (entry: PickItem) => !(entry.stock && entry.stock.onHand <= 0)

/** What Enter adds: the one item whose name (with or without strength) or id is the text, else the only item listed. */
function exactMatch(list: readonly PickItem[], text: string): PickItem | null {
  const typed = text.trim().toLowerCase()
  if (!typed) return null
  const open = list.filter(available)
  const exact = open.filter(({ item }) => [item.id, item.name, label(item)].some(value => value.toLowerCase() === typed))
  return exact.length === 1 ? exact[0]! : open.length === 1 && list.length === 1 ? open[0]! : null
}

function Counter({ facilityId, permissions }: { readonly facilityId: string; readonly permissions: readonly string[] }) {
  const focus = useFocusById()
  const settingsRead = usePaymentSettings(facilityId)
  const settings = settingsRead.status === 'ready' ? settingsRead.data : null
  const [query, setQuery] = useState('')
  const search = useSellSearch(facilityId, query, permissions.includes('pharmacy.stock.read'))
  const [said, setSaid] = useState('')
  const enterFor = useRef<string | null>(null)
  /** The search that Enter has answered: what it found is not said a second time. */
  const [answered, setAnswered] = useState<string | null>(null)
  const nothingHere = search.q ? `Nothing called “${search.q}”` : 'Nothing on the price list yet'
  const [lines, setLines] = useState<Line[]>([])
  const [customer, setCustomer] = useState<Customer>(NO_CUSTOMER)
  const [customerOpen, setCustomerOpen] = useState<'none' | 'details' | 'hid'>('none')
  const [hidError, setHidError] = useState('')
  const [detailsError, setDetailsError] = useState<{ box: 'name' | 'phone'; words: string } | null>(null)
  // The doctor's prescription for this sale's prescription-only drugs, asked for as the first one is added.
  const [prescription, setPrescription] = useState<OutsideDraft | null>(null)
  const [asking, setAsking] = useState<{ entry: PickItem | null } | null>(null)
  const [stage, setStage] = useState<Stage>('basket')
  const [sale, setSale] = useState<Bill | null>(null)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  /** The answer was lost, so the same press again is safe: said only then. */
  const [sendAgain, setSendAgain] = useState(false)
  const [off, setOff] = useState(false)
  const [paying, setPaying] = useState(false)
  /** The sale whose Medicine list was printed, shared or saved: its directions have a copy. */
  const [listKept, setListKept] = useState<string | null>(null)
  const keyFor = useAttemptKey()
  const stillUnsure = useStillUnsure()
  /** The order whose answer was lost, by all of it but the directions: it is that order that is sent again. */
  const unanswered = useRef<{ readonly sale: string; readonly order: WalkInOrder } | null>(null)
  const photoUpload = useOrderPhotoUpload(facilityId)

  // The search has focus as the counter opens, before the frame's own page-change focus looks.
  useLayoutEffect(() => { document.getElementById(SEARCH_ID)?.focus() }, [])

  const canSaveSetup = permissions.includes('billing.settings.manage')
  // Another page loses the basket. That is asked about where directions were typed, and where this page itself sends the
  // administrator to Payment setup.
  const typed = lines.some(line => typedDirections(line).length > 0)
  const asksFirst = stage === 'basket' && lines.length > 0 && (typed || (settings?.version === 0 && canSaveSetup))
  const { sheet: leaving } = useAskBeforeNext(undefined, !asksFirst ? '' : sending || sendAgain
    ? `We don’t know yet if this sale was made.${typed ? ' The directions you typed are only on this page.' : ''}`
    : `This sale isn’t made yet. If you leave now, it is lost${typed ? ', with the directions you typed' : ''}.`)

  const count = lines.reduce((sum, line) => sum + line.quantity, 0)
  const total = lines.reduce((sum, line) => sum + line.item.prices.cashKobo * line.quantity, 0)
  const cashier = settings?.wherePaid === 'cashier' || !permissions.includes('billing.payment.record')
  const payWord = cashier ? 'Send to cashier' : 'Take payment'

  function addLine(entry: PickItem) {
    if (lines.length >= LIMITS.saleLines && !lines.some(line => line.item.id === entry.item.id)) { setSendError(TOO_MANY_LINES); setSendAgain(false); return }
    setSaid('')
    setLines(current => {
      const found = current.find(line => line.item.id === entry.item.id)
      if (found) return current.map(line => line.item.id === entry.item.id ? { ...line, quantity: Math.min(line.quantity + 1, mostOf(line)) } : line)
      return [...current, { item: entry.item, onHand: entry.stock?.onHand ?? null, unit: entry.stock?.unit ?? null, quantity: 1, ...NO_DIRECTIONS }]
    })
    setSaid(`Added ${label(entry.item)}.`)
  }
  /** A tap on a result: a prescription-only drug asks for the prescription first, once per sale. */
  function pick(entry: PickItem) {
    if (!available(entry)) return
    if (entry.item.prescriptionOnly && !prescription) { setAsking({ entry }); return }
    addLine(entry)
  }
  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (!search.settled) { enterFor.current = query.trim(); return }
    enterExact(query)
  }
  function enterExact(text: string) {
    enterFor.current = null
    const match = exactMatch(search.list, text)
    if (!match) {
      // A list that couldn't be read says so itself.
      const words = search.list.length ? `${countText(search.list.length, 'item')}. Tap the one you want.` : search.error ? '' : nothingHere
      // The same words again would change nothing here, so then the search says them.
      setAnswered(words === said ? null : search.q)
      setSaid(words)
      return
    }
    pick(match)
    setQuery('')
  }
  // Enter pressed while the search was still being read (a scanner is quicker than the list): added once it is read.
  useEffect(() => {
    if (enterFor.current !== null && search.settled && enterFor.current === search.q) enterExact(enterFor.current)
  })

  function change(id: string, patch: Partial<Line>) {
    setLines(current => current.map(line => line.item.id === id ? { ...line, ...patch } : line))
  }
  function remove(line: Line) {
    const next = lines.filter(other => other.item.id !== line.item.id)
    setLines(next)
    // No prescription-only drug left: the prescription goes with it.
    if (!next.some(other => other.item.prescriptionOnly) && prescription) { photoUpload.release(prescription.photo); setPrescription(null) }
    focus(SEARCH_ID)
  }

  const healthId = customer.healthId.trim() ? normalizeHealthId(customer.healthId) : ''
  const order: WalkInOrder = {
    patient: healthId ? { kind: 'health_id', healthId }
      : { kind: 'anonymous', ...(customer.name.trim() ? { name: customer.name.trim() } : {}), ...(customer.phone.trim() ? { phone: normalizePhone(customer.phone) } : {}) },
    outside: prescription ? outsideOrder(prescription) : null,
    counter: true,
    // The two directions BILL-1's order has a place for; "Anything else" is on the Medicine list alone.
    items: lines.map(line => ({ catalogueItemId: line.item.id, quantity: line.quantity,
      ...(line.dose.trim() || line.frequency.trim() ? { dose: line.dose.trim() || null, frequency: line.frequency.trim() || null } : {}) })),
  }

  async function makeSale() {
    if (sending) return
    if (lines.length === 0) { setSaid('Add something first.'); focus(SEARCH_ID); return }
    if (healthId && !HEALTH_ID.test(healthId)) { setCustomerOpen('hid'); setHidError('Type the Health ID on their card, like HID-ADA2345.'); focus('sell-hid'); return }
    const badPhone = healthId ? null : phoneError(customer.phone)
    if (badPhone) { setCustomerOpen('details'); setDetailsError({ box: 'phone', words: badPhone }); focus('sell-phone'); return }
    setSending(true); setSendError(''); setSendAgain(false); setOff(false)
    // Only directions typed since an answer was lost: the same order goes again, so the sale can't be made twice. They are
    // on the Medicine list all the same.
    const sold = JSON.stringify([facilityId, { ...order, items: lines.map(line => [line.item.id, line.quantity]) }])
    const sent = unanswered.current?.sale === sold ? unanswered.current.order : order
    const key = keyFor(JSON.stringify([facilityId, sent]))
    const result = await commerce.pharmacyWalkIn(facilityId, sent, key)
    setSending(false)
    const unsure = stillUnsure(key, result)
    if (unsure) unanswered.current = { sale: sold, order: sent }
    else if (unanswered.current?.sale === sold) unanswered.current = null
    if (!result.ok) {
      if (unsure) { setSendError(reasonOf(result)); setSendAgain(true); return }
      if (result.notAvailable) { setOff(true); return }
      // The box the server refused is opened and marked.
      if (namesField(result, 'patient')) {
        if (healthId) { setCustomerOpen('hid'); setHidError(NOT_ACCEPTED); focus('sell-hid') }
        else { setCustomerOpen('details'); setDetailsError({ box: customer.phone.trim() ? 'phone' : 'name', words: NOT_ACCEPTED }); focus(customer.phone.trim() ? 'sell-phone' : 'sell-name') }
      } else if (namesField(result, 'outside') || result.code === 'PRESCRIPTION_REQUIRED') setAsking({ entry: null })
      setSendError(result.error)
      return
    }
    setSale(result.data.bill)
    // A counter sale is always paid first (BILL-1 §8): handed over once it is paid and nothing waits for a check.
    const cleared = billCleared(result.data.bill)
    setStage(cleared ? 'handover' : 'pay')
    if (!cleared && !cashier) setPaying(true)
    focus(cleared ? 'sell-handover-title' : 'sell-pay-title')
  }

  function startAgain() {
    // The next sale is a new one, even if it is typed exactly like this one: its own Idempotency-Key.
    keyFor.next()
    unanswered.current = null
    if (prescription) photoUpload.release(prescription.photo)
    setListKept(null)
    setLines([]); setCustomer(NO_CUSTOMER); setCustomerOpen('none'); setHidError(''); setDetailsError(null); setPrescription(null); setSale(null)
    setStage('basket'); setSendError(''); setOff(false); setQuery(''); setSaid('')
    focus(SEARCH_ID)
  }

  // A check, or a Health ID being made, can take a while: by the time it answers, the next customer's sale may be the one on
  // screen, which it never replaces; nor a newer copy of the same sale.
  const sameSale = (bill: Bill) => setSale(current => current?.id === bill.id ? newerBill(current, bill) : current)
  const medicines = sale ? medicinesSold(sale, lines) : []
  const list: SaleList = { medicines, prescription, kept: sale !== null && listKept === sale.id, onKept: () => setListKept(sale?.id ?? null) }
  if (sale && stage === 'pay') return <PayStage facilityId={facilityId} sale={sale} settings={settings} permissions={permissions}
    paying={paying} onPayingChange={setPaying} list={list} onSettings={settingsRead.replace} onSale={sameSale} onStartAgain={startAgain}
    onCleared={() => { setStage('handover'); focus('sell-handover-title') }} />
  if (sale && stage === 'handover') return <HandOverStage facilityId={facilityId} sale={sale} lines={lines} list={list} permissions={permissions}
    onSale={next => { const bill = newerBill(sale, next); setSale(bill); if (!billCleared(bill)) { setStage('pay'); focus('sell-pay-title') } }} onHandedOver={bill => { setSale(bill); setStage('done'); focus('sell-done-title') }} />
  if (sale && stage === 'done') return <DoneStage facilityId={facilityId} sale={sale} settings={settings} list={list}
    onSale={sameSale} onNext={startAgain} />

  const primary = (where: 'side' | 'bar') => <Button variant="primary" size="lg" icon={Wallet} block={where === 'side'}
    aria-busy={sending || undefined} aria-disabled={sending || undefined} className={where === 'bar' ? 'min-w-[12rem] flex-1 whitespace-nowrap' : undefined}
    onClick={() => void makeSale()}>{sending ? 'Making the sale…' : <>{payWord} <span className="tabular">{naira(total)}</span></>}</Button>

  return <div className="flex flex-col gap-4">
    <PageHeader title="Sell" description={settings && settings.version > 0 ? <WherePaidHere settings={settings} /> : undefined} />
    {settings?.version === 0 ? <SetupFirst facilityId={facilityId} settings={settings} canSave={canSaveSetup}
      onRead={read => { settingsRead.replace(read); if (read.version > 0) focus(SEARCH_ID, true) }} /> : null}
    <div className="grid gap-5 @4xl:grid-cols-[minmax(0,1fr)_21rem] @4xl:items-start @6xl:grid-cols-[minmax(0,1fr)_24rem]">
      <section aria-label="Find items" className="flex min-w-0 flex-col gap-3">
        <label htmlFor={SEARCH_ID} className="sr-only">Search drugs and items</label>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input id={SEARCH_ID} type="search" value={query} autoComplete="off" spellCheck={false} enterKeyHint="go"
            placeholder="Search or scan a drug" className="h-14 text-[1.0625rem]" style={{ paddingLeft: '3rem' }}
            onChange={event => { setQuery(event.target.value); setAnswered(null) }} onKeyDown={onSearchKey} />
        </div>
        <div role="status" aria-live="polite" className="sr-only">{said}</div>
        <PageState loading={search.status === 'loading'} error={search.status === 'error' && search.list.length === 0 ? search.error : null}
          hasData={search.list.length > 0} onRetry={search.reload} what="the price list" rows={4}
          // Nothing of the whole list: Enter adds an item and empties the box, and that is said already.
          found={{ asked: search.q, words: search.status === 'ready' && search.q !== answered ? search.q ? countText(search.list.length, 'item') : '' : null }}
          empty={search.status !== 'loading' && search.list.length === 0 ? (search.q
            ? { icon: Search, title: nothingHere, description: 'Check the spelling, or try the generic name.' }
            : { icon: ShoppingBag, title: nothingHere, description: 'Add drugs and prices in Products & prices.' }) : null}>
          <ul aria-label="Results" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3 p-0">
            {search.list.map(entry => <PickCard key={entry.item.id} entry={entry} blockedWhy={null}
              chosen={lines.find(line => line.item.id === entry.item.id)?.quantity ?? 0} onPick={() => pick(entry)} />)}
          </ul>
        </PageState>
      </section>

      <aside aria-labelledby={BASKET_ID} className="flex min-w-0 flex-col gap-3 @4xl:sticky @4xl:top-20">
        <Card>
          <CardHeader as="h2" title={<span id={BASKET_ID} tabIndex={-1} className="outline-none">Basket</span>} icon={ShoppingBag}
            actions={lines.length ? <span className="text-[0.8125rem] text-ink-3 tabular">{count} {count === 1 ? 'item' : 'items'}</span> : undefined} />
          {lines.length === 0
            ? <p className="m-0 px-5 py-6 text-[0.9375rem] text-ink-2">Tap a drug to add it.</p>
            : <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
              {lines.map(line => <BasketLine key={line.item.id} line={line} onChange={patch => change(line.item.id, patch)} onRemove={() => remove(line)} />)}
            </ul>}
          {prescription ? <div className="flex items-start justify-between gap-3 border-t border-line px-5 py-3">
            <p className="m-0 min-w-0 text-[0.875rem] text-ink-2 [overflow-wrap:anywhere]"><FileText className="mr-1.5 inline size-4 align-[-3px] text-ink-3" aria-hidden />
              Prescription: <span className="font-medium text-ink">{[prescription.prescriberName, prescription.facilityName, formatDate(prescription.writtenOn)].filter(Boolean).join(' · ')}</span></p>
            <Button variant="ghost" size="sm" icon={Pencil} aria-label="Change the prescription" className="max-sm:size-11 max-sm:px-0" onClick={() => setAsking({ entry: null })} />
          </div> : null}
          <CustomerPart customer={customer} open={customerOpen} hidError={hidError} detailsError={detailsError}
            onOpen={next => { setCustomerOpen(next); setHidError(''); setDetailsError(null); focus(next === 'hid' ? 'sell-hid' : next === 'details' ? 'sell-name' : 'sell-customer-add') }}
            onChange={next => { setCustomer(next); setHidError(''); setDetailsError(null) }} />
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-line px-5 py-4">
            <span className="text-[0.9375rem] text-ink-2">Total</span>
            <span className="text-[1.75rem] font-semibold leading-none text-ink tabular" aria-live="polite">{naira(total)}</span>
          </div>
          {off || sendError ? <div className="px-5 pb-4">
            {off ? <NotSwitchedOn message={NOT_SET_UP_UNSAVED} /> : <NotSaved size="sm" lost={sendAgain} title="The sale wasn’t made" unknown="We don’t know yet if the sale was made" again="Try again: it won’t be made twice.">{sendError}</NotSaved>}
          </div> : null}
          <div className="hidden px-5 pb-5 @4xl:block">{primary('side')}</div>
        </Card>
      </aside>
    </div>

    {/* Until there is room for the basket beside the results: the total and the one main action stay at the bottom, in thumb
        reach (above the phone's quick menu), and "See basket" goes to the full basket. */}
    {count > 0 ? <div className="sticky bottom-[calc(64px+env(safe-area-inset-bottom))] z-[var(--z-sticky)] flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-surface px-3 py-2.5 shadow-[var(--shadow-dialog)] ring-1 ring-line lg:bottom-4 @4xl:hidden">
      <a href={`#${BASKET_ID}`} onClick={event => {
        event.preventDefault()
        const title = document.getElementById(BASKET_ID)
        title?.focus({ preventScroll: true })
        title?.scrollIntoView({ block: 'start' })
      }}
        className="inline-flex min-h-11 shrink-0 flex-col justify-center text-[0.8125rem] text-ink-2 no-underline">
        <span className="font-semibold text-ink tabular">{count} {count === 1 ? 'item' : 'items'}</span><span className="underline">See basket</span></a>
      {primary('bar')}
    </div> : null}

    <PrescriptionSheet open={asking !== null} drug={asking?.entry ? label(asking.entry.item) : null}
      start={prescription ?? EMPTY_OUTSIDE} photoUpload={photoUpload}
      onClose={() => { setAsking(null); focus(SEARCH_ID) }}
      onSave={draft => {
        const entry = asking?.entry
        setPrescription(draft); setAsking(null)
        if (entry) addLine(entry)
        focus(SEARCH_ID)
      }} />
    {leaving}
  </div>
}

/** Where payment is taken at this facility, as its payment setup answered (2A): never a default the form would offer. */
export const WHERE_PAID_HERE: Readonly<Record<PaymentSettings['wherePaid'], string>> = {
  counter: 'Payment is taken here at the counter.',
  both: 'Payment is taken here at the counter or at the cashier.',
  cashier: 'Patients pay at the cashier.',
}

/**
 * The rule in force at the counter, from the payment setup the facility saved (2A): taken here, here or at the cashier,
 * or at the cashier. A facility that has not saved its setup answers the server's own default (version 0): what to do first
 * is said then, with that default (SetupFirst). Shown only once the setup is read: a 404 or a failed read says nothing and
 * guesses nothing.
 */
function WherePaidHere({ settings }: { readonly settings: PaymentSettings }) {
  return <span className="inline-flex items-center gap-1.5" data-testid="sell-where-paid">
    <Wallet className="size-4 shrink-0 text-ink-3" aria-hidden />
    <span>{WHERE_PAID_HERE[settings.wherePaid]}</span>
  </span>
}

/**
 * Until the facility's payment setup is saved once (version 0): what to do first, with a button there for those who may save
 * it (the administrator), and whom to ask for everyone else, with Check again once it is done. Shown in the basket and at the
 * payment, where it is felt. It holds nothing back: a sale can still be made and paid as the server's own default says.
 * At the payment the sale is made (`made`): the way to the setup leaves it, so it says where it is found again.
 */
function SetupFirst({ facilityId, settings, canSave, made, onRead }: {
  readonly facilityId: string; readonly settings: PaymentSettings; readonly canSave: boolean; readonly made?: boolean; readonly onRead: (settings: PaymentSettings) => void
}) {
  const [checking, setChecking] = useState(false)
  const [said, setSaid] = useState('')
  async function check() {
    if (checking) return
    setChecking(true); setSaid('')
    const result = await commerce.paymentSettings(facilityId)
    setChecking(false)
    if (!result.ok) { setSaid(reasonOf(result)); return }
    if (result.data.version === 0) setSaid('It is not saved yet.')
    onRead(result.data)
  }
  const until = settings.wherePaid === 'cashier' ? 'Until then, payment is taken at the cashier, not on this page.' : null
  if (canSave) return <Alert intent="warning" title="Save Payment setup first"
    action={<Button variant="primary" size="sm" icon={Settings2} to="/provider/pharmacy/settings" className="pointer-coarse:h-11">Open Payment setup</Button>}>
    Choose where people pay and how they can pay. {until}{made ? ' This sale stays in Sales & receipts. Take payment from there.' : null}</Alert>
  return <Alert intent="warning" title="Ask your administrator to save Payment setup"
    action={<Button size="sm" icon={RotateCcw} aria-busy={checking || undefined} aria-disabled={checking || undefined} className="pointer-coarse:h-11"
      onClick={() => void check()}>{checking ? 'Checking…' : 'Check again'}</Button>}>
    {until ?? 'It says where people pay and how they can pay.'}{said ? <span role="status" className="block font-medium text-ink">{said}</span> : null}</Alert>
}

/** One basket line: name, price each and line total, a quantity stepper, Remove, and a medicine's directions (optional). */
function BasketLine({ line, onChange, onRemove }: { readonly line: Line; readonly onChange: (patch: Partial<Line>) => void; readonly onRemove: () => void }) {
  const name = label(line.item)
  const id = `sell-line-${line.item.id}`
  const [directions, setDirections] = useState(typedDirections(line).length > 0)
  const focus = useFocusById()
  const box = (part: keyof Directions, most: number, example: string, className?: string) => <Field label={DIRECTION_WORDS[part]} htmlFor={`${id}-${part}`} optional className={className}>
    <Input id={`${id}-${part}`} value={line[part]} maxLength={most} autoComplete="off" placeholder={example} className="h-11" onChange={event => onChange({ [part]: event.target.value })} />
  </Field>
  return <li className="flex flex-col gap-2 px-5 py-3">
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[0.9375rem] font-semibold leading-snug text-ink break-words"><Breakable text={name} /></p>
        <p className="m-0 text-[0.8125rem] text-ink-3 tabular">{naira(line.item.prices.cashKobo)} each{line.onHand !== null ? ` · ${line.onHand} ${line.unit ?? ''} in stock` : ''}</p>
        {line.item.prescriptionOnly ? <Badge size="sm" tone="violet" className="mt-1">Prescription</Badge> : null}
      </div>
      <span className="shrink-0 text-[1rem] font-semibold text-ink tabular">{naira(line.item.prices.cashKobo * line.quantity)}</span>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Stepper id={`${id}-qty`} label={name} value={line.quantity} max={mostOf(line)} onChange={quantity => onChange({ quantity })} />
      <div className="flex items-center gap-1">
        {isMedicine(line.item) && !directions ? <Button variant="ghost" size="sm" className="max-sm:h-11" aria-label={`Directions: ${name}`}
          onClick={() => { setDirections(true); focus(`${id}-dose`) }}>Directions</Button> : null}
        <Button variant="ghost" icon={Trash2} aria-label={`Remove ${name}`} className="!w-11 !px-0 text-ink-3" onClick={onRemove} />
      </div>
    </div>
    {directions ? <div role="group" aria-label={`Directions: ${name}`} className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] items-end gap-2">
      {box('dose', LIMITS.dose, '1 tablet')}
      {box('frequency', LIMITS.frequency, 'Twice daily')}
      {box('more', LIMITS.directionsMore, 'After food, for 5 days', 'col-span-full')}
    </div> : null}
  </li>
}

/** The customer, optional: a name and phone, or their Health ID ("Find by Health ID"), never needed to sell. */
function CustomerPart({ customer, open, hidError, detailsError, onOpen, onChange }: {
  readonly customer: Customer; readonly open: 'none' | 'details' | 'hid'; readonly hidError: string
  readonly detailsError: { readonly box: 'name' | 'phone'; readonly words: string } | null
  readonly onOpen: (next: 'none' | 'details' | 'hid') => void; readonly onChange: (next: Customer) => void
}) {
  const set = (patch: Partial<Customer>) => onChange({ ...customer, ...patch })
  const at = (box: 'name' | 'phone') => detailsError?.box === box ? detailsError.words : undefined
  const marks = (box: 'name' | 'phone') => at(box) ? { 'aria-invalid': true as const, 'aria-describedby': `sell-${box}-error` } : {}
  if (open === 'none') return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-5 py-2">
    <Button id="sell-customer-add" variant="ghost" icon={UserRound} className="-ml-3" onClick={() => onOpen('details')}>Add customer</Button>
    <Button variant="link" className="min-h-11" onClick={() => onOpen('hid')}>Find by Health ID</Button>
  </div>
  return <div className="flex flex-col gap-3 border-t border-line px-5 py-4">
    <div className="flex items-center justify-between gap-2">
      <p className="m-0 text-[0.8125rem] font-medium text-ink-2">{open === 'hid' ? 'Their Health ID' : 'Customer'} <span className="font-normal text-ink-3">(optional)</span></p>
      <Button variant="ghost" size="sm" icon={X} aria-label="No customer details" className="max-sm:size-11 max-sm:px-0"
        onClick={() => { onChange(NO_CUSTOMER); onOpen('none') }} />
    </div>
    {open === 'hid' ? <Field label="Health ID" htmlFor="sell-hid" error={hidError} errorId="sell-hid-error">
      <Input id="sell-hid" value={customer.healthId} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="HID-ADA2345"
        className="h-11 tracking-[.04em]" aria-invalid={hidError ? true : undefined} aria-describedby={hidError ? 'sell-hid-error' : undefined}
        onChange={event => set({ healthId: event.target.value, name: '', phone: '' })}
        onBlur={() => { if (customer.healthId.trim()) set({ healthId: normalizeHealthId(customer.healthId) }) }} />
    </Field> : <>
      <Field label="Name" htmlFor="sell-name" error={at('name')} errorId="sell-name-error">
        <Input id="sell-name" {...marks('name')} value={customer.name} maxLength={LIMITS.customer} autoComplete="off" className="h-11" onChange={event => set({ name: event.target.value })} />
      </Field>
      <Field label="Phone" htmlFor="sell-phone" error={at('phone')} errorId="sell-phone-error">
        <Input id="sell-phone" {...marks('phone')} type="tel" inputMode="tel" value={customer.phone} maxLength={32} autoComplete="off" placeholder="0803 123 4567" className="h-11"
          onChange={event => set({ phone: event.target.value })} />
      </Field>
      <Button variant="link" className="self-start" onClick={() => { onChange(NO_CUSTOMER); onOpen('hid') }}>Find by Health ID instead</Button>
    </>}
  </div>
}

/**
 * The doctor's prescription, asked for as a prescription-only drug is added: who wrote it (needed), the hospital or
 * clinic and the date. No photo of the paper until the order-photo upload ships (BILL-1). Kept for the whole sale.
 */
function PrescriptionSheet({ open, drug, start, photoUpload, onClose, onSave }: {
  readonly open: boolean; readonly drug: string | null; readonly start: OutsideDraft
  readonly photoUpload: ReturnType<typeof useOrderPhotoUpload>
  readonly onClose: () => void; readonly onSave: (draft: OutsideDraft) => void
}) {
  if (!open) return null
  return <PrescriptionForm drug={drug} start={start} photoUpload={photoUpload} onClose={onClose} onSave={onSave} />
}

function PrescriptionForm({ drug, start, photoUpload, onClose, onSave }: {
  readonly drug: string | null; readonly start: OutsideDraft; readonly photoUpload: ReturnType<typeof useOrderPhotoUpload>
  readonly onClose: () => void; readonly onSave: (draft: OutsideDraft) => void
}) {
  const [draft, setDraft] = useState<OutsideDraft>(start)
  const [errors, setErrors] = useState<OutsideErrors>({})
  const focus = useFocusById()
  function save() {
    if (photoUpload.uploading) return
    const found = checkOutside(draft, true, today())
    setErrors(found)
    const box = outsideBox(found, 'sell-rx')
    if (box) return focus(box)
    onSave(draft)
  }
  return <Modal open onClose={() => { if (!photoUpload.uploading) onClose() }} title="Doctor’s prescription"
    description={drug ? `${drug} needs a prescription.` : undefined}
    footer={<><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" icon={drug ? Plus : Check} aria-disabled={photoUpload.uploading || undefined} onClick={save}>{drug ? 'Add to basket' : 'Save'}</Button></>}>
    <OutsideFields idBase="sell-rx" outside={draft} errors={errors} contact={false} paper="prescription" photoUpload={photoUpload} photo={false}
      onPhoto={photo => { setDraft(current => ({ ...current, photo })); setErrors({}) }}
      onChange={next => { setDraft(next); setErrors({}) }} />
  </Modal>
}

/**
 * Pay: the bill, and the payment step (Take payment, Send to cashier, Bill follows, by the payment setup). However it
 * was paid (this drawer, the payment step's own, or at the cashier and then Check again), the sale as paid is kept: the
 * hand-over sends its version. What was recorded shows here whenever it is less than the whole. A transfer nobody has confirmed keeps the sale here, and never opens the hand-over; the
 * next customer can be served meanwhile, as the sale stays in Sales & receipts. Its directions don't, so the Medicine
 * list can be printed or shared here already.
 */
function PayStage({ facilityId, sale, settings, permissions, paying, onPayingChange, list, onSettings, onSale, onCleared, onStartAgain }: {
  readonly facilityId: string; readonly sale: Bill; readonly settings: PaymentSettings | null; readonly permissions: readonly string[]
  readonly paying: boolean; readonly onPayingChange: (open: boolean) => void; readonly onSale: (bill: Bill) => void
  readonly list: SaleList; readonly onSettings: (settings: PaymentSettings) => void
  readonly onCleared: () => void; readonly onStartAgain: () => void
}) {
  const { facility } = useDeptAccess()
  const paid = useRef<Bill | null>(null)
  const focus = useFocusById()
  /** Start again is asked about: the bill is being read, can't be, doesn't hold the payment sent on it, or has changed without it. */
  const [leaving, setLeaving] = useState<'checking' | 'unread' | 'not-there' | 'changed' | null>(null)
  const look = useRef(0)
  // An answer that comes once this page is gone starts nothing.
  useEffect(() => () => { look.current += 1 }, [])
  function stay() { look.current += 1; setLeaving(null) }
  /**
   * A payment sent on this sale with no good answer can still land after the basket is emptied: the bill is read first.
   * Paid by now, the payment drawer shows it, with the change to give; else a new sale is asked about.
   */
  async function leave() {
    if (unansweredOn(facilityId, sale.id).length === 0) { ask(onStartAgain); return }
    const asked = look.current += 1
    setLeaving('checking')
    const result = await commerce.bill(facilityId, sale.id).catch(() => null)
    if (look.current !== asked) return
    if (!result?.ok) { setLeaving('unread'); return }
    if (hasLanded(facilityId, result.data) || result.data.status === 'paid') { setLeaving(null); onPayingChange(true); return }
    billReadSince(facilityId, result.data)
    onSale(result.data)
    // The bill moved on without it: the server refuses it now, so it can't arrive any more.
    setLeaving(unansweredOn(facilityId, sale.id).length === 0 ? 'changed' : 'not-there')
  }
  const stillDue = sale.status !== 'void' && !refundedSale(sale) && sale.dueKobo > 0
  const waiting = sale.dueKobo <= 0 && waitingForCheckKobo(sale) > 0
  const next = waiting ? 'New sale' : 'Start again'
  const onlyHere = sale.status !== 'void' && !refundedSale(sale) && hasDirections(list.medicines)
  const { ask, sheet } = useAskBeforeNext(next, onlyHere && !list.kept ? DIRECTIONS_ONLY_HERE : '')
  return <div data-layout="column" className="mx-auto flex w-full max-w-2xl flex-col gap-4">
    <PageHeader title={<span id="sell-pay-title" tabIndex={-1} className="outline-none">Pay</span>} description={`${billName(sale)} · Bill ${sale.number}`} />
    {settings?.version === 0 && stillDue ? <SetupFirst made facilityId={facilityId} settings={settings} canSave={permissions.includes('billing.settings.manage')}
      onRead={read => { onSettings(read); if (read.version > 0) focus('sell-pay-title', true) }} /> : null}
    <BillSummary bill={sale} />
    {sale.status === 'void' ? <CancelledNote /> : refundedSale(sale) ? <RefundedNote canCancel={permissions.includes('billing.bill.adjust')} /> : settings ? <PaymentStep key={sale.id} facilityId={facilityId} summary={summaryOf(sale)} settings={settings} permissions={permissions}
      subject={null} verb="hand over" headingId="sell-payment" held={sale} onBill={onSale} onCleared={onCleared} counterSale />
      : <NotSwitchedOn />}
    {onlyHere ? <ListOnly sale={sale} list={list} facilityName={facility?.name} next={next} /> : null}
    <FormActions sticky={false} align="start">
      {waiting ? <Button icon={Plus} onClick={() => ask(onStartAgain)}>New sale</Button> : <Button variant="ghost" onClick={() => void leave()}>Start again</Button>}
    </FormActions>
    {waiting ? <p className="m-0 text-[0.875rem] text-ink-2">You can serve the next customer now. This sale stays in Sales &amp; receipts: hand the items over from there once the transfer is confirmed.</p> : null}
    {/* Opened at once when the counter takes payment: the quickest way through. */}
    <TakePayment open={paying} bill={sale} onPaid={bill => { paid.current = bill; onSale(bill) }}
      onClose={() => { onPayingChange(false); const bill = paid.current; paid.current = null; focus('sell-pay-title', true); if (bill && billCleared(bill)) onCleared() }} />
    <Modal open={leaving !== null} onClose={stay} title="Start again?" size="sm"
      footer={<><Button onClick={stay}>Cancel</Button><Button variant="primary" loading={leaving === 'checking'} onClick={() => { setLeaving(null); ask(onStartAgain) }}>Start again</Button></>}>
      <div className="flex flex-col gap-4">
        <p role="status" className="m-0 text-body text-ink">{leaving === 'checking' ? `Checking Bill ${sale.number}. The last payment may have been saved.`
          : leaving === 'changed' ? <>The last payment was not saved. Bill {sale.number} {sale.status === 'void' ? 'was cancelled' : 'has changed'}{stillDue ? <>: {naira(sale.dueKobo)} is still due</> : null}.</>
          : <>{leaving === 'unread' ? `We couldn’t check Bill ${sale.number}. The last payment may have been saved, or may still arrive.`
            : `The last payment is not on Bill ${sale.number} yet, but it may still arrive.`} If you take the money again on a new sale, it is taken twice.</>}</p>
        <p className="m-0 text-caption text-ink-3">{leaving === 'checking' || leaving === 'changed' ? '' : 'To check again, choose Cancel, then Take payment. '}This sale stays in Sales &amp; receipts.</p>
      </div>
    </Modal>
    {sheet}
  </div>
}

/**
 * Hand over: what goes across the counter, then one press records it (stock comes off the shelf), with the version of the
 * sale as paid. Refused because the sale changed meanwhile (nothing was recorded), it is read again and the next press
 * is a new request; one someone else already handed over is finished. After a lost answer it is read again too: handed over
 * already, it is finished; else the next press is the same request, or a new one where the sale changed.
 */
function HandOverStage({ facilityId, sale, lines, list, permissions, onSale, onHandedOver }: {
  readonly facilityId: string; readonly sale: Bill; readonly lines: readonly Line[]; readonly list: SaleList; readonly permissions: readonly string[]
  readonly onSale: (bill: Bill) => void; readonly onHandedOver: (bill: Bill) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lost, setLost] = useState(false)
  const [off, setOff] = useState(false)
  const [key, setKey] = useState(() => crypto.randomUUID())
  const stillUnsure = useStillUnsure()
  const { facility } = useDeptAccess()
  const may = permissions.includes('pharmacy.dispensing.create')
  const onlyHere = hasDirections(list.medicines)
  /** It can't be finished here, or not at once: the Medicine list is offered here, as the page that would offer it may never come. */
  const listHere = onlyHere && (!may || off || error !== '')
  const { sheet } = useAskBeforeNext(undefined, !onlyHere || list.kept ? '' : listHere ? DIRECTIONS_ONLY_HERE
    : 'The directions you typed are only on this page. Press Handed over first, then print or share the Medicine list.')
  async function handOver() {
    if (busy) return
    setBusy(true); setError(''); setOff(false)
    const result = await commerce.handOverSale(facilityId, sale.id, key, sale.version)
    if (result.ok) { setBusy(false); onHandedOver(result.data.bill); return }
    const unsure = stillUnsure(key, result)
    setLost(unsure)
    if (!unsure) {
      if (result.notAvailable) { setBusy(false); setOff(true); return }
      if (!SALE_MOVED.has(result.code ?? '')) { setBusy(false); setError(result.error); return }
      setKey(crypto.randomUUID())
    }
    const fresh = await commerce.bill(facilityId, sale.id)
    setBusy(false)
    if (!fresh.ok) { setError(reasonOf(result)); return }
    if (fresh.data.handedOverAt) { onHandedOver(fresh.data); return }
    if (unsure && fresh.data.version <= sale.version) { setError(reasonOf(result)); return }
    setLost(false); setKey(crypto.randomUUID()); onSale(fresh.data); setError(SALE_CHANGED)
  }
  return <div data-layout="column" className="mx-auto flex w-full max-w-2xl flex-col gap-4">
    <PageHeader title={<span id="sell-handover-title" tabIndex={-1} className="outline-none">Hand over</span>}
      description={`${billName(sale)} · Bill ${sale.number}`} />
    <Card>
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {sale.lines.filter(billLine => !billLine.cancelled).map(billLine => {
          const line = lines.find(entry => entry.item.id === billLine.catalogueItemId)
          return <li key={billLine.id} className="flex items-center gap-4 px-5 py-4">
            {line ? <ItemCover imageUrl={line.item.imageUrl} form={drugFormFromCatalogue(line.item.form)} /> : null}
            <div className="min-w-0 flex-1">
              <p className="m-0 text-[1.0625rem] font-semibold text-ink break-words"><span className="tabular">{billLine.quantity} ×</span> {billLine.name}</p>
              {typedDirections(line).length ? <p className="m-0 text-[0.875rem] text-ink-2 [overflow-wrap:anywhere]">{typedDirections(line).map(({ text }) => text).join(' · ')}</p> : null}
            </div>
          </li>
        })}
      </ul>
    </Card>
    {off ? <NotSwitchedOn message={NOT_SET_UP_UNSAVED} /> : null}
    {error ? <NotSaved lost={lost} title="Not recorded" unknown="We don’t know yet if this was recorded" again="Press Handed over again: it won’t be done twice.">{error}</NotSaved> : null}
    {may ? <FormActions>
      <Button variant="primary" size="lg" icon={PackageCheck} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={() => void handOver()}>
        {busy ? 'Recording…' : 'Handed over'}</Button>
    </FormActions> : <Alert intent="info" title="A pharmacist hands it over">Your role can’t hand over medicines. Ask a pharmacist to finish this sale.</Alert>}
    {listHere ? <ListOnly sale={sale} list={list} facilityName={facility?.name} /> : null}
    {sheet}
  </div>
}

/** What a stage needs of the sale's Medicine list: the medicines, who prescribed them, and whether the list was printed or shared. */
interface SaleList {
  readonly medicines: ReturnType<typeof medicinesSold>; readonly prescription: OutsideDraft | null
  readonly kept: boolean; readonly onKept: () => void
}

/** The Medicine list to print or share before there is a receipt, with what is lost without it. `next`: the button that would lose it. */
function ListOnly({ sale, list, facilityName, next }: {
  readonly sale: Bill; readonly list: SaleList; readonly facilityName: string | undefined; readonly next?: string
}) {
  return <>
    <OnlyCopyNote kept={list.kept} next={next} />
    <PrintOrShare sale={sale} onKept={list.onKept}
      list={<MedicineList sale={sale} medicines={list.medicines} prescription={list.prescription} facility={{ name: facilityName }} />} />
  </>
}

/**
 * Done: the receipt or the Medicine list to print or share, "Give them a Health ID" when the sale has none, and the next
 * sale. Directions typed for it are kept nowhere else, so that is said here, and asked about once before the next sale where
 * the list was neither printed nor shared.
 */
function DoneStage({ facilityId, sale, settings, list, onSale, onNext }: {
  readonly facilityId: string; readonly sale: Bill; readonly settings: PaymentSettings | null; readonly list: SaleList
  readonly onSale: (bill: Bill) => void; readonly onNext: () => void
}) {
  const { facility } = useDeptAccess()
  const receipt = useCommerceRead<ReceiptData>(`receipt:${facilityId}:${sale.id}:${sale.version}`, signal => commerce.receipt(facilityId, sale.id, signal, keptPaymentId(sale)))
  const onlyHere = hasDirections(list.medicines)
  const { ask, sheet, onUnfinished } = useAskBeforeNext('New sale', onlyHere && !list.kept ? DIRECTIONS_ONLY_HERE : '')
  /** Made with a Health ID already: said here. One put on it now is said where that is done (GiveHealthId). */
  const [named] = useState(sale.patient !== null)
  const at = receipt.data?.facility
  return <div data-layout="column" className="mx-auto flex w-full max-w-2xl flex-col gap-4">
    <div className="flex items-center gap-3">
      <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-ink"><CircleCheck className="size-6" aria-hidden /></span>
      <h1 id="sell-done-title" tabIndex={-1} className="m-0 text-title-1 text-ink outline-none">Sale complete</h1>
    </div>
    {named ? <p className="m-0 text-[0.875rem] text-ink-2">{SALE_UNDER_NAME}</p> : null}
    {onlyHere ? <OnlyCopyNote kept={list.kept} next="New sale" /> : null}
    <PrintOrShare sale={sale} onKept={list.onKept}
      receipt={{ data: receipt.data, paper: <Receipt bill={sale} receipt={receipt.data} facilityName={facility?.name} hmos={settings?.hmos} footer={settings?.receiptFooter} /> }}
      list={list.medicines.length ? <MedicineList sale={sale} medicines={list.medicines} prescription={list.prescription}
        facility={{ name: at?.name ?? facility?.name, address: at?.address, phone: at?.phone }} /> : null} />
    <GiveHealthId idBase="sell-after" facilityId={facilityId} bill={sale} closeTo="sell-done-title" onAttached={onSale} onUnfinished={onUnfinished} />
    <FormActions>
      <Button variant="primary" size="lg" icon={Plus} onClick={() => ask(onNext)}>New sale</Button>
    </FormActions>
    {sheet}
  </div>
}

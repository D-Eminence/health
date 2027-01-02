import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { Switch } from '../../../kasuwa/interactive'
import { Alert, Button, Field, Input, PageHeader, Select, Textarea, cx } from '../../../kasuwa/ui'
import { useAttemptKey } from './attemptKey'
import { LIMITS, NOT_ACCEPTED } from './limits'
import { naira } from './money'
import { TransferCheckNote } from './TransferCheckNote'
import { useCommerceRead } from './useCommerceRead'
import { FormActions, FormPage, LoadingRows, Step } from '../../../kasuwa/parts'
import { useToast } from '../../../kasuwa/toast'
import { useRadioKeys } from '../../../kasuwa/useRadioKeys'
import { waitingHere } from '../../../pageFocus'
import { useFocusById } from '../../../staff/focus'
import { useDeptAccess } from '../parts/access'
import { commerce, METHOD_LABEL, PAYMENT_METHODS, type CatalogueItem, type DayCloseBy, type ListPage, type PaymentMethod, type PaymentSettings } from './api'
import { NotSaved } from './NotSaved'
import { BILLING_OFF, NOT_SWITCHED_ON, NotSwitchedOn } from './NotSwitchedOn'
import { reasonOf, useStillUnsure } from './stillUnsure'

const WHERE: readonly { value: PaymentSettings['wherePaid']; title: string; hint: string }[] = [
  { value: 'cashier', title: 'At the cashier', hint: 'Patients pay at one desk, then bring the receipt to the pharmacy or lab.' },
  { value: 'counter', title: 'At the counter', hint: 'The pharmacy and the lab take payment themselves.' },
  { value: 'both', title: 'Either', hint: 'The cashier, or the pharmacy or lab counter.' },
]
const CLOSE_BY: readonly { value: DayCloseBy; title: string; hint: string }[] = [
  { value: 'facility', title: 'Whole facility', hint: 'One day for everyone.' },
  { value: 'cashier', title: 'Each cashier', hint: 'Every staff member opens and closes their own.' },
  { value: 'till', title: 'Each till', hint: 'Pick the till when opening.' },
]
const METHOD_HINT: Readonly<Record<PaymentMethod, string>> = {
  cash: 'Notes and coins. The screen works out the change.',
  pos: 'Card on your POS terminal. Staff type the reference (RRN) on the slip.',
  transfer: 'To the facility’s bank account. Shows “Waiting for check” until someone confirms it arrived.',
  hmo: 'HMO or NHIA cover. Staff choose the HMO and type the approval code. Recorded as owed by the HMO, not as money paid.',
  waiver: 'No charge, with a reason. Only staff allowed to waive can use it.',
}

/**
 * Counter or cashier, in one plain line under the choice (2A): the setting is the whole facility's, so at a hospital it
 * moves the pharmacy and the lab together, and with the cashier their own staff can't take payment (hid-system 0160,
 * PAYMENT_AT_CASHIER_ONLY). Nothing is chosen for the facility: the form starts from what it answered.
 */
export const WHERE_EXPLAINED = 'This is one choice for the whole facility. With “At the counter” or “Either”, staff at the pharmacy or lab counter take payment themselves. '
  + 'With “At the cashier”, only the cashier takes payment, and patients are sent there with the bill number.'

/** What a facility with no setup answers (BILL-1 §1): pay at the cashier, cash, POS and transfer, nothing waits for payment. */
const DEFAULTS: PaymentSettings = {
  wherePaid: 'cashier', methods: ['cash', 'pos', 'transfer'], payBefore: { pharmacy: false, lab: false }, allowDeferredFor: ['emergency'],
  transferAccount: null, hmos: [], receiptFooter: null, dayCloseBy: 'facility', tills: [], checkInChargeItemId: null,
  payBeforeAvailable: false, onlinePaymentAvailable: false, version: 0,
}

/** Where each part is answered, in the page's order: a setup that can't be saved goes to the first that is wrong. */
const BOXES = [['methods', 'methods'], ['bankName', 'bank'], ['accountName', 'acname'], ['accountNumber', 'acno'], ['hmos', 'hmo'], ['footer', 'footer'], ['tills', 'till']] as const

/** An HMO or till as the form keeps it: one already saved keeps its id; a new one has none until it is saved. */
interface Entry { key: string; id?: string; name: string; active: boolean }
const entriesOf = (list: readonly { id: string; name: string; active?: boolean }[]): Entry[] =>
  list.map(entry => ({ key: entry.id, id: entry.id, name: entry.name, active: entry.active !== false }))
/** A list that may have been changed while it was being saved: a new one has its id by now, and one taken off since is kept as not active. */
function savedMeanwhile(list: readonly Entry[], answer: Parameters<typeof entriesOf>[0]): readonly Entry[] {
  const saved = entriesOf(answer)
  const named = (among: readonly Entry[], { name }: Entry) => among.find(one => one.name.toLowerCase() === name.toLowerCase())
  return [...list.map(entry => ({ ...entry, id: entry.id ?? named(saved, entry)?.id })), ...saved.filter(entry => !named(list, entry)).map(entry => ({ ...entry, active: false }))]
}
/** Enter held down is one press: by then the keyboard is on the next one's button. */
const pressedOnce = (event: KeyboardEvent) => { if (event.key === 'Enter' && event.repeat) event.preventDefault() }

/**
 * Payment setup (docs/POINT_OF_CARE_SPEC.md §1): where people pay, the ways this facility takes, whether the pharmacy and
 * the lab wait for payment, the account for transfers, and the HMOs it accepts. Health ID records payments; it never
 * moves money, so the account is only shown to patients paying by transfer.
 */
export function PaymentSetup() {
  const { facilityId } = useDeptAccess()
  const settings = useCommerceRead<PaymentSettings>(facilityId ? `settings:${facilityId}` : null, signal => commerce.paymentSettings(facilityId!, signal))
  const [changedMeanwhile, setChangedMeanwhile] = useState(false)
  const focus = useFocusById()
  /** The version a form saved while somebody went on in it: that one is not drawn anew. */
  const [goesOn, setGoesOn] = useState<{ readonly version: number; readonly form: number } | null>(null)
  // Payment setup that answers 404: billing is not switched on here.
  if (settings.status === 'off') return <div className="flex flex-col gap-5"><PageHeader title="Payment setup" /><NotSwitchedOn message={BILLING_OFF} /></div>
  if (settings.status === 'loading' && settings.data === null) return <div className="flex flex-col gap-5"><PageHeader title="Payment setup" /><LoadingRows rows={4} label="Loading payment setup" /></div>
  if (settings.status === 'error' && settings.data === null) return <div className="flex flex-col gap-5">
    <PageHeader title="Payment setup" />
    <Alert intent="error" title="Couldn’t load payment setup" action={<Button size="sm" onClick={settings.reload}>Try again</Button>}>{settings.error}</Alert>
  </div>
  const initial = settings.data ?? DEFAULTS
  // Refused because someone else saved the setup meanwhile: it is read again, and the form (keyed on the version read)
  // starts again from what they saved, saying so.
  const form = goesOn?.version === initial.version ? goesOn.form : initial.version
  return <SetupForm key={form} initial={initial} changedMeanwhile={changedMeanwhile}
    onSaved={(saved, wentOn) => {
      setChangedMeanwhile(false); setGoesOn(wentOn ? { version: saved.version, form } : null); settings.replace(saved)
      if (!wentOn) focus(TITLE)
    }}
    onStale={() => { setChangedMeanwhile(true); settings.reload() }} />
}

/** The page's title: the form is drawn anew as it is saved, and the work goes on from the top. */
const TITLE = 'payment-setup-title'
/** Payment setup refused because it changed since it was read: read again at once, so the words say so. */
const SETUP_CHANGED = 'Someone else saved the payment setup meanwhile. It has been read again and now shows what they saved: make your changes again, then save.'

function SetupForm({ initial, changedMeanwhile, onSaved, onStale }: {
  readonly initial: PaymentSettings; readonly changedMeanwhile: boolean
  /** `wentOn`: the person did something else on the page before the answer came. */
  readonly onSaved: (settings: PaymentSettings, wentOn: boolean) => void; readonly onStale: () => void
}) {
  const { facilityId } = useDeptAccess()
  const ids = useId()
  const toast = useToast()
  const focus = useFocusById()
  const [wherePaid, setWherePaid] = useState(initial.wherePaid)
  const [methods, setMethods] = useState<readonly PaymentMethod[]>(initial.methods)
  const [payBefore, setPayBefore] = useState(initial.payBefore)
  // Pay before waits for the clinical lead's sign-off (BILL-3): built, and switched off until then.
  const payBeforeOn = initial.payBeforeAvailable === true
  // Emergencies are always served first: always ticked, and it can't be changed (BILL-3).
  const [deferred, setDeferred] = useState<readonly ('emergency' | 'inpatient')[]>(() => ['emergency', ...initial.allowDeferredFor.filter(reason => reason === 'inpatient')])
  const [checkInItem, setCheckInItem] = useState(initial.checkInChargeItemId ?? '')
  const [bankName, setBankName] = useState(initial.transferAccount?.bankName ?? '')
  const [accountName, setAccountName] = useState(initial.transferAccount?.accountName ?? '')
  const [accountNumber, setAccountNumber] = useState(initial.transferAccount?.accountNumber ?? '')
  const [hmos, setHmos] = useState<readonly Entry[]>(() => entriesOf(initial.hmos))
  const [newHmo, setNewHmo] = useState('')
  const [footer, setFooter] = useState(initial.receiptFooter ?? '')
  // A setup saved before these were asked has neither: one day for the whole facility, as before.
  const [closeBy, setCloseBy] = useState<DayCloseBy>(initial.dayCloseBy ?? 'facility')
  const [tills, setTills] = useState<readonly Entry[]>(() => entriesOf(initial.tills ?? []))
  const [newTill, setNewTill] = useState('')
  /** The HMO or till just added or taken off, said for those who can't see the list change. */
  const [told, setTold] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  /** Whether something was typed or chosen since Save setup was pressed. */
  const changed = useRef(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [lost, setLost] = useState(false)
  const keyFor = useAttemptKey()
  const stillUnsure = useStillUnsure()
  /** The request field the server refused, whose boxes are marked until something is changed. */
  const [refused, setRefused] = useState<string | null>(null)

  const whereRadio = useRadioKeys(WHERE.map(option => option.value), wherePaid, setWherePaid)
  const closeRadio = useRadioKeys(CLOSE_BY.map(option => option.value), closeBy, setCloseBy)

  const has = (method: PaymentMethod) => methods.includes(method)
  const services = useCommerceRead<ListPage<CatalogueItem>>(facilityId ? `services:${facilityId}` : null,
    signal => commerce.catalogueItems(facilityId!, { kind: 'other', active: true }, signal))
  const toggle = (method: PaymentMethod, on: boolean) => setMethods(previous => PAYMENT_METHODS.filter(m => m === method ? on : previous.includes(m)))
  const toggleDeferred = (reason: 'emergency' | 'inpatient', on: boolean) =>
    setDeferred(previous => (['emergency', 'inpatient'] as const).filter(r => r === reason ? on : previous.includes(r)))
  const transferStarted = bankName.trim() !== '' || accountName.trim() !== '' || accountNumber.trim() !== ''
  const errors = {
    methods: methods.length === 0 ? 'Choose at least one way to pay.' : null,
    bankName: (has('transfer') || transferStarted) && bankName.trim().length < 2 ? 'Type the bank’s name.' : null,
    accountName: (has('transfer') || transferStarted) && accountName.trim().length < 2 ? 'Type the name on the account.' : null,
    accountNumber: (has('transfer') || transferStarted) && !/^\d{10}$/.test(accountNumber.replace(/\s/g, '')) ? 'Type the 10-digit account number (NUBAN).' : null,
    hmos: has('hmo') && !hmos.some(hmo => hmo.active) ? 'Add at least one HMO, or turn HMO off above.' : null,
    tills: closeBy === 'till' && !tills.some(till => till.active) ? 'Add at least one till, or pick another way above.' : null,
    footer: footer.trim().length > LIMITS.receiptFooter ? 'Keep the line to 300 characters.' : null,
  }
  const blocked = Object.values(errors).some(Boolean)
  // What each part says: the check's words after a try, else that the server refused it.
  const at = (field: string, error: string | null) => (tried ? error : null) ?? (refused === field ? NOT_ACCEPTED : null)
  const shown = {
    methods: at('methods', errors.methods), bankName: at('transferAccount', errors.bankName), accountName: at('transferAccount', errors.accountName),
    accountNumber: at('transferAccount', errors.accountNumber), hmos: at('hmos', errors.hmos), tills: at('tills', errors.tills),
    footer: errors.footer ?? at('receiptFooter', null), checkIn: at('checkInChargeItemId', null),
  }
  const marked = Object.values(shown).some(Boolean)

  function addHmo() {
    const name = newHmo.trim()
    if (name.length < 2 || name.length > LIMITS.hmoOrTill) return
    const same = hmos.find(hmo => hmo.name.toLowerCase() === name.toLowerCase())
    // One switched off comes back on; a new one has no id until it is saved.
    setHmos(previous => same ? previous.map(hmo => hmo === same ? { ...hmo, active: true } : hmo) : [...previous, { key: crypto.randomUUID(), name, active: true }])
    setNewHmo('')
    added(name, same, `${ids}-hmo`)
  }

  function addTill() {
    const name = newTill.trim()
    if (name.length < 2 || name.length > LIMITS.hmoOrTill) return
    const same = tills.find(till => till.name.toLowerCase() === name.toLowerCase())
    setTills(previous => same ? previous.map(till => till === same ? { ...till, active: true } : till) : [...previous, { key: crypto.randomUUID(), name, active: true }])
    setNewTill('')
    added(name, same, `${ids}-till`)
  }

  /** The next name is typed in the same `box`; the Add button waits for it. */
  function added(name: string, same: Entry | undefined, box: string) {
    setTold(same?.active ? `${same.name} is already in the list` : `${same?.name ?? name} added`)
    focus(box)
  }

  /** Takes an HMO or a till off. The button goes with it: on to the next one's, else to the box for a name. */
  function takeOff(entry: Entry, list: readonly Entry[], set: (list: readonly Entry[]) => void, box: string) {
    const active = list.filter(one => one.active)
    const next = active[active.indexOf(entry) + 1]
    set(entry.id ? list.map(one => one === entry ? { ...entry, active: false } : one) : list.filter(one => one !== entry))
    setTold(`${entry.name} removed`)
    focus(next ? `${ids}-off-${next.key}` : box)
  }

  async function save() {
    setTried(true)
    if (!facilityId) return
    if (blocked) { focus(`${ids}-${BOXES.find(([field]) => errors[field])![1]}`); return }
    setBusy(true); setProblem(null); setRefused(null); setLost(false)
    // An HMO or till is never deleted: one taken off is sent as not active, and keeps its history (BILL-1 §1).
    const entry = ({ id, name, active }: Entry) => ({ ...(id ? { id } : {}), name, active })
    const next = {
      wherePaid, methods: [...methods], payBefore: payBeforeOn ? payBefore : { pharmacy: false, lab: false },
      allowDeferredFor: [...deferred],
      transferAccount: has('transfer') || transferStarted
        ? { bankName: bankName.trim(), accountName: accountName.trim(), accountNumber: accountNumber.replace(/\s/g, '') } : null,
      hmos: hmos.map(entry), receiptFooter: footer.trim() || null, dayCloseBy: closeBy, tills: tills.map(entry),
      checkInChargeItemId: checkInItem || null, expectedVersion: initial.version,
    }
    const key = keyFor(JSON.stringify(next))
    changed.current = false
    const stillHere = waitingHere()
    const result = await commerce.savePaymentSettings(facilityId, next, key)
    setBusy(false)
    const unsure = stillUnsure(key, result)
    if (result.ok) {
      toast.success({ title: 'Payment setup saved' })
      // Who went on stays there, with what was typed or chosen meanwhile, for the next save.
      const wentOn = changed.current || !stillHere()
      if (wentOn) {
        setTried(false)
        setHmos(list => savedMeanwhile(list, result.data.hmos)); setTills(list => savedMeanwhile(list, result.data.tills ?? []))
      }
      onSaved(result.data, wentOn)
      return
    }
    if (unsure) { setProblem(reasonOf(result)); setLost(true); return }
    if (result.notAvailable) { setProblem(NOT_SWITCHED_ON); return }
    if (result.code === 'VERSION_CONFLICT' || result.code === 'PRECONDITION_FAILED') {
      // Nothing was saved: read again, and the next press is a new request with the version read.
      setProblem(SETUP_CHANGED); onStale()
      return
    }
    setRefused(result.code === 'VALIDATION_FAILED' ? result.field ?? null : null)
    setProblem(result.error)
  }

  return (
    <FormPage title={<span id={TITLE} tabIndex={-1} className="outline-none">Payment setup</span>} description="How this facility takes payment.">
      <form className="flex flex-col gap-4" noValidate onSubmit={event => { event.preventDefault(); void save() }}
        onChange={() => { changed.current = true; setRefused(null) }} onClick={() => { changed.current = true }}>
        <p role="status" className="sr-only">{told}</p>
        <Step as="h2" n={1} title="Where people pay">
          <div role="radiogroup" aria-label="Where people pay" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2">
            {WHERE.map((option, index) => {
              const on = option.value === wherePaid
              return (
                <button key={option.value} {...whereRadio(index)} type="button" role="radio" aria-checked={on} onClick={() => setWherePaid(option.value)}
                  className={cx('flex min-h-[44px] cursor-pointer flex-col items-start gap-1 rounded-lg border-0 bg-surface px-3.5 py-3 text-left ring-1 ring-inset',
                    on ? 'ring-2 ring-brand' : 'ring-line hover:ring-line-strong')}>
                  <span className="text-sm font-semibold text-ink">{option.title}</span>
                  <span className="text-[0.78125rem] text-ink-3">{option.hint}</span>
                </button>
              )
            })}
          </div>
          <p className="m-0 text-[0.8125rem] text-ink-2">{WHERE_EXPLAINED}</p>
        </Step>

        <Step as="h2" n={2} title="Ways to pay" hint="Only these show when someone takes payment.">
          <div id={`${ids}-methods`} role="group" tabIndex={-1} aria-label="Ways to pay" aria-describedby={shown.methods ? `${ids}-methods-error` : undefined}
            className="flex flex-col gap-4 rounded-lg outline-none focus-visible:shadow-[var(--shadow-focus)]">
            {PAYMENT_METHODS.map(method => <Switch key={method} checked={has(method)} onChange={on => toggle(method, on)} label={METHOD_LABEL[method]} description={METHOD_HINT[method]} />)}
          </div>
          {shown.methods ? <p id={`${ids}-methods-error`} className="m-0 text-xs font-medium text-danger-ink">{shown.methods}</p> : null}
          <TransferCheckNote transfers={has('transfer')} />
        </Step>

        <Step as="h2" n={3} title="Pay before" hint="Whether work waits for payment.">
          {!payBeforeOn ? <p className="m-0 text-[0.8125rem] text-ink-2">Not switched on yet. It waits for the clinical lead’s sign-off; until then the pharmacy and the lab never wait for payment.</p> : null}
          <Switch checked={payBeforeOn && payBefore.pharmacy} disabled={!payBeforeOn} onChange={on => setPayBefore(previous => ({ ...previous, pharmacy: on }))}
            label="Pharmacy dispenses only when paid" description={!payBeforeOn ? 'Not switched on yet.' : payBefore.pharmacy ? 'Drugs are handed over once the bill is paid.' : 'Drugs can be handed over before payment.'} />
          <Switch checked={payBeforeOn && payBefore.lab} disabled={!payBeforeOn} onChange={on => setPayBefore(previous => ({ ...previous, lab: on }))}
            label="Lab takes the sample only when paid" description={!payBeforeOn ? 'Not switched on yet.' : payBefore.lab ? 'The sample is taken once the bill is paid.' : 'The sample can be taken before payment.'} />
          <div className="border-t border-line pt-4">
            <p className="m-0 mb-3 text-[0.8125rem] font-medium text-ink-2">Serve now, bill follows</p>
            <div className="flex flex-col gap-4">
              <Switch checked disabled onChange={() => undefined} label="Emergencies"
                description="Always: emergency and unknown patients are served first, and their bill follows. This can’t be switched off." />
              <Switch checked={deferred.includes('inpatient')} onChange={on => toggleDeferred('inpatient', on)} label="Admitted patients" description="Added to the bill paid at discharge." />
            </div>
          </div>
        </Step>

        <Step as="h2" n={4} title="Transfer account" hint={has('transfer') ? 'Shown to staff when a patient pays by transfer.' : 'Only needed when you take transfers.'}>
          <Field label="Bank" htmlFor={`${ids}-bank`} error={shown.bankName} errorId={`${ids}-bank-error`} optional={!has('transfer')}>
            <Input id={`${ids}-bank`} autoComplete="off" maxLength={LIMITS.bank} value={bankName} onChange={event => setBankName(event.target.value)} placeholder="Zenith Bank" aria-invalid={Boolean(shown.bankName)} aria-describedby={shown.bankName ? `${ids}-bank-error` : undefined} />
          </Field>
          <Field label="Account name" htmlFor={`${ids}-acname`} error={shown.accountName} errorId={`${ids}-acname-error`} optional={!has('transfer')}>
            <Input id={`${ids}-acname`} autoComplete="off" maxLength={LIMITS.bank} value={accountName} onChange={event => setAccountName(event.target.value)} aria-invalid={Boolean(shown.accountName)} aria-describedby={shown.accountName ? `${ids}-acname-error` : undefined} />
          </Field>
          <Field label="Account number" htmlFor={`${ids}-acno`} error={shown.accountNumber} errorId={`${ids}-acno-error`} optional={!has('transfer')} hint="10 digits">
            <Input id={`${ids}-acno`} inputMode="numeric" autoComplete="off" maxLength={13} className="tabular" value={accountNumber}
              onChange={event => setAccountNumber(event.target.value)} aria-invalid={Boolean(shown.accountNumber)} aria-describedby={shown.accountNumber ? `${ids}-acno-error` : undefined} />
          </Field>
        </Step>

        <Step as="h2" n={5} title="HMOs" hint="HMOs and insurers you accept, NHIA included.">
          {hmos.some(hmo => hmo.active) ? (
            <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-lg p-0 ring-1 ring-line">
              {hmos.filter(hmo => hmo.active).map(hmo => (
                <li key={hmo.key} className="flex items-center justify-between gap-3 py-1 pr-1 pl-3.5">
                  <span className="min-w-0 break-words text-sm text-ink">{hmo.name}</span>
                  <Button id={`${ids}-off-${hmo.key}`} variant="ghost" size="sm" icon={X} aria-label={`Stop accepting ${hmo.name}`} className="size-11 px-0 sm:size-9"
                    onKeyDown={pressedOnce} onClick={() => takeOff(hmo, hmos, setHmos, `${ids}-hmo`)} />
                </li>
              ))}
            </ul>
          ) : <p className="m-0 text-[0.8125rem] text-ink-3">No HMOs yet.</p>}
          {hmos.some(hmo => !hmo.active) ? <p className="m-0 text-[0.8125rem] text-ink-3">No longer accepted (kept for past bills): {hmos.filter(hmo => !hmo.active).map(hmo => hmo.name).join(', ')}. Add one again to accept it.</p> : null}
          <div className="flex gap-2">
            <Input id={`${ids}-hmo`} aria-label="HMO name" placeholder="NHIA, Hygeia HMO…" autoComplete="off" maxLength={LIMITS.hmoOrTill} value={newHmo} className="flex-1"
              aria-invalid={Boolean(shown.hmos)} aria-describedby={shown.hmos ? `${ids}-hmo-error` : undefined}
              onChange={event => { setNewHmo(event.target.value); setTold('') }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addHmo() } }} />
            <Button icon={Plus} onClick={addHmo} disabled={newHmo.trim().length < 2}>Add HMO</Button>
          </div>
          {shown.hmos ? <p id={`${ids}-hmo-error`} className="m-0 text-xs font-medium text-danger-ink">{shown.hmos}</p> : null}
          <Field label="Line at the foot of each receipt" optional htmlFor={`${ids}-footer`} className="border-t border-line pt-4" error={shown.footer} errorId={`${ids}-footer-error`}>
            <Textarea id={`${ids}-footer`} rows={2} maxLength={LIMITS.receiptFooter} aria-invalid={Boolean(shown.footer)} aria-describedby={shown.footer ? `${ids}-footer-error` : undefined} value={footer} onChange={event => setFooter(event.target.value)} placeholder="Thank you. Keep this receipt for the pharmacy or lab." />
          </Field>
        </Step>

        <Step as="h2" n={6} title="Closing the day" hint="Who counts the cash and closes the day.">
          <div role="radiogroup" aria-label="Closing the day" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2">
            {CLOSE_BY.map((option, index) => {
              const on = option.value === closeBy
              return (
                <button key={option.value} {...closeRadio(index)} type="button" role="radio" aria-checked={on} onClick={() => setCloseBy(option.value)}
                  className={cx('flex min-h-[44px] cursor-pointer flex-col items-start gap-1 rounded-lg border-0 bg-surface px-3.5 py-3 text-left ring-1 ring-inset',
                    on ? 'ring-2 ring-brand' : 'ring-line hover:ring-line-strong')}>
                  <span className="text-sm font-semibold text-ink">{option.title}</span>
                  <span className="text-[0.78125rem] text-ink-3">{option.hint}</span>
                </button>
              )
            })}
          </div>
          {closeBy === 'till' ? <div className="flex flex-col gap-3 border-t border-line pt-4">
            <p className="m-0 text-[0.8125rem] font-medium text-ink-2">Tills</p>
            {tills.some(till => till.active) ? (
              <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-lg p-0 ring-1 ring-line">
                {tills.filter(till => till.active).map(till => (
                  <li key={till.key} className="flex items-center justify-between gap-3 py-1 pr-1 pl-3.5">
                    <span className="min-w-0 break-words text-sm text-ink">{till.name}</span>
                    <Button id={`${ids}-off-${till.key}`} variant="ghost" size="sm" icon={X} aria-label={`Stop using ${till.name}`} className="size-11 px-0 sm:size-9"
                      onKeyDown={pressedOnce} onClick={() => takeOff(till, tills, setTills, `${ids}-till`)} />
                  </li>
                ))}
              </ul>
            ) : <p className="m-0 text-[0.8125rem] text-ink-3">No tills yet.</p>}
            <div className="flex gap-2">
              <Input id={`${ids}-till`} aria-label="Till name" placeholder="Pharmacy till, Lab till…" autoComplete="off" maxLength={LIMITS.hmoOrTill} value={newTill} className="flex-1"
                aria-invalid={Boolean(shown.tills)} aria-describedby={shown.tills ? `${ids}-till-error` : undefined}
                onChange={event => { setNewTill(event.target.value); setTold('') }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addTill() } }} />
              <Button icon={Plus} onClick={addTill} disabled={newTill.trim().length < 2}>Add till</Button>
            </div>
            {shown.tills ? <p id={`${ids}-till-error`} className="m-0 text-xs font-medium text-danger-ink">{shown.tills}</p> : null}
          </div> : null}
        </Step>

        <Step as="h2" n={7} title="Charge at check-in" hint="Optional: a service every visit's bill starts with, such as the consultation fee.">
          <Field label="Service" htmlFor={`${ids}-checkin`} optional error={shown.checkIn} errorId={`${ids}-checkin-error`}
            hint={services.status === 'off' ? undefined : 'From the price list’s services. Choose none to add nothing at check-in.'}>
            <Select id={`${ids}-checkin`} aria-invalid={Boolean(shown.checkIn)} aria-describedby={shown.checkIn ? `${ids}-checkin-error` : undefined} value={checkInItem} onChange={event => setCheckInItem(event.target.value)}>
              <option value="">None</option>
              {(services.data?.items ?? []).map(item => <option key={item.id} value={item.id}>{item.name} · {naira(item.prices.cashKobo)}</option>)}
              {checkInItem && !(services.data?.items ?? []).some(item => item.id === checkInItem) ? <option value={checkInItem}>The service chosen before</option> : null}
            </Select>
          </Field>
        </Step>

        {tried && blocked ? <Alert intent="error" title="Not saved yet">Check the steps marked above.</Alert> : null}
        {problem ? <NotSaved lost={lost} again="Press Save setup again: it won’t be done twice.">{refused && marked ? 'Check the steps marked above, then save again.' : problem}</NotSaved>
          : changedMeanwhile ? <Alert intent="warning" title="Not saved">{SETUP_CHANGED}</Alert> : null}
        <FormActions><Button type="submit" variant="primary" loading={busy}>Save setup</Button></FormActions>
      </form>
    </FormPage>
  )
}

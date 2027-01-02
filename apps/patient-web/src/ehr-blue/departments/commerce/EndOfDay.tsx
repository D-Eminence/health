import { formatDateTime, lagosDay } from '@hid/ui/display'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Banknote, BadgeCheck, CreditCard, Globe, Landmark, Store } from 'lucide-react'
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, PageHeader, SectionHeader, StatCard, StatGroup, Textarea, cx, type Icon } from '../../../kasuwa/ui'
import { ConfirmSheet, FormActions, LoadingRows } from '../../../kasuwa/parts'
import { useRadioKeys } from '../../../kasuwa/useRadioKeys'
import { useToast } from '../../../kasuwa/toast'
import { useDeptAccess } from '../parts/access'
import { commerce, isLostAnswer, METHOD_LABEL, type CommerceResult, type DayCloseBy, type ListPage, type PaymentSettings, type RecordedMethod, type Shift, type Till } from './api'
import { useAttemptKey } from './attemptKey'
import { namesField, NOT_ACCEPTED } from './limits'
import { amountWords, naira, parseNaira } from './money'
import { NotSaved } from './NotSaved'
import { BILLING_OFF, NOT_SWITCHED_ON, NotSwitchedOn } from './NotSwitchedOn'
import { reasonOf, useStillUnsure } from './stillUnsure'
import { useCommerceRead } from './useCommerceRead'
import { useTabReturn } from './useTabReturn'
import { useFocusById } from '../../../staff/focus'

const METHOD_ICON: Readonly<Record<RecordedMethod, Icon>> = {
  cash: Banknote, pos: CreditCard, transfer: Landmark, waiver: BadgeCheck, online: Globe,
}
/** The ways money is taken, in the order a day shows them. Waivers and HMO cover are never money taken. */
const MONEY: readonly RecordedMethod[] = ['cash', 'pos', 'transfer', 'online']
/** "18 Nov 2026, 14:05", Lagos time (Q181 A, Q182 A). */
const clock = (iso: string) => formatDateTime(iso)

/** "₦500.00 over", "₦200.00 short", "Matches". */
export function differenceText(kobo: number): string {
  if (kobo === 0) return 'Matches'
  return kobo > 0 ? `${naira(kobo)} over` : `${naira(-kobo)} short`
}

/** What the day says where a transfer is in its figures: the day has no figure of its own for the ones nobody has confirmed. */
const MAY_WAIT = 'Includes any transfers still waiting for check'
const hasTransfers = (shift: Shift) => shift.totals.some(total => total.method === 'transfer' && total.count > 0)

/** Money recorded in the day, less what was cancelled in it: waivers and HMO cover left out. */
function recordedIn(shift: Shift): number {
  return shift.totals.filter(total => total.method !== 'waiver').reduce((sum, total) => sum + total.amountKobo, 0)
}
/** Today, the Lagos day. */
const today = () => lagosDay()
/**
 * The most cash a day is opened or closed with (BILL-1 0165 and EHR_PLANNED_CONTRACT §6: 100,000,000,000 kobo,
 * ₦1,000,000,000), so a busy day's true count always closes it.
 */
const CASH_MAX_KOBO = 100_000_000_000
const CASH_TOO_MUCH = `Type an amount up to ${naira(CASH_MAX_KOBO)}.`

/** Whose day a panel shows: the facility's, the signed-in cashier's, or one till's. */
type DayOf = { kind: 'facility' } | { kind: 'cashier' } | { kind: 'till'; till: Till }
const dayName = (of: DayOf) => of.kind === 'till' ? `${of.till.name}’s day` : of.kind === 'cashier' ? 'your day' : 'the day'

/**
 * End of day (docs/POINT_OF_CARE_SPEC.md §7): open the day with the cash in the drawer; through the day, totals by way of
 * paying; at close, count the cash, see the difference, and close through a confirmation. Payment setup says whose day it
 * is: the whole facility's (one day for everyone), each cashier's (their own, with an overview of all cashiers for those
 * who manage the days), or each till's (pick the till; every till's state is shown to those who manage the days). Nothing
 * here counts money for anyone: the totals are what was recorded on Health ID, with the transfers nobody has confirmed
 * among them (the day has no figure for those apart), which the page says.
 *
 * Who sees what follows the backend: opening and closing a day is billing.shift.own; the overview of every day
 * (GET shifts) is billing.shift.manage. Those who manage the days without a day of their own (an administrator) see the
 * overview only.
 *
 * The counter goes on selling while the cash is counted, so the day is read again when the tab comes back, before the
 * count is confirmed and after any refusal. When what is expected in the drawer changed, the page says so with the new
 * amount and keeps what was typed.
 */
export function EndOfDay({ before }: {
  /** What a department must still do before its day is closed. */
  readonly before?: ReactNode
} = {}) {
  const { facilityId, permissions } = useDeptAccess()
  const settings = useCommerceRead<PaymentSettings>(facilityId ? `settings:${facilityId}` : null, signal => commerce.paymentSettings(facilityId!, signal))
  // A setup saved before this was asked has no `dayCloseBy`: one day for the whole facility, as before.
  const closeBy: DayCloseBy = settings.status === 'ready' ? settings.data.dayCloseBy ?? 'facility' : 'facility'
  const canManage = permissions.includes('billing.shift.manage')
  const ownDay = permissions.includes('billing.shift.own')
  const description = !ownDay ? 'Every day opened today, and what was recorded in it. The staff who work a day count its cash and close it.'
    : closeBy === 'cashier' ? 'Your day: what you recorded, by way of paying, and your cash count before you close.'
      : closeBy === 'till' ? 'Each till has its own day. Pick a till to open it, or to count its cash and close it.'
        : 'What was recorded today, by way of paying, and the cash count before you close.'

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="End of day" description={settings.status === 'loading' ? undefined : description} />
      {before}
      {settings.status === 'off' ? <NotSwitchedOn message={BILLING_OFF} />
        : settings.status === 'loading' && settings.data === null ? <LoadingRows rows={3} label="Loading today" />
        : settings.status === 'error' && settings.data === null
          ? <Alert intent="error" title="Couldn’t load today" action={<Button size="sm" onClick={settings.reload}>Try again</Button>}>{settings.error}</Alert>
          : closeBy === 'till' && settings.data ? <TillDays tills={(settings.data.tills ?? []).filter(till => till.active !== false)} canManage={canManage} ownDay={ownDay} />
            : !ownDay ? <DaysToday title={closeBy === 'cashier' ? 'All cashiers today' : 'Today'} byCashier={closeBy === 'cashier'} />
              : closeBy === 'cashier' ? <CashierDays canManage={canManage} />
                : <DayPanel of={{ kind: 'facility' }} />}
    </div>
  )
}

/** How a day that is gone was closed: as sent from here (the closed day), by someone else, or not known yet. */
type HowClosed = Shift | 'other' | 'unknown'
/** One reading of the day as it now stands, how the day shown was closed when it is gone, and whether a later reading has started since. */
interface DayRead { readonly result: CommerceResult<Shift | null>; readonly how: HowClosed | null; readonly latest: () => boolean }
interface DayAgain {
  readonly read: () => Promise<DayRead>
  readonly show: (now: Shift | null, how: HowClosed | null) => boolean
  /** The closes sent from here whose answer was lost, by their key: any of them may have closed the day. */
  readonly unanswered: { readonly current: Map<string, { readonly shiftId: string; readonly send: () => Promise<CommerceResult<Shift>> }> }
  /** Set while a day is being opened or closed, so coming back to the tab changes nothing under it. */
  readonly working: { current: boolean }
}
function GoneNote() {
  return <Alert intent="info" title="This day was closed">Someone else closed it, or it was closed in another window. What was typed here was not saved.</Alert>
}
/** The day is gone, and the answers to the close sent from here were all lost: whose count closed it isn’t known. */
function UnsureNote({ onCheck }: { readonly onCheck: () => Promise<void> }) {
  const [checking, setChecking] = useState(false)
  return <Alert intent="warning" title="This day is closed" action={<Button size="sm" loading={checking}
    onClick={() => { setChecking(true); void onCheck().finally(() => setChecking(false)) }}>Check again</Button>}>We don’t know yet if it was with your count.</Alert>
}

/** One day: open it, or see its totals, count the cash and close it. */
function DayPanel({ of, onChanged }: { readonly of: DayOf; readonly onChanged?: () => void }) {
  const { facilityId } = useDeptAccess()
  const tillId = of.kind === 'till' ? of.till.id : undefined
  const shift = useCommerceRead<Shift | null>(facilityId ? `shift:${facilityId}:${tillId ?? of.kind}` : null,
    signal => commerce.currentShift(facilityId!, tillId ? { tillId } : {}, signal))
  /** The day last closed here, and how: said until the next one is opened, or for as long as it isn’t known. */
  const [last, setLast] = useState<{ readonly id: string; readonly how: HowClosed } | null>(null)
  /** What was expected in the drawer before the day was read again, when that changed. */
  const [movedFrom, setMovedFrom] = useState<number | null>(null)
  const shown = shift.data
  const working = useRef(false)
  const round = useRef(0)
  const unanswered: DayAgain['unanswered'] = useRef(new Map())
  /**
   * How a day that is gone was closed: the closes whose answer was lost are sent again as they were, each with its own key.
   * The server answers the one that closed the day with that day, and refuses the others: it is closed already.
   */
  const howClosed = async (id: string): Promise<HowClosed> => {
    let how: HowClosed = 'other'
    for (const sent of unanswered.current.values()) {
      if (sent.shiftId !== id) continue
      const result = await sent.send().catch(() => null)
      if (result?.ok) return result.data
      if (!result || result.notAvailable || result.code !== 'TILL_DAY_NOT_OPEN') how = 'unknown'
    }
    return how
  }
  const readDay = async (): Promise<DayRead> => {
    const mine = round.current += 1
    const result = await commerce.currentShift(facilityId!, tillId ? { tillId } : {}).catch((): CommerceResult<Shift | null> =>
      ({ ok: false, error: 'Couldn’t reach Health ID. Check the connection and try again.' }))
    const how = result.ok && shown && result.data?.id !== shown.id ? await howClosed(shown.id) : null
    return { result, how, latest: () => round.current === mine }
  }
  /** The day was opened or closed here: a reading asked for before that says nothing any more. */
  const settled = () => { round.current += 1 }
  /** Puts the day as read again in place, and says what changed. True when it is still the same day on the same amount. */
  const show = (now: Shift | null, how: HowClosed | null): boolean => {
    const same = shown !== null && now !== null && now.id === shown.id
    if (shown && !same) { setLast({ id: shown.id, how: how ?? 'other' }); setMovedFrom(null); onChanged?.() }
    if (same && now.expectedCashKobo !== shown.expectedCashKobo) setMovedFrom(shown.expectedCashKobo)
    shift.replace(now)
    return same && now.expectedCashKobo === shown.expectedCashKobo
  }
  /** Asks again how the last day was closed. Its answer changes the note about that day only. */
  const checkLast = async () => {
    if (last?.how !== 'unknown') return
    const how = await howClosed(last.id)
    setLast(current => current?.id === last.id && current.how === 'unknown' ? { id: last.id, how } : current)
  }
  const again: DayAgain = { read: readDay, show, unanswered, working }
  useTabReturn(() => {
    if (!facilityId || shift.status !== 'ready' || working.current) return
    void checkLast()
    void readDay().then(({ result, how, latest }) => { if (result.ok && latest() && !working.current) show(result.data, how) })
  })
  const lastNote = last === null ? null : last.how === 'other' ? <GoneNote /> : last.how === 'unknown' ? <UnsureNote onCheck={checkLast} /> : <ClosedSummary shift={last.how} />
  // A day that answers 404: billing is not switched on here.
  return shift.status === 'off' ? <NotSwitchedOn message={BILLING_OFF} />
    : shift.status === 'loading' && shift.data === null ? <LoadingRows rows={3} label="Loading today" />
      : shift.status === 'error' ? <Alert intent="error" title="Couldn’t load today" action={<Button size="sm" onClick={shift.reload}>Try again</Button>}>{shift.error}</Alert>
        : shift.data ? <>
          {lastNote}
          <OpenDay key={shift.data.id} of={of} shift={shift.data} again={again} movedFrom={movedFrom} onSeen={() => setMovedFrom(null)}
            onClosed={done => { settled(); setLast({ id: done.id, how: done }); setMovedFrom(null); shift.replace(null); onChanged?.() }} />
        </>
          : <>
            {lastNote}
            <OpenTheDay of={of} again={again} onOpened={opened => { settled(); setLast(current => current?.how === 'unknown' ? current : null); shift.replace(opened); onChanged?.() }} />
          </>
}

/** Each cashier: your own day, and for those who manage the days, every cashier's today. */
function CashierDays({ canManage }: { readonly canManage: boolean }) {
  const [round, setRound] = useState(0)
  return <>
    <section aria-labelledby="eod-yours" className="flex flex-col gap-4">
      <SectionHeader id="eod-yours" title="Your day" description="Opened and closed by you" />
      <DayPanel of={{ kind: 'cashier' }} onChanged={() => setRound(value => value + 1)} />
    </section>
    {canManage ? <DaysToday title="All cashiers today" byCashier round={round} /> : null}
  </>
}

/** Every day opened today at the facility (GET shifts?date=, billing.shift.manage): each cashier's, or the facility's. */
function DaysToday({ title, byCashier, round = 0 }: { readonly title: string; readonly byCashier: boolean; readonly round?: number }) {
  const { facilityId } = useDeptAccess()
  const all = useCommerceRead<ListPage<Shift>>(facilityId ? `shifts:${facilityId}:${today()}:${round}` : null,
    signal => commerce.shifts(facilityId!, { date: today() }, signal))
  useTabReturn(all.reload)
  const what = byCashier ? 'the cashiers' : 'today’s days'
  return <section aria-labelledby="eod-days" className="flex flex-col gap-3">
    <SectionHeader id="eod-days" title={title} count={all.data?.items.length ?? null} />
    {all.status === 'off' ? <NotSwitchedOn message={BILLING_OFF} />
      : all.status === 'error' && all.data === null ? <Alert intent="error" title={`Couldn’t load ${what}`} action={<Button size="sm" onClick={all.reload}>Try again</Button>}>{all.error}</Alert>
        : all.data === null ? <LoadingRows rows={2} label={`Loading ${what}`} />
          : all.data.items.length === 0 ? <p className="m-0 text-sm text-ink-3">No one has opened a day yet today.</p>
            : <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3 p-0">
              {all.data.items.map(day => <DayCard key={day.id} title={byCashier ? day.cashierName ?? day.openedBy : `Opened by ${day.openedBy}`} shift={day} />)}
            </ul>}
  </section>
}

/**
 * Each till: every till, the one picked to open or close. Every till's state (GET shifts?status=open) is read only for
 * those who manage the days, the only ones the backend shows it to; a cashier sees the picked till's own day. Those who
 * manage the days without a day of their own see the tills' state only.
 */
function TillDays({ tills, canManage, ownDay }: { readonly tills: readonly Till[]; readonly canManage: boolean; readonly ownDay: boolean }) {
  const { facilityId, permissions } = useDeptAccess()
  const [round, setRound] = useState(0)
  const [picked, setPicked] = useState<string | null>(tills.length === 1 ? tills[0]!.id : null)
  const radio = useRadioKeys(tills.map(entry => entry.id), picked, setPicked)
  const open = useCommerceRead<ListPage<Shift>>(canManage && facilityId ? `shifts-open:${facilityId}:${round}` : null,
    signal => commerce.shifts(facilityId!, { status: 'open' }, signal))
  useTabReturn(open.reload)
  const openBy = new Map((open.data?.items ?? []).filter(day => day.tillId).map(day => [day.tillId!, day]))
  const till = ownDay ? tills.find(entry => entry.id === picked) ?? null : null
  if (tills.length === 0) return <EmptyState icon={Store} title="No tills yet" description="Add the tills in Payment setup, then open a day on one."
    action={permissions.includes('billing.settings.manage') ? <Button to="/provider/payment-setup">Payment setup</Button> : undefined} />
  const state = (entry: Till) => {
    const day = openBy.get(entry.id)
    return {
      line: !canManage ? null : day ? <>Opened {clock(day.openedAt)} by {day.openedBy} · <span className="tabular">{naira(recordedIn(day))}</span> recorded{hasTransfers(day) ? `. ${MAY_WAIT}` : ''}</>
        : open.data ? 'Not open' : open.status === 'off' || open.status === 'error' ? null : 'Checking…',
      badge: canManage && open.data ? <Badge size="sm" tone={day ? 'success' : 'neutral'}>{day ? 'Open' : 'Closed'}</Badge> : null,
    }
  }
  return <>
    <section aria-labelledby="eod-tills" className="flex flex-col gap-3">
      <SectionHeader id="eod-tills" title={ownDay ? 'Which till?' : 'Tills'} count={tills.length} />
      {canManage && open.status === 'error' && open.data === null ? <Alert intent="error" size="sm" title="Couldn’t check which tills are open"
        action={<Button size="sm" onClick={open.reload}>Try again</Button>}>{open.error}</Alert> : null}
      {ownDay ? <div role="radiogroup" aria-labelledby="eod-tills" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-2">
        {tills.map((entry, index) => {
          const on = entry.id === picked
          const { line, badge } = state(entry)
          return <button key={entry.id} {...radio(index)} type="button" role="radio" aria-checked={on} onClick={() => setPicked(entry.id)}
            className={cx('flex min-h-[44px] cursor-pointer items-start justify-between gap-3 rounded-xl border-0 bg-surface px-4 py-3 text-left ring-1 ring-inset',
              on ? 'ring-2 ring-brand' : 'ring-line hover:ring-line-strong')}>
            <span className="min-w-0">
              <span className="block text-[0.9375rem] font-semibold text-ink break-words">{entry.name}</span>
              {line ? <span className="block text-[0.8125rem] text-ink-3">{line}</span> : null}
            </span>
            {badge}
          </button>
        })}
      </div> : <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-2 p-0">
        {tills.map(entry => {
          const { line, badge } = state(entry)
          return <li key={entry.id} className="flex min-h-[44px] items-start justify-between gap-3 rounded-xl bg-surface px-4 py-3 ring-1 ring-inset ring-line">
            <span className="min-w-0">
              <span className="block text-[0.9375rem] font-semibold text-ink break-words">{entry.name}</span>
              {line ? <span className="block text-[0.8125rem] text-ink-3">{line}</span> : null}
            </span>
            {badge}
          </li>
        })}
      </ul>}
    </section>
    {till ? <section aria-labelledby="eod-till-day" className="flex flex-col gap-4">
      <SectionHeader id="eod-till-day" title={till.name} />
      <DayPanel key={till.id} of={{ kind: 'till', till }} onChanged={() => setRound(value => value + 1)} />
    </section> : null}
  </>
}

/** One cashier's or till's day, as a card in the overview. */
function DayCard({ title, shift }: { readonly title: string; readonly shift: Shift }) {
  const closed = Boolean(shift.closedAt)
  return <li className="flex flex-col gap-2 rounded-xl bg-surface px-4 py-3 ring-1 ring-line">
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0 text-[0.9375rem] font-semibold text-ink [overflow-wrap:anywhere]">{title}</span>
      <Badge size="sm" tone={closed ? 'neutral' : 'success'}>{closed ? 'Closed' : 'Open'}</Badge>
    </div>
    <dl className="m-0 grid grid-cols-[1fr_auto] gap-y-1 text-sm">
      <dt className="text-ink-2">Recorded</dt><dd className="m-0 text-right text-ink tabular">{naira(recordedIn(shift))}</dd>
      {hasTransfers(shift) ? <dd className="col-span-2 m-0 text-caption text-ink-3">{MAY_WAIT}</dd> : null}
      <dt className="text-ink-2">Difference</dt><dd className="m-0 text-right font-medium text-ink tabular">
        {closed ? differenceText(shift.differenceKobo ?? 0) : 'Not counted yet'}</dd>
    </dl>
    <p className="m-0 text-caption text-ink-3">{closed && shift.closedAt ? `Closed ${clock(shift.closedAt)}` : `Opened ${clock(shift.openedAt)}`}</p>
  </li>
}

function OpenTheDay({ of, again, onOpened }: { readonly of: DayOf; readonly again: DayAgain; readonly onOpened: (shift: Shift) => void }) {
  const { facilityId } = useDeptAccess()
  const ids = useId()
  const [text, setText] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** The answer was lost, and the day couldn’t be read since. */
  const [lost, setLost] = useState(false)
  const [refused, setRefused] = useState(false)
  const keyFor = useAttemptKey()
  const stillUnsure = useStillUnsure()
  const toast = useToast()
  const focus = useFocusById()
  const opening = text.trim() === '' ? 0 : parseNaira(text)
  const error = opening === null ? amountWords(text, 'Type an amount like 20,000 or 0.') : opening > CASH_MAX_KOBO ? CASH_TOO_MUCH : null
  const errorShown = (tried ? error : null) ?? (refused ? NOT_ACCEPTED : null)
  const title = of.kind === 'till' ? `Open ${of.till.name}` : of.kind === 'cashier' ? 'Open your day' : 'Open the day'

  async function open() {
    setTried(true)
    if (!facilityId || busy) return
    if (opening === null || error) { focus(`${ids}-open`); return }
    setBusy(true); setProblem(null); setRefused(false); setLost(false)
    again.working.current = true
    const key = keyFor(String(opening))
    const result = await commerce.openShift(facilityId, opening, of.kind === 'till' ? { tillId: of.till.id } : {}, key)
    const unsure = stillUnsure(key, result)
    // Already open, or not known: the day as it now stands says which, and an open one is gone to.
    const now = !result.ok && (unsure || (!result.notAvailable && result.code === 'SHIFT_ALREADY_OPEN')) ? (await again.read()).result : null
    again.working.current = false
    setBusy(false)
    if (now?.ok && now.data) {
      toast.success({ title: 'This day is open', message: `Opened ${clock(now.data.openedAt)} by ${now.data.openedBy}` })
      onOpened(now.data)
      return
    }
    if (result.ok) { toast.success({ title: of.kind === 'till' ? `${of.till.name} opened` : 'Day opened', message: `Opening cash ${naira(opening)}` }); onOpened(result.data); return }
    if (namesField(result, 'openingCashKobo')) setRefused(true)
    setProblem(reasonOf(result)); setLost(unsure && !now?.ok)
  }

  return (
    <Card className="max-w-xl">
      <CardHeader title={title} description={`Count the cash in ${of.kind === 'till' ? 'this till' : 'the drawer'} before the first payment.`} />
      <form className="flex flex-col gap-4 p-5" onSubmit={event => { event.preventDefault(); void open() }}>
        <Field label={of.kind === 'till' ? 'Cash in this till now' : 'Cash in the drawer now'} htmlFor={`${ids}-open`} error={errorShown} errorId={`${ids}-open-error`} hint="Float or change kept from yesterday. ₦0.00 if empty.">
          <Input id={`${ids}-open`} prefix="₦" inputMode="decimal" autoComplete="off" value={text} placeholder="0.00"
            onChange={event => { setText(event.target.value); setRefused(false) }} aria-invalid={Boolean(errorShown)} aria-describedby={errorShown ? `${ids}-open-error` : undefined} />
        </Field>
        {problem ? <NotSaved lost={lost} title="Not opened" unknown="We don’t know yet if the day was opened" again="Press the button again: it won’t be opened twice.">{problem}</NotSaved> : null}
        <FormActions sticky={false}><Button type="submit" variant="primary" loading={busy}>{of.kind === 'till' ? `Open ${of.till.name}` : 'Open day'}</Button></FormActions>
      </form>
    </Card>
  )
}

function OpenDay({ of, shift, again, movedFrom, onSeen, onClosed }: {
  readonly of: DayOf; readonly shift: Shift; readonly again: DayAgain
  /** What was expected before the day was read again, when that changed, until the count is typed or sent again. */
  readonly movedFrom: number | null; readonly onSeen: () => void
  readonly onClosed: (shift: Shift) => void
}) {
  const { facilityId } = useDeptAccess()
  const ids = useId()
  const [countedText, setCountedText] = useState('')
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** The answer was lost, and the day couldn’t be read since. */
  const [lost, setLost] = useState(false)
  /** The box the server refused, until it is typed in again. */
  const [refused, setRefused] = useState<'counted' | 'note' | null>(null)
  const keyFor = useAttemptKey()
  const focus = useFocusById()
  // A day that changed under the confirmation is counted against the new amount first.
  useEffect(() => { if (movedFrom !== null) setAsking(false) }, [movedFrom])
  const counted = countedText.trim() === '' ? null : parseNaira(countedText)
  const difference = counted === null ? null : counted - shift.expectedCashKobo
  const error = countedText.trim() === '' ? 'Count the cash in the drawer and type the amount.' : counted === null ? amountWords(countedText, 'Type an amount like 45,500.')
    : counted > CASH_MAX_KOBO ? CASH_TOO_MUCH : null
  // A count that differs from what was expected is closed with a note saying why (BILL-1 §6).
  const noteError = difference !== null && difference !== 0 && note.trim() === '' ? 'Say why the cash is over or short.'
    : note.trim().length > 500 ? 'Keep the note to 500 characters.' : null
  const countedShown = (tried ? error : null) ?? (refused === 'counted' ? NOT_ACCEPTED : null)
  const noteShown = (tried ? noteError : null) ?? (refused === 'note' ? 'Say why the cash is over or short.' : null)
  const totals = MONEY.map(method => shift.totals.find(total => total.method === method) ?? { method, count: 0, amountKobo: 0 })
    .filter(total => total.method !== 'online' || total.count > 0)
  const waivers = shift.waivers ?? shift.totals.find(total => total.method === 'waiver') ?? { count: 0, amountKobo: 0 }
  const covered = shift.hmoCovered ?? { count: 0, amountKobo: 0 }
  const recorded = recordedIn(shift)
  // A day left open overnight holds more than today's: its figures are the day's, since it opened.
  const span = shift.overdue ? 'in this day' : 'today'

  /** A close sent from here got no answer, so while the day can’t be read nobody knows if it is closed. */
  const waiting = () => [...again.unanswered.current.values()].some(sent => sent.shiftId === shift.id)

  /** Reads the day before the count is confirmed: a sale made since it was shown changes what is expected. */
  async function ask() {
    setTried(true); setProblem(null)
    if (checking) return
    if (error || noteError) { focus(`${ids}-${error ? 'counted' : 'note'}`); return }
    onSeen()
    setChecking(true); again.working.current = true
    const { result, how } = await again.read()
    setChecking(false); again.working.current = false
    if (!result.ok) { setLost(waiting()); setProblem(result.notAvailable ? NOT_SWITCHED_ON : waiting() ? result.error : `The day couldn’t be checked just now, so it is not closed. ${result.error}`); return }
    setLost(false)
    if (again.show(result.data, how)) setAsking(true)
    else focus(`${ids}-counted`)
  }

  async function close() {
    if (!facilityId || busy || counted === null || error) return
    setBusy(true); setProblem(null); setRefused(null)
    again.working.current = true
    const why = note.trim() || null
    const version = shift.version ?? 0
    const key = keyFor(JSON.stringify([shift.id, counted, why, version]))
    const send = () => commerce.closeShift(facilityId, shift.id, counted, why, version, key)
    const result = await send()
    if (isLostAnswer(result)) again.unanswered.current.set(key, { shiftId: shift.id, send })
    // Not closed, or no answer: the day as it now stands and, when it is gone, how it was closed.
    const read = result.ok || result.notAvailable ? null : await again.read()
    const now = read?.result
    again.working.current = false
    setBusy(false); setAsking(false); setLost(waiting() && !now?.ok)
    if (result.ok) { onClosed(result.data); return }
    if (result.notAvailable) { setProblem(NOT_SWITCHED_ON); return }
    const box = namesField(result, 'countedCashKobo') ? 'counted' : namesField(result, 'note') ? 'note' : null
    setRefused(box)
    const same = read && now?.ok ? again.show(now.data, read.how) : null
    if (box) focus(`${ids}-${box}`)
    // A day that changed says so with its new amount; a day that is gone, that it was closed.
    if (same === false) return
    setProblem(same && isLostAnswer(result) ? `The day is still open. ${result.error}`
      : same && (result.code === 'VERSION_CONFLICT' || result.code === 'PRECONDITION_FAILED') ? 'Someone else changed this day. It has been read again: check it, then close it.'
        : result.error)
  }

  return <>
    <p className="m-0 text-sm text-ink-2">{of.kind === 'till' ? `${of.till.name} opened` : 'Opened'} {clock(shift.openedAt)} by {of.kind === 'cashier' ? 'you' : shift.openedBy} with <span className="tabular">{naira(shift.openingCashKobo)}</span> in the drawer.</p>
    {shift.overdue ? <Alert intent="warning" size="sm" title="Left open overnight">This day was opened before today. Count the cash and close it, then open today’s.</Alert> : null}
    <StatGroup cols={totals.length >= 4 ? 4 : 3} label={`Recorded ${span} by way of paying`}>
      {totals.map(total => (
        <StatCard key={total.method} icon={METHOD_ICON[total.method]} label={METHOD_LABEL[total.method]} value={naira(total.amountKobo)}
          hint={`${total.count} ${total.count === 1 ? 'payment' : 'payments'}${total.method === 'transfer' && total.count > 0 ? '. Includes any still waiting for check' : ''}`} />
      ))}
    </StatGroup>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
      <SummaryLine label={`Recorded ${span}`} value={naira(recorded)} hint={hasTransfers(shift) ? MAY_WAIT : undefined} />
      <SummaryLine label="Still unpaid" value={naira(shift.unpaidBills.amountKobo)} hint={`${shift.unpaidBills.count} ${shift.unpaidBills.count === 1 ? 'bill' : 'bills'}${shift.unpaidBills.count > 0 ? '. A refunded sale counts here until its bill is cancelled.' : ''}`} />
      <SummaryLine label="Bill follows" value={naira(shift.deferredBills.amountKobo)} hint={`${shift.deferredBills.count} ${shift.deferredBills.count === 1 ? 'bill' : 'bills'} (emergency, unknown patient)`} />
    </div>
    <section aria-labelledby={`eod-apart-${shift.id}`} className="flex flex-col gap-2">
      <h3 id={`eod-apart-${shift.id}`} className="m-0 text-[0.8125rem] font-medium text-ink-2">Not payments, so not in the cash</h3>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
        <SummaryLine label="Waived" value={naira(waivers.amountKobo)} hint={`${waivers.count} ${waivers.count === 1 ? 'waiver' : 'waivers'}`} />
        <SummaryLine label="HMO to pay" value={naira(covered.amountKobo)} hint={`${covered.count} recorded ${span}, owed by the HMO`} />
      </div>
    </section>

    <Card className="max-w-xl">
      <CardHeader title="Count the cash" description={<>Expected in the drawer: <span className="font-semibold text-ink tabular">{naira(shift.expectedCashKobo)}</span> (opening cash plus cash taken).</>} />
      <form className="flex flex-col gap-4 p-5" onSubmit={event => { event.preventDefault(); void ask() }}>
        {movedFrom !== null ? <Alert intent="warning" size="sm" title="The day changed while you were counting">
          Expected in the drawer is now <span className="font-semibold text-ink tabular">{naira(shift.expectedCashKobo)}</span>. It was <span className="tabular">{naira(movedFrom)}</span>. Check the cash again before you close.
        </Alert> : null}
        <Field label="Cash counted" htmlFor={`${ids}-counted`} error={countedShown} errorId={`${ids}-counted-error`}>
          <Input id={`${ids}-counted`} prefix="₦" inputMode="decimal" autoComplete="off" value={countedText} onChange={event => { setCountedText(event.target.value); setRefused(null); onSeen() }}
            aria-invalid={Boolean(countedShown)} aria-describedby={countedShown ? `${ids}-counted-error` : undefined} />
        </Field>
        {difference !== null ? (
          <p aria-live="polite" className="m-0 flex items-baseline justify-between gap-3 rounded-lg bg-subtle px-4 py-3 ring-1 ring-inset ring-line">
            <span className="text-sm text-ink-2">Difference</span>
            <span className="text-title-3 text-ink tabular">{differenceText(difference)}</span>
          </p>
        ) : null}
        <Field label="Note" optional={!difference} htmlFor={`${ids}-note`} error={noteShown} errorId={`${ids}-note-error`}
          hint={difference ? 'Needed when the cash is over or short: say why.' : undefined}>
          <Textarea id={`${ids}-note`} rows={2} maxLength={500} value={note} onChange={event => { setNote(event.target.value); setRefused(null) }}
            aria-invalid={Boolean(noteShown)} aria-describedby={noteShown ? `${ids}-note-error` : undefined} />
        </Field>
        {problem ? <NotSaved lost={lost} title="Not closed" unknown="We don’t know yet if the day was closed" again="Press Close day again: it checks the day first.">{problem}</NotSaved> : null}
        <FormActions sticky={false}><Button type="submit" variant="primary" loading={checking}>Close day</Button></FormActions>
      </form>
    </Card>

    <ConfirmSheet open={asking} onClose={() => setAsking(false)} busy={busy} title={`Close ${dayName(of)}?`} confirmLabel={of.kind === 'till' ? `Close ${of.till.name}` : 'Close day'}
      subject={counted !== null && difference !== null ? <dl className="m-0 grid grid-cols-[1fr_auto] gap-y-1 text-sm">
        <dt className="text-ink-2">Expected</dt><dd className="m-0 text-right text-ink tabular">{naira(shift.expectedCashKobo)}</dd>
        <dt className="text-ink-2">Counted</dt><dd className="m-0 text-right text-ink tabular">{naira(counted)}</dd>
        <dt className="font-semibold text-ink">Difference</dt><dd className="m-0 text-right font-semibold text-ink tabular">{differenceText(difference)}</dd>
      </dl> : null}
      effect={`${shift.overdue ? 'This day’s' : 'Today’s'} totals and your count are saved with your name. Payments after this go into ${of.kind === 'till' ? 'this till’s' : of.kind === 'cashier' ? 'your' : 'the'} next day.`}
      undo="A closed day can’t be opened again."
      onConfirm={() => { void close() }} />
  </>
}

function SummaryLine({ label, value, hint }: { readonly label: string; readonly value: string; readonly hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 rounded-xl bg-surface px-4 py-3 ring-1 ring-line">
      <span className="text-sm text-ink-2">{label}{hint ? <span className="block text-caption text-ink-3">{hint}</span> : null}</span>
      <span className="text-title-3 text-ink tabular">{value}</span>
    </div>
  )
}

function ClosedSummary({ shift }: { readonly shift: Shift }) {
  return (
    <Alert intent="success" title="Day closed">
      {shift.closedAt ? <>Closed {clock(shift.closedAt)}. </> : null}
      Expected <span className="tabular">{naira(shift.expectedCashKobo)}</span>, counted <span className="tabular">{naira(shift.countedCashKobo ?? 0)}</span>: {differenceText(shift.differenceKobo ?? 0)}.
    </Alert>
  )
}

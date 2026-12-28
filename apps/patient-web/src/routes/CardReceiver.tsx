import { formatDate, formatDateTime, formatTimeOrDateTime } from '@hid/ui/display'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Clock, Eye, FileText, Lock, Mail, NotebookPen, Stethoscope, Timer, UserRound } from 'lucide-react'
import { isHidApiError } from '@hid/http'
import { Alert, Button, Card, CardHeader, cx, type Icon } from '../kasuwa/ui'
import { CodeBoxes, codeComplete } from '../CodeBoxes'
import { Turnstile } from '../Turnstile'
import { useDocumentTitle } from '../authSteps'
import { cardSharesEnabled } from '../cardSharesFlag'
import { browserCardReceiverApi, type CardReceiverApi } from '../cardReceiverApi'
import {
  cardShareScopeLabel, isCardToken, isStopToken, receiverProblem, saysCodeStopped, saysViewEnded, saysViewGone, useCardSharesServed,
  type CardRecordList, type CardRecords, type CardShareScope, type CardView, type ViewEnding,
} from '../cardShares'
import { ImportedHistory } from '../ImportedHistory'
import { IMPORTED_HEALTH_FIELDS } from '../importedRecords'
import { HEALTH_FIELDS } from '../profileParity'
import { PATIENT_ENTRY_KIND_LABELS } from '../patientEntries'
import { visitClassLabel, visitStatusLabel } from '../plainLabels'
import { Face, SharedCardPage, SharedCardPreview, useCardOf } from './SharedCard'
import { useCardShareList } from './SharedCardLinks'
import { neverSaved } from './HealthInformation'
import { LoadProblem } from './profileParts'
import { foundTarget, useRetryOnce } from './actionFocus'
import { ItemName } from '../ItemName'
import { useSession } from '../session'
import type { PatientRecords } from '../api'
import { usePatientResource } from './usePatientResource'
import { useProfileSources } from './profileSources'
import { Link, useLocation } from 'react-router-dom'
import logoSrc from '../../../public-web/public/brand/logo.png'

/**
 * The page a card link opens (step 8, hid-system 0182; BACKEND-NEEDS.md §2): /card#<token>. Off (the build's switch, or
 * the backend answering availability 404) it is today's dormant page, and nothing more is sent.
 *
 * On, the owner's answers of 4 Nov 2026 and the critique's fixes:
 * - the token is read from after # and taken out of the address bar (and history) at once, before the security check
 *   loads; it is held in memory only and sent only in POST bodies (fix 3, fix 5);
 * - nothing about it is sent until the person presses "Email me a code" (fix 7: a mail scanner that loads the page gets
 *   nothing);
 * - the Turnstile check is on the start step only, and gone once used (fix 5);
 * - a reload needs the link and a new code: there is no resume of an earlier view (owner answer 12);
 * - every read after the code names its view (X-Card-View), so two cards in one browser never mix (fix 1);
 * - while shown, the view is checked every 30 seconds, and the screen clears as soon as it is over (fix 4), or when its
 *   30 minutes are up, with no answer needed;
 * - after 5 minutes without a touch, key or scroll, the card is covered (and taken off the page) until asked for (fix 3);
 * - leaving the page clears it, so the back-forward cache cannot show it again (fix 3);
 * - nothing is kept in browser storage, and no answer signs anyone in or out (its own client: cardReceiverApi.ts).
 */
const IDLE_MS = 5 * 60_000
const CHECK_MS = 30_000
/** How long the backend keeps a view open: what the page goes by where this device's clock can't be right. */
const VIEW_MS = 30 * 60_000
const loadAgain = () => window.location.reload()

type Phase =
  | { at: 'checking' } | { at: 'dormant' } | { at: 'unreachable' } | { at: 'no-link' } | { at: 'bad-link' }
  | { at: 'start' } | { at: 'code'; sentTo: string; resendAfterSeconds: number }
  | { at: 'card'; view: CardView } | { at: 'over'; why: ViewEnding | 'closed' }

/**
 * The link's token, read once from after # and taken out of the address bar (and so out of history and any Referer).
 * Following a link again in the same tab only changes what is after #, which loads nothing by itself: the page is then
 * loaded again to read it.
 */
function useLinkToken(reload: () => void = loadAgain): string | null | undefined {
  const [token, setToken] = useState<string | null | undefined>(undefined)
  useLayoutEffect(() => {
    const hash = window.location.hash.replace(/^#/, '')
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    // Under StrictMode the effect runs twice; the second finds the address already clean and keeps what the first read.
    setToken(previous => previous !== undefined ? previous : hash || null)
  }, [])
  useEffect(() => {
    const changed = () => { if (window.location.hash.length > 1) reload() }
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [reload])
  return token
}

/** Moves focus to the step's heading each time the step changes. */
function useHeadingFocus(key: string) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [key])
  return heading
}

function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <div className="min-h-svh bg-canvas">
    <header className="border-b border-line bg-surface">
      <div className={cx('mx-auto flex h-14 items-center px-4', wide ? 'max-w-5xl' : 'max-w-xl')}><img src={logoSrc} alt="Health ID" className="h-6 w-auto" /></div>
    </header>
    <main className={cx('mx-auto px-4 py-6', wide ? 'max-w-5xl' : 'max-w-xl')}>{children}</main>
  </div>
}

function Panel({ heading, headingRef, children }: { heading: string; headingRef: React.Ref<HTMLHeadingElement>; children?: ReactNode }) {
  return <Card as="div" className="flex flex-col gap-4 p-5">
    <h1 ref={headingRef} tabIndex={-1} className="m-0 text-title-2 text-ink outline-none">{heading}</h1>
    {children}
  </Card>
}

const PRIVACY = <a href="/card/privacy" className="text-[13px] font-semibold text-brand-ink">How we use your email address</a>

/** `api` and `reload` are given by tests. */
interface LinkPageProps { api?: CardReceiverApi; reload?: () => void }

export function CardReceiverPage(props: LinkPageProps) {
  if (!cardSharesEnabled()) return <SharedCardPage />
  return <Receiver {...props} />
}

function Receiver({ api: given, reload }: LinkPageProps) {
  useDocumentTitle('Shared Health ID card · Health ID')
  const api = useMemo(() => given ?? browserCardReceiverApi(), [given])
  const token = useLinkToken(reload)
  const [phase, setPhase] = useState<Phase>({ at: 'checking' })
  const [attempt, setAttempt] = useState(0)
  const heading = useHeadingFocus(phase.at)

  useEffect(() => {
    if (token === undefined) return
    const controller = new AbortController()
    setPhase({ at: 'checking' })
    api.availability(controller.signal).then(() => {
      setPhase(token === null ? { at: 'no-link' } : isCardToken(token) ? { at: 'start' } : { at: 'bad-link' })
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      setPhase(isHidApiError(error) && error.status === 404 ? { at: 'dormant' } : { at: 'unreachable' })
    })
    return () => controller.abort()
  }, [api, token, attempt])

  const end = useCallback((why: ViewEnding | 'closed') => setPhase({ at: 'over', why }), [])

  switch (phase.at) {
    case 'checking': return <Shell><p role="status" className="m-0 text-sm text-ink-3">Opening…</p></Shell>
    case 'dormant': return <SharedCardPage />
    case 'unreachable': return <Shell><Panel heading="We couldn’t reach Health ID" headingRef={heading}>
      <p className="m-0 text-sm text-ink-2">Check your connection and try again.</p>
      <Button variant="primary" onClick={() => setAttempt(value => value + 1)}>Try again</Button></Panel></Shell>
    case 'no-link': return <Shell><Panel heading="Open the link in your email again" headingRef={heading}>
      <p className="m-0 text-sm text-ink-2">Each time you open the card, we email you a new code.</p>{PRIVACY}</Panel></Shell>
    case 'bad-link': return <Shell><Panel heading="This link isn’t complete" headingRef={heading}>
      <p className="m-0 text-sm text-ink-2">Open it again from your email.</p></Panel></Shell>
    case 'start': return <Shell><StartStep api={api} token={token!} headingRef={heading}
      onSent={(sentTo, resendAfterSeconds) => setPhase({ at: 'code', sentTo, resendAfterSeconds })} /></Shell>
    case 'code': return <Shell><CodeStep api={api} token={token!} sentTo={phase.sentTo} resendAfterSeconds={phase.resendAfterSeconds} headingRef={heading}
      onOpened={view => setPhase({ at: 'card', view })} onEnded={() => end('link-ended')} onNewCode={() => setPhase({ at: 'start' })} /></Shell>
    case 'card': return <OpenCard api={api} view={phase.view} onEnd={end} />
    case 'over': return <Shell><Ended why={phase.why} headingRef={heading} /></Shell>
  }
}

function Ended({ why, headingRef }: { why: ViewEnding | 'closed'; headingRef: React.Ref<HTMLHeadingElement> }) {
  const [title, body] = why === 'link-ended' ? ['This card is no longer shared', 'The person who shared it ended the link, or it has expired.']
    : why === 'closed' ? ['You closed the card', 'To open it again, use the link in your email. We’ll send a new code.']
    : ['This card has closed', 'If it’s still shared with you, open the link in your email again and we’ll send a new code.']
  return <Panel heading={title} headingRef={headingRef}><p className="m-0 text-sm text-ink-2">{body}</p></Panel>
}

const SMALL_PRINT = <>
  <p className="m-0 text-[13px] text-ink-3">Read only. The person who shared it is told each time it’s opened. If this reached you by mistake, close this page.</p>
  <p className="m-0 text-[13px] text-ink-3">On a shared computer, press End view when you’re done.</p>
</>

function StartStep({ api, token, headingRef, onSent }: { api: CardReceiverApi; token: string; headingRef: React.Ref<HTMLHeadingElement>
  onSent: (sentTo: string, resendAfterSeconds: number) => void }) {
  const [check, setCheck] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [ended, setEnded] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !check) return
    setBusy(true); setProblem(null)
    controller.current = new AbortController()
    try {
      const sent = await api.requestCode(token, check, controller.current.signal)
      onSent(sent.sentTo, sent.resendAfterSeconds)
    } catch (error) {
      if (controller.current?.signal.aborted) return
      setProblem(receiverProblem(error, 'code'))
      if (isHidApiError(error) && error.code === 'CARD_SHARE_ENDED') setEnded(true)
      // A token is used once: a new check for the next press.
      setCheck(null); setResetKey(value => value + 1)
      setBusy(false)
    }
  }

  return <Panel heading="Open a shared Health ID card" headingRef={headingRef}>
    <p className="m-0 text-sm text-ink-2">Someone shared their Health ID card with you. To open it, we’ll email a 6-digit code to the address this link was sent to.</p>
    {problem && <Alert intent="error" size="sm">{problem}</Alert>}
    {!ended && <form onSubmit={event => void send(event)} className="flex flex-col gap-3">
      <Turnstile action="card-share-code" onTokenChange={setCheck} resetKey={resetKey} />
      <Button type="submit" variant="primary" icon={Mail} loading={busy} disabled={busy || !check}>{busy ? 'Sending…' : 'Email me a code'}</Button>
    </form>}
    {SMALL_PRINT}
    {/* Stopping needs the stop address in the email: this page holds only the card's token, which cannot stop anything. */}
    <p className="m-0 text-[13px] text-ink-3">Don’t want these emails? In the email, open the address after “To stop getting these emails, go to”.</p>
    {PRIVACY}
  </Panel>
}

function CodeStep({ api, token, sentTo, resendAfterSeconds, headingRef, onOpened, onEnded, onNewCode }: {
  api: CardReceiverApi; token: string; sentTo: string; resendAfterSeconds: number; headingRef: React.Ref<HTMLHeadingElement>
  onOpened: (view: CardView) => void; onEnded: () => void; onNewCode: () => void
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [canResend, setCanResend] = useState(resendAfterSeconds <= 0)
  /** The code they have works no more, so looking for its email doesn't help. */
  const [stopped, setStopped] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (resendAfterSeconds <= 0) return
    const timer = setTimeout(() => setCanResend(true), resendAfterSeconds * 1000)
    return () => clearTimeout(timer)
  }, [resendAfterSeconds])

  const verify = async (event?: FormEvent) => {
    event?.preventDefault()
    if (busy) return
    if (!codeComplete(code)) { setProblem('Enter the 6-digit code from the email.'); return }
    setBusy(true); setProblem(null)
    controller.current = new AbortController()
    try {
      onOpened(await api.verify(token, code, controller.current.signal))
    } catch (error) {
      if (controller.current?.signal.aborted) return
      if (isHidApiError(error) && error.code === 'CARD_SHARE_ENDED') { onEnded(); return }
      // A new code can be asked for once the wait since this one is over: until then the backend refuses it.
      setStopped(saysCodeStopped(error))
      setProblem(receiverProblem(error, 'verify'))
      setCode('')
      setBusy(false)
    }
  }

  return <Panel heading="Enter the code we emailed" headingRef={headingRef}>
    <p className="m-0 text-sm text-ink-2">We sent a 6-digit code to {sentTo}. It works for 10 minutes.</p>
    <form noValidate onSubmit={event => void verify(event)} className="flex flex-col gap-3">
      <CodeBoxes id="card-code" label="Code" value={code} busy={busy} onChange={setCode}
        invalid={problem ? true : undefined} describedBy={problem ? 'card-code-problem' : undefined} />
      <p id="card-code-problem" role="alert" className="m-0 text-[13px] text-danger-ink empty:hidden">{problem}</p>
      <Button type="submit" variant="primary" icon={Eye} loading={busy} disabled={busy}>{busy ? 'Opening…' : 'Open the card'}</Button>
    </form>
    <p className="m-0 text-[13px] text-ink-3">The code comes only to the inbox this link was sent to. Don’t give it to anyone who asks for it.</p>
    {canResend ? <Button variant="ghost" onClick={onNewCode}>Send a new code</Button>
      : <p className="m-0 text-[13px] text-ink-3">{stopped ? 'You can ask for a new code in a minute.' : 'No email? You can ask for a new code in a minute. Check your spam folder too.'}</p>}
  </Panel>
}

/**
 * The card, once the code was right: read only, its records if the link allows them. Everything is kept in this
 * component's state alone, so an ending (any of them) unmounts it and nothing of the card is left on the page.
 */
/** How long a view just opened lasts: 30 minutes, or until its link ends where that comes first. */
const viewLasts = (view: CardView) => Math.max(0, VIEW_MS - Math.max(0, Date.parse(view.viewExpiresAt) - Date.parse(view.expiresAt)))
/** When the page closes, as the backend's times have it: with the view, or with the link where that ends first. */
const viewCloses = (view: CardView) => Date.parse(view.expiresAt) < Date.parse(view.viewExpiresAt) ? view.expiresAt : view.viewExpiresAt

function OpenCard({ api, view: opened, onEnd }: { api: CardReceiverApi; view: CardView; onEnd: (why: ViewEnding | 'closed') => void }) {
  const [view, setView] = useState(opened)
  const [records, setRecords] = useState<CardRecords | null>(null)
  const [recordsFailed, setRecordsFailed] = useState(false)
  const [covered, setCovered] = useState(false)
  const [closing, setClosing] = useState(false)
  const viewId = opened.viewId
  const aborts = useRef(new AbortController())
  const finished = useRef(false)
  const coverHeading = useRef<HTMLHeadingElement>(null)
  const cardHeading = useRef<HTMLHeadingElement>(null)

  const finish = useCallback((why: ViewEnding | 'closed') => {
    if (finished.current) return
    finished.current = true
    aborts.current.abort()
    onEnd(why)
  }, [onEnd])

  // Whatever ends the page ends the reads. A controller of its own for each mount: StrictMode's rehearsal unmount aborts
  // the first, and the reads below start again with the second.
  useEffect(() => {
    aborts.current = new AbortController()
    return () => { aborts.current.abort() }
  }, [])

  useEffect(() => {
    const signal = aborts.current.signal
    api.records(viewId, signal).then(read => { if (!signal.aborted) setRecords(read) },
      (error: unknown) => { if (signal.aborted) return; if (saysViewEnded(error)) finish('view-ended'); else setRecordsFailed(true) })
  }, [api, viewId, finish])

  // Its time is up 30 minutes after it was opened, or when its link ends, whether or not the backend can be asked: the page
  // is cleared, covered or not. How long that is comes from the backend's two times alone, never from this device's clock,
  // which may be wrong; the clock only counts from the opening. Asked again when the page comes back into view and at each
  // check below, as a timer waits while a phone or laptop sleeps.
  const [closesAt] = useState(() => Date.now() + viewLasts(opened))
  useEffect(() => {
    const check = () => { if (Date.now() >= closesAt) finish('view-ended') }
    const timer = setTimeout(() => finish('view-ended'), Math.max(0, closesAt - Date.now()))
    document.addEventListener('visibilitychange', check)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', check) }
  }, [closesAt, finish])

  // Checked every 30 seconds while on screen, covered or not: an ending clears the page.
  useEffect(() => {
    const timer = setInterval(() => {
      if (Date.now() >= closesAt) { finish('view-ended'); return }
      const signal = aborts.current.signal
      api.view(viewId, signal).then(next => { if (!signal.aborted) setView(next) },
        (error: unknown) => { if (!signal.aborted && saysViewGone(error)) finish('view-ended') })
    }, CHECK_MS)
    return () => clearInterval(timer)
  }, [api, viewId, finish, closesAt])

  // Covered after 5 minutes with no touch, key, pointer or scroll.
  useEffect(() => {
    if (covered) return
    let timer = setTimeout(() => setCovered(true), IDLE_MS)
    const active = () => { clearTimeout(timer); timer = setTimeout(() => setCovered(true), IDLE_MS) }
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart', 'wheel'] as const
    for (const name of events) window.addEventListener(name, active, { passive: true })
    return () => { clearTimeout(timer); for (const name of events) window.removeEventListener(name, active) }
  }, [covered])
  useLayoutEffect(() => { (covered ? coverHeading : cardHeading).current?.focus() }, [covered])

  // Leaving the page clears it: the back-forward cache then has nothing of the card to show.
  useEffect(() => {
    const leave = () => finish('view-ended')
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [finish])

  const close = async () => {
    if (closing) return
    setClosing(true)
    try { await api.endView(viewId) } catch { /* the view ends by itself within 30 minutes; the page is cleared either way */ }
    finish('closed')
  }

  if (covered) return <Shell><Panel heading="Still there?" headingRef={coverHeading}>
    <p className="m-0 text-sm text-ink-2">We covered the card because nothing happened for 5 minutes.</p>
    <Button variant="primary" onClick={() => setCovered(false)}>Show the card again</Button>
    <Button onClick={() => void close()} loading={closing} disabled={closing}>End view</Button>
  </Panel></Shell>

  return <CardShareView view={view} records={records} recordsFailed={recordsFailed} headingRef={cardHeading}
    footer={<Button variant="primary" onClick={() => void close()} loading={closing} disabled={closing}>End view</Button>} />
}

const HEALTH_LABELS: Readonly<Record<(typeof HEALTH_FIELDS)[number], string>> = {
  bloodGroup: 'Blood group', genotype: 'Genotype', allergies: 'Allergies', currentMedications: 'Medicines they take now',
  chronicConditions: 'Long-term conditions', medicalNotes: 'Other notes',
}
const IMPORTED_LABELS: Readonly<Record<(typeof IMPORTED_HEALTH_FIELDS)[number], string>> = {
  blood_group: 'Blood group', genotype: 'Genotype', allergies: 'Allergies', current_medications: 'Current medications',
  chronic_conditions: 'Long-term conditions', medical_notes: 'Medical notes',
}
/** After allergies that weren't stated and a part that couldn't be read, so nobody treating the patient from this page takes it for none (clinical wording, approved). */
const NOT_NONE = 'This does not mean there are none.'
/** After a time, as in the email: the person who opens the card can be anywhere. */
const LAGOS = '(Lagos time)'
/** Under a list the backend cut at its newest 50. */
const NEWEST_ONLY = 'Only the newest 50 are shown.'

function Section({ title, icon, children }: { title: string; icon: Icon; children: ReactNode }) {
  return <Card><CardHeader as="h2" title={title} icon={icon} iconTone="brand" />{children}</Card>
}
const None = ({ children }: { children: ReactNode }) => <p className="m-0 px-5 pb-4 text-[13px] text-ink-3">{children}</p>
const Unread = ({ children }: { children: string }) => <div className="px-5 pb-4"><Alert intent="error" size="sm">We couldn’t show {children}. {NOT_NONE}</Alert></div>

/** Until the patient has saved health information here, their own Home card shows what they had entered on their old account: so does the card they send. */
const olderHealth = (records: CardRecords | null) => records?.healthNeverSaved ? records.importedHealthProfile?.content ?? null : null
const FROM_OLD = ', from their old Health ID account'
const OLDER_UNREAD = 'We couldn’t show the health information from their old Health ID account. This does not mean there is none.'

/**
 * Blood group, genotype and allergies in full, under the card, as the patient wrote them: the card itself has room for the
 * first allergy only, and someone may treat the patient from this page. That none was stated is said only from a read that
 * worked, and from what was written (the card leaves out "No known allergies").
 */
function CardFacts({ records, alone }: { records: CardRecords
  /** A card-only link: no records section says that the older account's part couldn't be read. */
  alone: boolean }) {
  const heading = useId()
  const health = records.healthProfile, older = olderHealth(records)
  const missing = (field: keyof NonNullable<CardRecords['healthProfile']>) => records.healthProfileAbsent.includes(field) ? 'Not available' : 'Not stated'
  const allergies = health?.allergies ?? (records.healthProfileAbsent.includes('allergies') ? 'Not available' : null)
  const fact = (label: string, value: string | null | undefined, field: 'bloodGroup' | 'genotype', old: string | undefined) =>
    old ? row(label + FROM_OLD, old) : row(label, value ?? missing(field))
  const row = (label: string, value: string) => <div className="px-4 py-2.5"><dt className="text-[13px] text-ink-3">{label}</dt>
    <dd className="m-0 text-sm font-medium whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{value}</dd></div>
  return <section aria-labelledby={heading} className="overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
    <h2 id={heading} className="sr-only">Blood group, genotype and allergies</h2>
    <dl className="m-0 divide-y divide-line">
      {fact('Blood group', health?.bloodGroup, 'bloodGroup', older?.blood_group)}
      {fact('Genotype', health?.genotype, 'genotype', older?.genotype)}
      {older?.allergies ? row(`Allergies${FROM_OLD}`, older.allergies) : allergies !== null && row('Allergies', allergies)}
    </dl>
    {alone && records.healthNeverSaved && records.unread.includes('importedHealthProfile')
      && <div className="border-t border-line px-4 py-2.5"><Alert intent="error" size="sm">{OLDER_UNREAD}</Alert></div>}
    {allergies === null && !older?.allergies && <p className="m-0 border-t border-line px-4 py-2.5 text-sm font-medium text-ink">Allergies: not stated. {NOT_NONE}</p>}
    <p className="m-0 border-t border-line px-4 py-2.5 text-[13px] text-ink-2">Blood group, genotype and allergies were entered by the patient and have not been checked.</p>
  </section>
}

/**
 * What the person sees with a right code, also the patient's own preview of it (SharedCard.tsx): the card face, the
 * health facts on it in full, who shared it and until when, then (for a card-and-records link) each section, with a plain
 * line where one is empty. The footer names the address it was sent to, so a printout or screenshot says whose view it was.
 * No photo: the backend shares none (review F5), so the face shows initials, here and in the patient's preview alike.
 */
export function CardShareView({ view, records, recordsFailed = false, recordsProblem, headingRef, banner, footer }: {
  view: CardView; records: CardRecords | null; recordsFailed?: boolean
  /** The patient's preview: what it needs could not be read, said with its own Try again. */
  recordsProblem?: ReactNode
  headingRef?: React.Ref<HTMLHeadingElement>; banner?: ReactNode; footer?: ReactNode
}) {
  const first = view.sharedBy
  const health = records?.healthProfile ?? null, older = olderHealth(records)
  const withRecords = view.scope === 'card_and_records'
  const facts: Array<[string, string, Icon]> = [
    ['Shared by', first, UserRound], ['Access', 'Read only', Lock], ['Shows', cardShareScopeLabel(view.scope), Eye],
    ['Until', `${formatDateTime(view.expiresAt)} ${LAGOS}`, Clock], ['This page closes', `${formatTimeOrDateTime(viewCloses(view))} ${LAGOS}`, Timer], ['Each open', `${first} is told`, Mail],
  ]
  return <div className="min-h-svh bg-canvas">
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-3 px-4">
        <img src={logoSrc} alt="Health ID" className="h-6 w-auto" />
        <span className="truncate text-[12px] text-ink-3">Read only</span>
      </div>
    </header>
    {banner}
    <main className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-6 px-4 py-6 lg:grid-cols-[380px_minmax(0,1fr)] lg:items-start">
      <div className="mx-auto flex w-full max-w-[480px] min-w-0 flex-col gap-4 lg:max-w-none">
        <h1 ref={headingRef} tabIndex={-1} className="m-0 text-title-2 text-ink outline-none">{view.card.fullName}’s Health ID card</h1>
        <Face card={{ name: view.card.fullName, hid: view.card.healthId, verified: view.card.ninVerified, bloodGroup: health?.bloodGroup ?? older?.blood_group ?? null,
          genotype: health?.genotype ?? older?.genotype ?? null, allergies: health?.allergies ?? older?.allergies ?? null, photoUrl: null }} factsUnavailable={recordsFailed || recordsProblem !== undefined} />
        {recordsProblem !== undefined ? withRecords ? null : recordsProblem
          : recordsFailed ? <Alert intent="error" size="sm">We couldn’t load blood group, genotype and allergies. Close the card and open the link again.</Alert>
          : records ? <CardFacts records={records} alone={!withRecords} />
          : <p role="status" className="m-0 text-sm text-ink-3">Loading blood group, genotype and allergies…</p>}
        <dl className="m-0 grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-line ring-1 ring-line [&>div:last-child:nth-child(odd)]:col-span-2">
          {facts.map(([label, value, I]) => <div key={label} className="bg-surface px-4 py-3">
            <dt className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase"><I className="size-3.5" aria-hidden />{label}</dt>
            <dd className="m-0 mt-1 text-sm font-medium [overflow-wrap:anywhere] text-ink">{value}</dd></div>)}
        </dl>
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        {withRecords && (recordsProblem ? recordsProblem
          : recordsFailed ? <Alert intent="error" size="sm">We couldn’t load the records. Close the card and open the link again.</Alert>
          : !records ? <p role="status" className="m-0 text-sm text-ink-3">Loading records…</p>
          : <><p className="m-0 text-sm text-ink-2">Diagnoses, prescriptions, lab results and vital signs kept by hospitals are not shown here.</p>
            <CardRecordSections records={records} /></>)}
        <p className="m-0 flex gap-1.5 text-[12px] text-ink-3"><Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>Read only. Opened from an email sent to {view.recipientHint}. {first} can see each time this page is opened.</span></p>
        {footer && <div className="flex flex-col gap-2 sm:flex-row sm:items-center">{footer}
          <span className="text-[12px] text-ink-3">On a shared computer, press End view when you’re done.</span></div>}
      </div>
    </main>
  </div>
}

function CardRecordSections({ records }: { records: CardRecords }) {
  const health = records.healthProfile
  const imported = records.importedHealthProfile
  const unread = (part: CardRecordList) => records.unread.includes(part)
  return <>
    <Section title="Visits" icon={Stethoscope}>{unread('encounters') ? <Unread>visits</Unread> : records.encounters.length === 0 ? <None>No visits yet.</None>
      : <ul className="m-0 list-none divide-y divide-line p-0">{records.encounters.map(visit => <li key={visit.id} className="px-5 py-3">
        {/* Where a hospital's scanned papers are kept, listed among the visits but not one: the day they were added, no status. */}
        <p className="m-0 text-sm font-medium text-ink">{visit.importedPaperRecords === true ? 'Imported paper records' : visitClassLabel(visit.encounterType)}</p>
        <p className="m-0 text-[13px] text-ink-3">{visit.importedPaperRecords === true ? `Added ${formatDate(visit.startedAt)}`
          : [visitStatusLabel(visit.status), formatDate(visit.startedAt)].filter(Boolean).join(' · ')}</p></li>)}</ul>}
      {records.encountersMore && <None>{NEWEST_ONLY}</None>}</Section>
    <Section title="Clinical notes" icon={NotebookPen}>{unread('notes') ? <Unread>clinical notes</Unread> : records.notes.length === 0 ? <None>No signed notes yet.</None>
      : <ul className="m-0 list-none divide-y divide-line p-0">{records.notes.map(note => <li key={note.id} className="px-5 py-3">
        <p className="m-0 text-sm font-medium text-ink">{note.title || 'Note'}</p>
        <p className="m-0 text-[13px] text-ink-3">{formatDate(note.signedAt)}</p>
        <p className="m-0 mt-1 text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere] text-ink-2">{note.content}</p></li>)}</ul>}
      {records.notesMore && <None>{NEWEST_ONLY}</None>}</Section>
    {unread('importedRecords') && <Alert intent="error" size="sm">We couldn’t show older records. {NOT_NONE}</Alert>}
    {records.importedRecords.length > 0 && <Card className="p-5"><ImportedHistory records={records.importedRecords} limit={records.limit} />
      {records.importedRecordsMore && <p className="m-0 mt-2 text-[13px] text-ink-3">{NEWEST_ONLY}</p>}</Card>}
    <Section title="Health information they entered" icon={UserRound}>{!health && records.healthProfileAbsent.length === 0 ? <None>They haven’t entered any.</None>
      : <dl className="m-0 divide-y divide-line px-5 pb-2">{HEALTH_FIELDS.map(field => <div key={field} className="py-2.5">
        <dt className="text-[13px] text-ink-3">{HEALTH_LABELS[field]}</dt>
        <dd className="m-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{health?.[field]
          ?? (records.healthProfileAbsent.includes(field) ? 'Not available' : field === 'allergies' ? `Not stated. ${NOT_NONE}` : 'Not stated')}</dd></div>)}</dl>}</Section>
    {unread('importedHealthProfile') && <Alert intent="error" size="sm">{OLDER_UNREAD}</Alert>}
    {imported && <Section title="From their old Health ID account" icon={FileText}>
      <dl className="m-0 divide-y divide-line px-5 pb-2">{IMPORTED_HEALTH_FIELDS.filter(field => imported.content[field]).map(field => <div key={field} className="py-2.5">
        <dt className="text-[13px] text-ink-3">{IMPORTED_LABELS[field]}</dt>
        <dd className="m-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{imported.content[field]}</dd></div>)}</dl></Section>}
    <Section title="Records they added" icon={FileText}>
      <p className="m-0 px-5 pb-2 text-[13px] text-ink-3">Added by the patient. Not checked by a health worker.</p>
      {unread('patientEntries') ? <Unread>the records they added</Unread> : records.patientEntries.length === 0 ? <None>They haven’t added any.</None>
        : <ul className="m-0 list-none divide-y divide-line p-0">{records.patientEntries.map(entry => <li key={entry.id} className="px-5 py-3">
          <p className="m-0 text-sm font-medium [overflow-wrap:anywhere] text-ink">{entry.title}</p>
          <p className="m-0 text-[13px] text-ink-3">{[PATIENT_ENTRY_KIND_LABELS[entry.kind], entry.facilityName, formatDate(entry.occurredOn)].filter(Boolean).join(' · ')}</p>
          {entry.notes && <p className="m-0 mt-1 text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere] text-ink-2">{entry.notes}</p>}
          {entry.documents.length > 0 && <ul className="m-0 mt-1 list-none p-0">{entry.documents.map(document => <li key={document.id}
            className="text-[13px] [overflow-wrap:anywhere] text-ink-3">{document.fileName}</li>)}</ul>}
        </li>)}</ul>}
      {records.patientEntriesMore && <None>{NEWEST_ONLY}</None>}
    </Section>
  </>
}

// -------------------------------------------------------------------- stop --

/**
 * "Stop these emails" (critique fix 20, owner answer 7), opened from the link in E5 or E6: /card/stop#<stopToken>. The stop
 * token is its own secret (a link id, a dot, 43 characters), never the card's, so it cannot open the card. Nothing is sent
 * until the person presses the button, so a mail scanner that loads the page stops nothing. The backend answers 204 for
 * any well-formed token, known or not; a genuine one blocks card emails to that address and ends the links sent to it,
 * and the patient is told it was stopped. It takes no security check (review F2).
 */
function StopForm({ api, stopToken, headingRef }: { api: CardReceiverApi; stopToken: string; headingRef: React.Ref<HTMLHeadingElement> }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const doneHeading = useHeadingFocus(done ? 'done' : 'form')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const stop = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true); setProblem(null)
    controller.current = new AbortController()
    try {
      await api.stop(stopToken, controller.current.signal)
      setDone(true)
    } catch (error) {
      if (controller.current?.signal.aborted) return
      setProblem(receiverProblem(error, 'stop'))
    } finally { setBusy(false) }
  }

  if (done) return <Panel heading="We’ve stopped these emails" headingRef={doneHeading}>
    <p className="m-0 text-sm text-ink-2">We won’t send Health ID card links or codes to this address again, and any card link sent to it has ended.</p>
    <p className="m-0 text-sm text-ink-2">To get them again, email support@healthidentitydirectory.com from this address and give the reference from one of the emails.</p></Panel>

  return <Panel heading="Stop these emails" headingRef={headingRef}>
    <p className="m-0 text-sm text-ink-2">If you didn’t expect a Health ID card, or don’t want these emails, you can stop them here.</p>
    <p className="m-0 text-sm text-ink-2">We won’t send Health ID card links or codes to this address again, and any card link sent to it ends.</p>
    <form onSubmit={event => void stop(event)} className="flex flex-col gap-3">
      {problem && <Alert intent="error" size="sm">{problem}</Alert>}
      <Button type="submit" variant="primary" loading={busy} disabled={busy}>{busy ? 'Stopping…' : 'Stop these emails'}</Button>
    </form>
    {PRIVACY}
  </Panel>
}

/** /card/stop#<stopToken>: the "Stop these emails" link in the card emails. Dormant while switched off. */
export function CardStopPage(props: LinkPageProps) {
  if (!cardSharesEnabled()) return <SharedCardPage />
  return <StopPage {...props} />
}

function StopPage({ api: given, reload }: LinkPageProps) {
  useDocumentTitle('Stop these emails · Health ID')
  const api = useMemo(() => given ?? browserCardReceiverApi(), [given])
  const token = useLinkToken(reload)
  const [phase, setPhase] = useState<'checking' | 'dormant' | 'unreachable' | 'bad-link' | 'form'>('checking')
  const heading = useHeadingFocus(phase)
  useEffect(() => {
    if (token === undefined) return
    const controller = new AbortController()
    api.availability(controller.signal).then(() => setPhase(token && isStopToken(token) ? 'form' : 'bad-link'), (error: unknown) => {
      if (!controller.signal.aborted) setPhase(isHidApiError(error) && error.status === 404 ? 'dormant' : 'unreachable')
    })
    return () => controller.abort()
  }, [api, token])
  if (phase === 'dormant') return <SharedCardPage />
  return <Shell>{phase === 'checking' ? <p role="status" className="m-0 text-sm text-ink-3">Opening…</p>
    : phase === 'unreachable' ? <Panel heading="We couldn’t reach Health ID" headingRef={heading}><p className="m-0 text-sm text-ink-2">Check your connection, then open the link in your email again.</p></Panel>
    : phase === 'bad-link' ? <Panel heading="This link isn’t complete" headingRef={heading}><p className="m-0 text-sm text-ink-2">Open it again from your email.</p></Panel>
    : <StopForm api={api} stopToken={token!} headingRef={heading} />}</Shell>
}

// ----------------------------------------------------------------- privacy --

/**
 * /card/privacy: the short notice for the person a card is sent to (critique fix 20, owner answer 13), linked from the
 * emails and the card page. The retention periods and processors are the owner's answers of 4 Nov 2026. Like the pages
 * beside it, it waits for the backend: where availability answers 404 card links are not served, and it is the dormant
 * page.
 */
export function CardPrivacyPage({ api }: { api?: CardReceiverApi }) {
  if (!cardSharesEnabled()) return <SharedCardPage />
  return <PrivacyPage api={api} />
}

function PrivacyPage({ api: given }: { api?: CardReceiverApi }) {
  useDocumentTitle('How we use your email address · Health ID')
  const api = useMemo(() => given ?? browserCardReceiverApi(), [given])
  const [phase, setPhase] = useState<'checking' | 'dormant' | 'unreachable' | 'notice'>('checking')
  const [attempt, setAttempt] = useState(0)
  const heading = useHeadingFocus(phase)
  useEffect(() => {
    const controller = new AbortController()
    setPhase('checking')
    api.availability(controller.signal).then(() => setPhase('notice'), (error: unknown) => {
      if (!controller.signal.aborted) setPhase(isHidApiError(error) && error.status === 404 ? 'dormant' : 'unreachable')
    })
    return () => controller.abort()
  }, [api, attempt])
  if (phase === 'dormant') return <SharedCardPage />
  if (phase === 'checking') return <Shell><p role="status" className="m-0 text-sm text-ink-3">Opening…</p></Shell>
  if (phase === 'unreachable') return <Shell><Panel heading="We couldn’t reach Health ID" headingRef={heading}>
    <p className="m-0 text-sm text-ink-2">Check your connection and try again.</p>
    <Button variant="primary" onClick={() => setAttempt(value => value + 1)}>Try again</Button></Panel></Shell>
  const part = (title: string, body: ReactNode) => <section className="flex flex-col gap-1.5"><h2 className="m-0 text-title-3 text-ink">{title}</h2>
    <div className="flex flex-col gap-2 text-sm text-ink-2 [&_p]:m-0">{body}</div></section>
  return <Shell><Card as="div" className="flex flex-col gap-5 p-5">
    <h1 ref={heading} tabIndex={-1} className="m-0 text-title-2 text-ink outline-none">How we use your email address</h1>
    <p className="m-0 text-sm text-ink-2">This is for people who were sent a Health ID card by email. You don’t need a Health ID account.</p>
    {part('Why we have it', <p>Someone with a Health ID typed your address to share their card with you. We use it to send you the link, to send the codes that open it, and to stop the link being misused.</p>)}
    {part('What we keep, and for how long', <>
      <p>Your full address is kept encrypted while the link is open, and erased when the link ends.</p>
      <p>We keep a masked version (like a•••@gmail.com) and a scrambled form of the address for 12 months after the link ends, so the person who shared it can see where they sent it, and so we can stop misuse. Then we delete them.</p>
      <p>If you stop these emails, your address is kept in scrambled form for as long as the stop lasts.</p>
      <p>Network details from when a code is asked for, and from when the card is opened, are deleted after 30 days.</p>
      <p>If the person who shared it deletes their Health ID account, what links them to your address is deleted too.</p></>)}
    {part('Who else handles it', <>
      <p>Amazon SES and Brevo send our emails. Link tracking is turned off in these emails.</p>
      <p>Cloudflare Turnstile checks that a real browser asks for a code.</p>
      <p>Sentry receives error reports from this page, without your address, the link or the code.</p></>)}
    {part('Your choices', <>
      <p>To stop all Health ID card emails to your address, open the address after “To stop getting these emails, go to” in any of them. Any card link sent to it ends, and the person who shared it is told.</p>
      <p>To ask what we hold about you, to have it deleted, or to object, email support@healthidentitydirectory.com.</p></>)}
  </Card></Shell>
}

// ----------------------------------------------------------------- preview --

const PREVIEW_LOADING = <main className="p-6 text-sm text-ink-3"><p role="status" className="m-0">Loading your card…</p></main>
const previewHeading = foundTarget(() => document.querySelector<HTMLElement>('main h1'))

/** The preview when a read it needs failed: what failed, Try again, and the way back (as CardPreview says it). */
function PreviewProblem({ error, retry, reload }: { error: string; retry: ReturnType<typeof useRetryOnce>; reload: () => Promise<void> }) {
  return <main className="flex min-h-svh items-center justify-center bg-canvas p-4"><div className="flex w-full max-w-md flex-col gap-4">
    <h1 className="m-0 text-title-2 text-ink">Preview of your card</h1>
    <LoadProblem what="your card" error={error} buttonRef={retry.button} onRetry={() => retry.retry(reload)} name={<ItemName>loading your card</ItemName>} />
    <p className="m-0 text-[13px]"><Link to="/access" className="font-semibold text-brand-ink no-underline hover:underline">Back to Access & sharing</Link></p></div></main>
}

/**
 * /card/preview while card links are on: the patient sees what someone they send their card to sees, with their own card,
 * records and health information, as a card-and-records link shows them, or with ?show=card (the send flow's link while
 * Card only is chosen) as a card-only link does. Nothing is sent to anyone. It waits for the
 * backend to answer the patient's list, as the send flow does: where card links are not served (404) there is nothing
 * to preview, and the page does what it does while they are off (SharedCardPreview).
 */
export function CardLinkPreview() {
  useDocumentTitle('Preview of your card · Health ID')
  const links = useCardShareList()
  const served = useCardSharesServed()
  const retry = useRetryOnce(previewHeading)
  if (links.data) return <LinkPreview />
  if (links.loading) return PREVIEW_LOADING
  return links.error && served !== false ? <PreviewProblem error={links.error} retry={retry} reload={links.reload} /> : <SharedCardPreview />
}

function LinkPreview() {
  const { api } = useSession()
  const scope: CardShareScope = new URLSearchParams(useLocation().search).get('show') === 'card' ? 'card' : 'card_and_records'
  const sources = useProfileSources()
  const card = useCardOf(sources)
  const records = usePatientResource(api.records)
  const profileRetry = useRetryOnce(previewHeading)
  const recordsRetry = useRetryOnce(previewHeading)
  const healthRetry = useRetryOnce(previewHeading)
  const { profile, health } = sources
  // Not read yet is not "They haven't entered any": the records wait for it, and a failed read is said, as theirs is.
  const healthPending = health.data == null && health.loading
  const [now] = useState(() => Date.now())
  const saved = health.data && !health.error ? health.data : null
  const never = saved !== null && neverSaved(saved)
  // A card alone needs the records only for what their old account said, while they have saved nothing here: otherwise it
  // neither waits for them nor says they couldn't be read.
  const needsRecords = scope === 'card_and_records' || never
  const own = useMemo<Pick<PatientRecords, 'encounters' | 'notes' | 'limit'> & Partial<PatientRecords> | null>(() => !needsRecords
    ? { encounters: [], notes: [], limit: 50 } : records.data && !records.error ? records.data : null, [needsRecords, records.data, records.error])
  const cardRecords = useMemo<CardRecords | null>(() => own && !healthPending ? {
    encounters: (own.encounters ?? []).filter(visit => visit.status === 'completed'), encountersMore: own.truncated?.encounters === true,
    notes: (own.notes ?? []).filter(note => note.status === 'signed' || note.status === 'amended'), notesMore: own.truncated?.notes === true,
    importedRecords: own.importedRecords ?? [], importedRecordsMore: false, unread: [],
    // No answer about it at all (it isn't served) is not "Not stated".
    importedHealthProfile: own.importedHealthProfile ?? null, healthProfileAbsent: saved || health.error ? [] : HEALTH_FIELDS,
    healthNeverSaved: never,
    healthProfile: saved ? Object.fromEntries(HEALTH_FIELDS.map(field => [field, saved[field] ?? null])) as unknown as CardRecords['healthProfile'] : null,
    patientEntries: (own.patientEntries ?? []).slice(0, 50), patientEntriesMore: (own.patientEntries ?? []).length > 50, limit: own.limit,
  } : null, [own, saved, never, health.error, healthPending])
  if (profile.error) return <PreviewProblem error={profile.error} retry={profileRetry} reload={profile.reload} />
  if (!card) return PREVIEW_LOADING
  const view: CardView = {
    viewId: 'preview', scope, reference: '', recipientHint: 'the person you send it to',
    card: { fullName: card.name, healthId: card.hid, ninVerified: card.verified },
    sharedBy: card.name.split(' ')[0] ?? card.name,
    expiresAt: new Date(now + 24 * 3600_000).toISOString(), viewExpiresAt: new Date(now + 30 * 60_000).toISOString(),
  }
  return <CardShareView view={view} records={cardRecords}
    recordsProblem={needsRecords && records.error && !records.loading ? <LoadProblem what="your records" error={records.error} buttonRef={recordsRetry.button}
      onRetry={() => recordsRetry.retry(records.reload)} name={<ItemName>loading your records</ItemName>} />
      : health.error && !health.loading ? <LoadProblem what="your health information" error={health.error} buttonRef={healthRetry.button}
        onRetry={() => healthRetry.retry(health.reload)} name={<ItemName>loading your health information</ItemName>} /> : undefined}
    banner={<div className="border-b border-brand-line bg-brand-soft"><div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[13px] text-brand-ink">
      <span><strong className="font-semibold">Preview.</strong> This is what someone you send your card to sees.</span>
      <Link to="/access/share/card" className="font-semibold text-brand-ink no-underline hover:underline">Back to Send my card</Link></div></div>} />
}

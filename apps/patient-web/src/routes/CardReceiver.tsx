import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { Eye, Mail } from 'lucide-react'
import { isHidApiError } from '@hid/http'
import { Alert, Button, Card } from '../kasuwa/ui'
import { CodeBoxes, codeComplete } from '../CodeBoxes'
import { Turnstile } from '../Turnstile'
import { useDocumentTitle } from '../authSteps'
import { cardLinkSecret, forgetCardLinkSecret, takeCardLinkSecret } from '../cardLinkSecret'
import { cardSharesEnabled } from '../cardSharesFlag'
import { browserCardReceiverApi, type CardReceiverApi } from '../cardReceiverApi'
import { isCardToken, isStopToken, receiverProblem, saysCodeStopped, saysLinkShut, saysViewEnded, saysViewGone, viewLasts, type CardRecords, type CardView } from '../cardView'
import { CardShareView } from './CardShareView'
import { SharedCardPage } from './SharedCard'
import logoSrc from '../../../public-web/public/brand/logo.png'

/**
 * The page a card link opens (BACKEND-NEEDS.md §2): /card#<its secret>. A file of its own, loaded only while the card by
 * email is on (App.tsx). Where the backend answers availability 404 it is the page of a link that can't be opened, as
 * while it is off, and nothing more is sent.
 *
 * - The link's secret stands after # and is out of the address bar before the page is drawn (cardLinkSecret.ts). It is held in memory
 *   only, sent only in POST bodies, and forgotten as soon as the code was right or the link opens nothing.
 * - Nothing about it is sent until the person presses "Email me a code": a mail scanner that loads the page gets nothing.
 * - A code first. Until it is right, nothing of the patient is asked for or shown, their name included. A link that has
 *   ended, is paused or never was opens one and the same page, which names nobody.
 * - See only: nothing here downloads, changes or sends on (CardShareView.tsx).
 * - Close, always in view at the top, clears the card at once and ends the view at the backend too, and says so where
 *   that couldn't be done.
 * - A reload needs the link and a new code: there is no way back into an earlier view.
 * - Every read after the code names its view (X-Card-View), so two cards in one browser never mix.
 * - While shown, the view is checked every 30 seconds, and the card is cleared as soon as it is over, or when its 30
 *   minutes are up, with no answer needed.
 * - After 5 minutes without a touch, key or scroll, the card is covered (and taken off the page) until asked for.
 * - Leaving the page clears it before the browser keeps it, so its Back shows nothing of the card. Left while a code is being
 *   checked, it needs the link again whatever the answer is, and a view that the code still opened is ended.
 * - Nothing is kept in the browser's storage or passed to another tab, and no answer signs anyone in or out (its own
 *   client: cardReceiverApi.ts).
 */
const IDLE_MS = 5 * 60_000
const CHECK_MS = 30_000

type Phase =
  | { at: 'checking' } | { at: 'dormant' } | { at: 'unreachable' } | { at: 'no-link' } | { at: 'bad-link' } | { at: 'shut' }
  | { at: 'start' } | { at: 'code'; sentTo: string; resendAfterSeconds: number }
  | { at: 'card'; view: CardView } | { at: 'over' } | { at: 'closed'; viewId: string }

/**
 * Takes the link's secret out of the address bar where main.tsx hasn't yet, and answers how many links this page has read:
 * 0 until it has looked. Following a link again in the same tab only changes what is after #, which loads nothing by
 * itself: that secret is taken out at once too, and counted, so that the page starts afresh with it. The secret itself
 * stays in cardLinkSecret.ts alone, so that forgetting it there leaves it nowhere.
 */
function useLinksRead(): number {
  const [read, setRead] = useState(0)
  useLayoutEffect(() => {
    takeCardLinkSecret()
    setRead(before => before || 1)
    const again = () => {
      if (window.location.hash.length > 1) setRead(before => before + 1)
      takeCardLinkSecret()
    }
    window.addEventListener('hashchange', again)
    return () => window.removeEventListener('hashchange', again)
  }, [])
  return read
}

/** Moves focus to the step's heading each time the step changes. */
function useHeadingFocus(key: string) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [key])
  return heading
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="min-h-svh bg-canvas">
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-14 max-w-xl items-center px-4"><img src={logoSrc} alt="Health ID" className="h-6 w-auto" /></div>
    </header>
    <main className="mx-auto max-w-xl px-4 py-6">{children}</main>
  </div>
}

function Panel({ heading, headingRef, children }: { heading: string; headingRef: Ref<HTMLHeadingElement>; children?: ReactNode }) {
  return <Card as="div" className="flex flex-col gap-4 p-5">
    <h1 ref={headingRef} tabIndex={-1} className="m-0 text-title-2 text-ink outline-none">{heading}</h1>
    {children}
  </Card>
}

const PRIVACY = <a href="/card/privacy" className="text-[13px] font-semibold text-brand-ink">How we use your email address</a>

/** `api` is given by tests. */
interface LinkPageProps { api?: CardReceiverApi }

export function CardReceiverPage(props: LinkPageProps) {
  if (!cardSharesEnabled()) return <SharedCardPage />
  return <Receiver {...props} />
}

function Receiver({ api: given }: LinkPageProps) {
  useDocumentTitle('Shared Health ID card · Health ID')
  const api = useMemo(() => given ?? browserCardReceiverApi(), [given])
  const links = useLinksRead()
  const [phase, setPhase] = useState<Phase>({ at: 'checking' })
  const [attempt, setAttempt] = useState(0)
  const heading = useHeadingFocus(phase.at)

  useEffect(() => {
    if (links === 0) return
    const controller = new AbortController()
    setPhase({ at: 'checking' })
    api.availability(controller.signal).then(() => {
      if (controller.signal.aborted) return
      const secret = cardLinkSecret()
      setPhase(secret === null ? { at: 'no-link' } : isCardToken(secret) ? { at: 'start' } : { at: 'bad-link' })
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      setPhase(isHidApiError(error) && error.status === 404 ? { at: 'dormant' } : { at: 'unreachable' })
    })
    return () => controller.abort()
  }, [api, links, attempt])

  // The link opens nothing now, or its code was right and every later read goes by the view: its secret is forgotten.
  const shut = useCallback(() => { forgetCardLinkSecret(); setPhase({ at: 'shut' }) }, [])
  const show = useCallback((view: CardView) => { forgetCardLinkSecret(); setPhase({ at: 'card', view }) }, [])
  // Left while the code was being checked: the page is then as one opened without its link.
  const left = useCallback(() => { forgetCardLinkSecret(); setPhase({ at: 'no-link' }) }, [])
  const over = useCallback(() => setPhase({ at: 'over' }), [])
  const close = useCallback((viewId: string) => setPhase({ at: 'closed', viewId }), [])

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
    // The same words whether it ended, ran out, is paused or never was, and no one's name: who opens an old or guessed link learns nothing.
    case 'shut': return <Shell><Panel heading="This link can’t be opened now" headingRef={heading}>
      <p className="m-0 text-sm text-ink-2">It may have ended, or it may be paused for an hour because too many wrong codes were entered.</p>
      <p className="m-0 text-sm text-ink-2">Try the link in your email again in an hour. If it still doesn’t open, ask the person who sent it for a new one.</p></Panel></Shell>
    case 'start': return <Shell><StartStep key={links} api={api} token={cardLinkSecret() ?? ''} headingRef={heading} onShut={shut}
      onSent={(sentTo, resendAfterSeconds) => setPhase({ at: 'code', sentTo, resendAfterSeconds })} /></Shell>
    case 'code': return <Shell><CodeStep key={links} api={api} token={cardLinkSecret() ?? ''} sentTo={phase.sentTo} resendAfterSeconds={phase.resendAfterSeconds} headingRef={heading}
      onOpened={show} onShut={shut} onLeft={left} onNewCode={() => setPhase({ at: 'start' })} /></Shell>
    case 'card': return <OpenCard key={phase.view.viewId} api={api} view={phase.view} onOver={over} onClose={close} />
    case 'over': return <Shell><Panel heading="This card has closed" headingRef={heading}>
      <p className="m-0 text-sm text-ink-2">If it’s still shared with you, open the link in your email again and we’ll send a new code.</p></Panel></Shell>
    case 'closed': return <Shell><Closed api={api} viewId={phase.viewId} headingRef={heading} /></Shell>
  }
}

/**
 * After Close: the card is off the page already, and the view is now ended at the backend, so nobody can go on with it
 * from this browser. Said as it is: on its way, done, or not done, with Try again.
 */
function Closed({ api, viewId, headingRef }: { api: CardReceiverApi; viewId: string; headingRef: Ref<HTMLHeadingElement> }) {
  const [state, setState] = useState<'closing' | 'done' | 'failed'>('closing')
  const end = useCallback(async () => {
    setState('closing')
    // Ended already, by its time, its link or another opening, is closed too.
    try { await api.endView(viewId); setState('done') } catch (error) { setState(saysViewGone(error) ? 'done' : 'failed') }
  }, [api, viewId])
  // Once for each card closed: StrictMode's rehearsal doesn't send it twice.
  const sent = useRef(false)
  useEffect(() => { if (!sent.current) { sent.current = true; void end() } }, [end])
  return <Panel heading="You closed the card" headingRef={headingRef}>
    {state === 'failed' ? <><Alert intent="error" size="sm">The card is off this page, but we couldn’t tell Health ID that you closed it. It ends by itself within 30 minutes.</Alert>
      <Button onClick={() => void end()}>Try again</Button></>
      : <p role="status" className="m-0 text-sm text-ink-2">{state === 'closing' ? 'Closing…' : 'To open it again, use the link in your email. We’ll send a new code.'}</p>}
  </Panel>
}

const SMALL_PRINT = <>
  <p className="m-0 text-[13px] text-ink-3">Read only. The person who shared it is told each time it’s opened. If this reached you by mistake, close this page.</p>
  <p className="m-0 text-[13px] text-ink-3">On a shared computer, press Close at the top of the card when you’re done.</p>
</>

function StartStep({ api, token, headingRef, onSent, onShut }: { api: CardReceiverApi; token: string; headingRef: Ref<HTMLHeadingElement>
  onSent: (sentTo: string, resendAfterSeconds: number) => void; onShut: () => void }) {
  const [check, setCheck] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !check) return
    setBusy(true); setProblem(null)
    controller.current = new AbortController()
    try {
      const sent = await api.requestCode(token, check, controller.current.signal)
      if (controller.current.signal.aborted) return
      onSent(sent.sentTo, sent.resendAfterSeconds)
    } catch (error) {
      if (controller.current?.signal.aborted) return
      if (saysLinkShut(error)) { onShut(); return }
      setProblem(receiverProblem(error, 'code'))
      // A token is used once: a new check for the next press.
      setCheck(null); setResetKey(value => value + 1)
      setBusy(false)
    }
  }

  return <Panel heading="Open a shared Health ID card" headingRef={headingRef}>
    <p className="m-0 text-sm text-ink-2">Someone shared their Health ID card with you. To open it, we’ll email a 6-digit code to the address this link was sent to.</p>
    {problem && <Alert intent="error" size="sm">{problem}</Alert>}
    <form onSubmit={event => void send(event)} className="flex flex-col gap-3">
      <Turnstile action="card-share-code" onTokenChange={setCheck} resetKey={resetKey} />
      <Button type="submit" variant="primary" icon={Mail} loading={busy} disabled={busy || !check}>{busy ? 'Sending…' : 'Email me a code'}</Button>
    </form>
    {SMALL_PRINT}
    {/* Stopping needs the stop address in the email: this page holds only the card's token, which cannot stop anything. */}
    <p className="m-0 text-[13px] text-ink-3">Don’t want these emails? In the email, open the address after “To stop getting these emails, go to”.</p>
    {PRIVACY}
  </Panel>
}

function CodeStep({ api, token, sentTo, resendAfterSeconds, headingRef, onOpened, onShut, onLeft, onNewCode }: {
  api: CardReceiverApi; token: string; sentTo: string; resendAfterSeconds: number; headingRef: Ref<HTMLHeadingElement>
  onOpened: (view: CardView) => void; onShut: () => void; onLeft: () => void; onNewCode: () => void
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [canResend, setCanResend] = useState(resendAfterSeconds <= 0)
  /** The code they have works no more, so looking for its email doesn't help. */
  const [stopped, setStopped] = useState(false)
  /** The code on its way, until it is refused or its card is drawn. */
  const check = useRef<{ controller: AbortController; left: boolean } | null>(null)
  // A check whose page was left runs on: only its answer names the view to end.
  useEffect(() => () => { if (!check.current?.left) check.current?.controller.abort() }, [])
  // The page is left. The browser may keep it as it stands and bring it back with its Back or Forward, and an answer on its
  // way comes then: with a code on its way, this step ends at once, and no card comes up after it. With none, as when
  // someone goes back to the mail page to read the code, the step waits for it, without the digits typed so far.
  useLayoutEffect(() => {
    const leave = () => {
      if (!check.current) { flushSync(() => setCode('')); return }
      check.current.left = true
      flushSync(onLeft)
    }
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [onLeft])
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
    const own = { controller: new AbortController(), left: false }
    check.current = own
    try {
      const view = await api.verify(token, code, own.controller.signal)
      // Nobody is there to read it: the view this code opened is ended. Where that can't be said, it ends by itself.
      if (own.left) { api.endView(view.viewId).catch(() => undefined); return }
      if (!own.controller.signal.aborted) onOpened(view)
    } catch (error) {
      if (own.left || own.controller.signal.aborted) return
      check.current = null
      if (saysLinkShut(error)) { onShut(); return }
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
        invalid={problem ? true : undefined} errorId="card-code-problem" />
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
function OpenCard({ api, view: opened, onOver, onClose }: { api: CardReceiverApi; view: CardView; onOver: () => void; onClose: (viewId: string) => void }) {
  const [view, setView] = useState(opened)
  const [records, setRecords] = useState<CardRecords | null>(null)
  const [recordsFailed, setRecordsFailed] = useState(false)
  const [covered, setCovered] = useState(false)
  const viewId = opened.viewId
  const aborts = useRef(new AbortController())
  const finished = useRef(false)
  const coverHeading = useRef<HTMLHeadingElement>(null)
  const cardHeading = useRef<HTMLHeadingElement>(null)

  const finish = useCallback((ending: () => void) => {
    if (finished.current) return
    finished.current = true
    aborts.current.abort()
    ending()
  }, [])
  const end = useCallback(() => finish(onOver), [finish, onOver])
  // Whatever ends the page ends the reads. A controller of its own for each mount: StrictMode's rehearsal unmount aborts
  // the first, and the reads below start again with the second.
  useEffect(() => {
    aborts.current = new AbortController()
    return () => { aborts.current.abort() }
  }, [])

  useEffect(() => {
    const signal = aborts.current.signal
    api.records(viewId, signal).then(read => { if (!signal.aborted) setRecords(read) },
      (error: unknown) => { if (signal.aborted) return; if (saysViewEnded(error)) end(); else setRecordsFailed(true) })
  }, [api, viewId, end])

  // Its time is up 30 minutes after it was opened, or when its link ends, whether or not the backend can be asked: the page
  // is cleared, covered or not. How long that is comes from the backend's two times alone, never from this device's clock,
  // which may be wrong; the clock only counts from the opening. Asked again when the page comes back into view and at each
  // check below, as a timer waits while a phone or laptop sleeps.
  const [closesAt] = useState(() => Date.now() + viewLasts(opened))
  useEffect(() => {
    const check = () => { if (Date.now() >= closesAt) end() }
    const timer = setTimeout(end, Math.max(0, closesAt - Date.now()))
    document.addEventListener('visibilitychange', check)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', check) }
  }, [closesAt, end])

  // Checked every 30 seconds while on screen, covered or not: an ending clears the page.
  useEffect(() => {
    const timer = setInterval(() => {
      if (Date.now() >= closesAt) { end(); return }
      const signal = aborts.current.signal
      api.view(viewId, signal).then(next => { if (!signal.aborted) setView(next) },
        (error: unknown) => { if (!signal.aborted && saysViewGone(error)) end() })
    }, CHECK_MS)
    return () => clearInterval(timer)
  }, [api, viewId, end, closesAt])

  // Covered after 5 minutes with no touch, key, pointer or scroll, by the clock: after a sleep, in which a timer waits, it is
  // covered as the page comes back into view, and the touch that wakes it doesn't count.
  useEffect(() => {
    if (covered) return
    let used = Date.now(), timer: ReturnType<typeof setTimeout> | undefined
    const wait = () => { clearTimeout(timer); timer = setTimeout(look, Math.max(0, used + IDLE_MS - Date.now())) }
    const look = () => { if (Date.now() - used >= IDLE_MS) setCovered(true); else wait() }
    const use = () => { if (Date.now() - used >= IDLE_MS) { setCovered(true); return } used = Date.now(); wait() }
    wait()
    const events = ['pointerdown', 'keydown', 'scroll', 'touchstart', 'wheel'] as const
    for (const name of events) window.addEventListener(name, use, { passive: true })
    document.addEventListener('visibilitychange', look)
    return () => {
      clearTimeout(timer)
      for (const name of events) window.removeEventListener(name, use)
      document.removeEventListener('visibilitychange', look)
    }
  }, [covered])
  useLayoutEffect(() => { (covered ? coverHeading : cardHeading).current?.focus() }, [covered])

  // Leaving the page clears it, at once and not at the browser's next turn: what the browser keeps for its Back then has nothing of the card.
  // Listening from the moment the card is drawn (a layout effect): no turn lies between in which it could be left.
  useLayoutEffect(() => {
    const leave = () => flushSync(end)
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [end])

  const close = <Button onClick={() => finish(() => onClose(viewId))}>Close</Button>

  if (covered) return <Shell><Panel heading="Still there?" headingRef={coverHeading}>
    <p className="m-0 text-sm text-ink-2">We covered the card because nothing happened for 5 minutes.</p>
    <Button variant="primary" onClick={() => setCovered(false)}>Show the card again</Button>
    {close}
  </Panel></Shell>

  return <CardShareView view={view} records={records} recordsFailed={recordsFailed} headingRef={cardHeading} close={close} />
}

// -------------------------------------------------------------------- stop --

/**
 * "Stop these emails", opened from the link in both card emails: /card/stop#<stopToken>. The stop token is its own secret
 * (a link id, a dot, 43 characters), never the card's, so it cannot open the card. Nothing is sent until the person
 * presses the button, so a mail scanner that loads the page stops nothing. The backend answers 204 for any well-formed
 * token, known or not; a genuine one blocks card emails to that address and ends the links sent to it, and the patient is
 * told it was stopped. It takes no security check.
 */
function StopForm({ api, stopToken, headingRef }: { api: CardReceiverApi; stopToken: string; headingRef: Ref<HTMLHeadingElement> }) {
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
      forgetCardLinkSecret()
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

function StopPage({ api: given }: LinkPageProps) {
  useDocumentTitle('Stop these emails · Health ID')
  const api = useMemo(() => given ?? browserCardReceiverApi(), [given])
  const links = useLinksRead()
  const [phase, setPhase] = useState<'checking' | 'dormant' | 'unreachable' | 'bad-link' | 'form'>('checking')
  const heading = useHeadingFocus(phase)
  useEffect(() => {
    if (links === 0) return
    const controller = new AbortController()
    setPhase('checking')
    api.availability(controller.signal).then(() => { if (!controller.signal.aborted) setPhase(isStopToken(cardLinkSecret() ?? '') ? 'form' : 'bad-link') }, (error: unknown) => {
      if (!controller.signal.aborted) setPhase(isHidApiError(error) && error.status === 404 ? 'dormant' : 'unreachable')
    })
    return () => controller.abort()
  }, [api, links])
  if (phase === 'dormant') return <SharedCardPage />
  return <Shell>{phase === 'checking' ? <p role="status" className="m-0 text-sm text-ink-3">Opening…</p>
    : phase === 'unreachable' ? <Panel heading="We couldn’t reach Health ID" headingRef={heading}><p className="m-0 text-sm text-ink-2">Check your connection, then open the link in your email again.</p></Panel>
    : phase === 'bad-link' ? <Panel heading="This link isn’t complete" headingRef={heading}><p className="m-0 text-sm text-ink-2">Open it again from your email.</p></Panel>
    : <StopForm key={links} api={api} stopToken={cardLinkSecret() ?? ''} headingRef={heading} />}</Shell>
}

// ----------------------------------------------------------------- privacy --

/**
 * /card/privacy: the short notice for the person a card is sent to, linked from the emails and the card page. How long
 * each part is kept and who handles it are the owner's answers. Like the pages beside it, it waits for the backend: where
 * availability answers 404 card links are not served, and it is the dormant page.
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
    api.availability(controller.signal).then(() => { if (!controller.signal.aborted) setPhase('notice') }, (error: unknown) => {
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

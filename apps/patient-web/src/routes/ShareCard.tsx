import { formatDateTime } from '@hid/ui/display'
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { ArrowLeft, ArrowRight, CircleCheck, Clock, Eye, Lock, Mail, TriangleAlert } from 'lucide-react'
import { Alert, Button, Card, Field, cx } from '../kasuwa/ui'
import { FormPage, PageState } from '../kasuwa/parts'
import { WORDS } from '../copy'
import { InputR } from './profileParts'
import { useSession } from '../session'
import { describedBy, useDocumentTitle, useStepFocus } from '../authSteps'
import { cardSharesEnabled } from '../cardSharesFlag'
import { PERSON_NAME, inviteEmailProblem } from '../shareRecords'
import {
  CARD_SHARE_DURATIONS, CARD_SHARE_SCOPES, anotherLiveLink, cardShareDurationLabel, cardShareLive, cardShareNeverSent, cardShareProblem,
  emailTypoSuggestion, useCardSharesServed, type CardShare, type CardShareCreated, type CardShareScope,
} from '../cardShares'
import { SignInAgainButton, needsRecentSignIn } from './RecentSignIn'
import { useCardShareList } from './SharedCardLinks'

/**
 * Send my card by email (step 8, hid-system 0182): /access/share/card. Offered only while the build's switch is on and
 * the backend serves card links (its list answers 200); otherwise it opens Access and sharing, as today.
 *
 * Who (the address, a private label, card only, chosen first, or card and records, 24 hours or 7 days), then Check and
 * send, which is the patient's consent: it says what is shared, how sensitive records can be, that records added while the
 * link is open are included, that the person can keep a copy of what they see, that anyone who can read that inbox can open
 * it, and that an earlier link to the same address ends once the new email is sent (until then it goes on working). Its
 * wording is versioned (CARD_SHARE_CONSENT_VERSION); the backend records the version by its own constant.
 * Email only: there is never a link to copy (owner answer 3).
 */
type Step = 'who' | 'check' | 'done'

/**
 * One key per attempt to send: kept only while the same send is tried again (after a failure, with the same body), so a
 * retry is answered as a replay and never makes a second link. It is forgotten after a send that worked and whenever the
 * patient goes back to the first step, so sending again, even to the same address, makes a new link that ends the old
 * one (owner answer 2; review F4).
 */
function useIdempotencyKey() {
  const held = useRef<{ body: string; key: string } | null>(null)
  const key = useCallback((body: unknown) => {
    const signature = JSON.stringify(body)
    if (held.current?.body !== signature) held.current = { body: signature, key: crypto.randomUUID() }
    return held.current.key
  }, [])
  const forget = useCallback(() => { held.current = null }, [])
  return { key, forget }
}

export function ShareCard() {
  useDocumentTitle('Send my card · Health ID')
  const links = useCardShareList()
  const served = useCardSharesServed()
  if (!cardSharesEnabled()) return <Navigate to="/access" replace />
  if (links.data === null && !links.loading && (!links.error || served === false)) return <Navigate to="/access" replace />
  return <FormPage title="Send my card" back={{ to: '/access', label: `Back to ${WORDS.accessPage}` }}>
    <PageState what="your shared links" loading={links.data === null && links.loading} error={links.data ? null : links.error} hasData={false} onRetry={() => void links.reload()} rows={2}>
      {links.data ? <SendFlow items={links.data.items} onSent={() => void links.reload()} /> : null}
    </PageState>
  </FormPage>
}

/**
 * The email the person gets (E5, hid-system 0182 card-link-emails.ts), as it will read: plain text, with addresses to open
 * and no button, and nothing about the patient (D1). The secret end of each address and the reference are made when the
 * link is sent; the patient sees the reference in their list.
 */
export function CardLinkEmailPreview({ to }: { to: string }) {
  const site = window.location.origin
  return <figure className="m-0 overflow-hidden rounded-2xl bg-surface ring-1 ring-line" aria-label={`Preview of the email ${to} receives`}>
    <div className="flex flex-col gap-0.5 border-b border-line bg-subtle px-4 py-3 text-[12px] text-ink-3">
      <p className="m-0"><span className="text-ink-2">From</span> Health ID</p>
      <p className="m-0 text-[13px] font-semibold text-ink">A Health ID card has been shared with you</p>
    </div>
    <div className="flex flex-col gap-3 bg-[#f5f7fa] px-4 py-5 text-[13px] [overflow-wrap:anywhere] text-ink-2 [&_p]:m-0">
      <p>Hello,</p>
      <p>Someone has shared their Health ID card with you. You can look at it, but you can’t change anything.</p>
      <p>To open it, go to:<br />{site}/card#…</p>
      <p>When you open it, we’ll email a 6-digit code to this address. You’ll need it to see the card. Anyone who opens this link can ask for a code, but the code only ever comes to this inbox.</p>
      <p>Reference: a short code like K7P2-QX9M. The person who shared it can see this reference, so you can check with them that it’s really from them.</p>
      <p>The link works until the time you choose (Lagos time), or until they end it. Please don’t forward this email.</p>
      <p>If you weren’t expecting this, you can ignore it. To stop getting these emails, go to:<br />{site}/card/stop#…</p>
      <p>How we use your email address: {site}/card/privacy</p>
    </div>
  </figure>
}

function SendFlow({ items, onSent }: { items: readonly CardShare[]; onSent: () => void }) {
  const { api } = useSession()
  const [step, setStep] = useState<Step>('who')
  const [email, setEmail] = useState('')
  const [label, setLabel] = useState('')
  const [scope, setScope] = useState<CardShareScope>('card')
  const [duration, setDuration] = useState<'24h' | '7d'>('24h')
  const [emailProblem, setEmailProblem] = useState<string | null>(null)
  const [labelProblem, setLabelProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The refusal is of an old sign-in: the alert then offers the way through.
  const [signInAgain, setSignInAgain] = useState(false)
  const [sent, setSent] = useState<(CardShareCreated & { email: string }) | null>(null)
  const stepFocus = useStepFocus()
  const errorFocus = useStepFocus()
  const fieldFocus = useStepFocus()
  const idempotency = useIdempotencyKey()
  const go = (next: Step) => {
    if (next === 'who') idempotency.forget()
    setStep(next); setError(null); setSignInAgain(false); stepFocus.focus()
  }
  // The first step's heading takes focus as the flow opens, as each later step's does.
  const { focus: focusStep } = stepFocus
  useEffect(() => { focusStep() }, [focusStep])
  const address = email.trim(), who = label.trim()
  const replaces = anotherLiveLink(items, address, '')

  const toCheck = (event: FormEvent) => {
    event.preventDefault()
    const badEmail = inviteEmailProblem(address) ? 'Enter an email address like name@example.com.' : null
    const badLabel = who && (who.length > 80 || !PERSON_NAME.test(who)) ? 'Use letters, spaces, apostrophes, dots or hyphens for who this is.' : null
    setEmailProblem(badEmail); setLabelProblem(badLabel)
    if (badEmail || badLabel) { fieldFocus.focus(); return }
    go('check')
  }

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const body = { email: address, ...(who ? { label: who } : {}), scope, duration }
    setBusy(true); setError(null); setSignInAgain(false)
    try {
      const answer = await api.createCardShare(body, idempotency.key(body))
      idempotency.forget()
      setSent({ ...answer, email: address })
      onSent()
      go('done')
    } catch (cause) {
      setError(cardShareProblem(cause, 'Your card could not be sent. Please try again.'))
      setSignInAgain(needsRecentSignIn(cause))
      errorFocus.focus()
    } finally { setBusy(false) }
  }

  const startAgain = () => { setSent(null); setEmail(''); setLabel(''); setScope('card'); setDuration('24h'); go('who') }

  const heading = (text: string, hint?: ReactNode) => <div className="flex flex-col gap-1">
    <h2 ref={stepFocus.target} tabIndex={-1} className="m-0 text-title-2 text-ink outline-none">{text}</h2>
    {hint && <p className="m-0 text-[13px] text-ink-3">{hint}</p>}
  </div>
  const alert = error && <div className="flex flex-col items-start gap-2">
    <div ref={errorFocus.target} tabIndex={-1} className="w-full outline-none"><Alert intent="error" size="sm">{error}</Alert></div>
    {signInAgain && <SignInAgainButton back="/access/share/card" />}
  </div>
  const frame = (name: string, body: ReactNode, footer: ReactNode) => <Card key={name} as="div" className="overflow-visible!">
    <div className="flex flex-col gap-5 p-5">{body}</div>
    <div data-form-actions="" className="flex flex-col gap-2 rounded-b-xl border-t border-line bg-surface px-5 py-3.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end [&>*]:w-full sm:[&>*]:w-auto max-sm:sticky max-sm:bottom-[calc(64px+env(safe-area-inset-bottom))] max-sm:z-[var(--z-sticky)] max-sm:[:root:has(.hid-chat-launcher)_&]:pr-[60px]">{footer}</div>
  </Card>

  if (step === 'who') return frame('who', <form id="card-who" noValidate onSubmit={toCheck} className="flex flex-col gap-5">
    {heading('Send your card by email', 'For a doctor, a relative, a friend: anyone with an email address. They don’t need a Health ID.')}
    <Field label="Their email address" htmlFor="card-email" hintId="card-email-hint"
      hint="We’ll email them a link. To open it, they need a code we send to this address. Check it carefully."
      errorId="card-email-problem" error={emailProblem ?? undefined}>
      <InputR id="card-email" ref={emailProblem || !labelProblem ? fieldFocus.target : undefined} type="email" value={email} maxLength={254} autoComplete="off"
        aria-invalid={emailProblem ? true : undefined} aria-describedby={describedBy('card-email-hint', emailProblem && 'card-email-problem')}
        onChange={event => setEmail(event.target.value)} />
    </Field>
    <Field label="Who is this?" optional htmlFor="card-label" hintId="card-label-hint" hint="Only you see this. It isn’t put in any email."
      errorId="card-label-problem" error={labelProblem ?? undefined}>
      <InputR id="card-label" ref={labelProblem && !emailProblem ? fieldFocus.target : undefined} value={label} maxLength={80} autoComplete="off"
        aria-invalid={labelProblem ? true : undefined} aria-describedby={describedBy('card-label-hint', labelProblem && 'card-label-problem')}
        onChange={event => setLabel(event.target.value)} />
    </Field>
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-2 p-0 text-[13px] font-medium text-ink-2">What they’ll see</legend>
      {CARD_SHARE_SCOPES.map(option => { const on = scope === option.value
        return <label key={option.value} className={cx(TILE, on ? TILE_ON : TILE_OFF)}>
          <input type="radio" name="card-scope" value={option.value} checked={on} onChange={() => setScope(option.value)} className="mt-1 shrink-0" />
          <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink">{option.label}</span>
            <span className="block text-[13px] text-ink-3">{option.description}</span></span>
        </label> })}
    </fieldset>
    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-2 p-0 text-[13px] font-medium text-ink-2">How long</legend>
      <div className="grid grid-cols-2 gap-1.5 rounded-2xl bg-tray p-1.5">
        {CARD_SHARE_DURATIONS.map(option => { const on = duration === option.value
          return <label key={option.value} className={cx('flex min-h-11 cursor-pointer items-center justify-center rounded-xl px-2 py-2 text-center text-[13px] font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand',
            on ? 'bg-surface text-brand-ink shadow-[var(--shadow-xs)] ring-[1.5px] ring-brand' : 'text-ink-2 hover:bg-surface/70')}>
            <input type="radio" name="card-duration" value={option.value} checked={on} onChange={() => setDuration(option.value)} className="sr-only" />
            {option.label}
          </label> })}
      </div>
    </fieldset>
    <p className="m-0 flex gap-2 text-[13px] text-ink-3"><Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />Read only. They can’t change anything.</p>
  </form>, <><Button to="/access" variant="ghost">Cancel</Button>
    <Button type="submit" form="card-who" variant="primary" iconRight={ArrowRight}>Continue</Button></>)

  if (step === 'check') {
    const typo = emailTypoSuggestion(address)
    return frame('check', <form id="card-check" onSubmit={event => void send(event)} className="flex flex-col gap-5">
      {heading('Check and send')}
      <div className="flex flex-col gap-1 rounded-xl p-4 ring-1 ring-line">
        <span className="text-[12px] text-ink-3">Sending to</span>
        <p className="m-0 text-title-2 [overflow-wrap:anywhere] text-ink">{address}</p>
        {who && <span className="text-[13px] text-ink-3">{who} (only you see this)</span>}
        {typo && <p className="m-0 mt-1 flex gap-2 text-[13px] text-warn-ink"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />Did you mean {typo}? Check the address before you send.</p>}
      </div>
      <dl className="m-0 divide-y divide-line rounded-xl ring-1 ring-line">
        <div className="flex items-start gap-3 px-4 py-3"><Eye className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden /><div className="min-w-0 flex-1"><dt className="text-[12px] text-ink-3">What they’ll see</dt>
          <dd className="m-0 text-sm text-ink">{scope === 'card'
            ? 'They’ll see your Health ID card: your name, Health ID, blood group, genotype and allergies. Not your records.'
            : 'They’ll see your Health ID card, your visits, signed notes, older records, the health information you entered and the records you added.'}</dd>
          {scope === 'card' ? <dd className="m-0 mt-1 text-[13px] text-warn-ink">They’ll see your allergies exactly as you wrote them.</dd> : <>
            <dd className="m-0 mt-1 text-[13px] text-warn-ink">They’ll also see anything added to your record until the link ends.</dd>
            <dd className="m-0 mt-1 text-[13px] text-warn-ink">This can include sensitive things, such as HIV, pregnancy or mental health, in notes, scanned papers, file names, clinic names, and your conditions and medicines.</dd></>}</div></div>
        <div className="flex items-start gap-3 px-4 py-3"><Clock className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden /><div className="min-w-0 flex-1"><dt className="text-[12px] text-ink-3">How long</dt>
          <dd className="m-0 text-sm font-medium text-ink">{cardShareDurationLabel(duration)}</dd></div></div>
      </dl>
      {replaces && <p className="m-0 text-[13px] font-medium text-ink">Once this email is sent, the link you sent to this address before ends.</p>}
      <p className="m-0 text-[13px] text-ink-2">They can’t change anything, but they can save, print or screenshot what they see. Ending the link stops new views; it can’t take back what they’ve already seen. Anyone who can read that inbox can open your card.</p>
      <p className="m-0 flex gap-2 text-[13px] text-ink-3"><Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />Each time it’s opened, you’ll be told.</p>
      <details className="group rounded-xl ring-1 ring-line">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-[13px] font-semibold text-brand-ink [&::-webkit-details-marker]:hidden">
          <Mail className="size-4" aria-hidden />See the email they get</summary>
        <div className="border-t border-line p-3"><CardLinkEmailPreview to={address} /></div>
      </details>
      <a href={scope === 'card' ? '/card/preview?show=card' : '/card/preview'} className="text-[13px] font-semibold text-brand-ink">See what they’ll see</a>
      {alert}
    </form>, <><Button disabled={busy} onClick={() => go('who')} icon={ArrowLeft}>Back</Button>
      <Button type="submit" form="card-check" variant="primary" icon={Mail} loading={busy} disabled={busy}>{busy ? 'Sending…' : 'Send my card'}</Button></>)
  }

  // An earlier link to the same address goes on working until a new email is accepted: said whenever this one's wasn't.
  const stillWorks = sent && anotherLiveLink(items, sent.email, sent.share.id)
    ? <p className="m-0 text-[13px] font-medium text-ink">The link you sent before still works. You can end it in your shared links.</p> : null
  // An email to the patient about it goes only to a verified address, so none is promised here.
  const recorded = <p className="m-0 text-[13px] text-ink-3">Every card link sent from your account is in your shared links and in Activity.</p>

  // Never emailed (hid-system 0182: the address is blocked or past its daily limit, and it is not said which): nobody has
  // the link, so nothing here says it was sent, works or replaced another.
  if (step === 'done' && sent && cardShareNeverSent(sent.share)) return frame('done', <div className="flex flex-col items-center gap-3 py-4 text-center">
    <span className="inline-flex size-14 items-center justify-center rounded-full bg-warn-soft text-warn-ink"><TriangleAlert className="size-7" aria-hidden /></span>
    {heading('Your card wasn’t sent')}
    <p className="m-0 max-w-md text-sm [overflow-wrap:anywhere] text-ink-2">We couldn’t email {sent.email}, so nobody can open this link. Check the address, use a different one, or try again tomorrow.</p>
    {stillWorks}
    {recorded}
  </div>, <><Button to="/access?tab=granted">See your shared links</Button>
    <Button variant="primary" onClick={startAgain}>Try another address</Button></>)

  if (step === 'done' && sent) {
    // A send already made can have ended since, and whether an email arrived can be unknown still.
    const over = !cardShareLive(sent.share), unknown = !over && sent.delivery !== 'sent'
    const works = `It works until ${formatDateTime(sent.share.expiresAt)}, or until you end it.`
    return frame('done', <div className="flex flex-col items-center gap-3 py-4 text-center">
      {unknown ? <span className="inline-flex size-14 items-center justify-center rounded-full bg-warn-soft text-warn-ink"><TriangleAlert className="size-7" aria-hidden /></span>
        : <span className="inline-flex size-14 items-center justify-center rounded-full bg-success-soft text-success-ink"><CircleCheck className="size-7" aria-hidden /></span>}
      {unknown ? heading('We don’t know yet if the email arrived') : heading(sent.replayed ? 'Your card was already sent' : 'Your card link is on its way')}
      <p className="m-0 max-w-md text-sm [overflow-wrap:anywhere] text-ink-2">{unknown ? `We tried to send your card link to ${sent.email}. ${works} You’ll be told each time it’s opened.`
        : over ? `We’d already sent this link to ${sent.email}, and it has ended since. Nothing new was sent.`
        : sent.replayed ? `We’d already sent this link to ${sent.email}. Nothing new was sent. ${works}`
        : `Your card link is on its way to ${sent.email}. ${works} You’ll be told each time it’s opened.`}</p>
      {sent.replacedId && <p className="m-0 text-[13px] text-ink-3">The link you sent to this address before has ended.</p>}
      {unknown && stillWorks}
      {recorded}
      <p className="m-0 text-[13px] text-ink-3">Reference {sent.share.reference}. They see it in the email too.</p>
    </div>, <><Button onClick={startAgain}>Send to someone else</Button>
      <Button to="/access?tab=granted" variant="primary">See your shared links</Button></>)
  }

  return frame('lost', null, <Button onClick={startAgain}>Start again</Button>)
}

const TILE = 'flex cursor-pointer items-start gap-3 rounded-xl p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand'
const TILE_ON = 'bg-brand-soft ring-[1.5px] ring-brand'
const TILE_OFF = 'bg-surface ring-1 ring-line hover:bg-subtle'

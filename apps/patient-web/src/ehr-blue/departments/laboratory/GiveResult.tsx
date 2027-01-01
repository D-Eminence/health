import { formatPhone, formatTime } from '@hid/ui/display'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Download, MessageSquare, Share2 } from 'lucide-react'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Button, Card, CardHeader, cx } from '../../../kasuwa/ui'
import { canSharePdf, canShareWords, paperFile, shareFile, shareWords, type ShareOutcome } from '../../../print/sharePaper'
import { CRITICAL_ON_PAPER, onPaperOnly } from './asFile'
import { LAB_RESULT_PAPER, type SlipLine } from './labPrint'
import { normalizePhone } from '../pharmacy/walkIn'
import type { LabPerson } from './stage'

/*
 * Giving a walk-in's released result from this device (laboratory/results/:id): the result as a PDF, made on the device and
 * shared from its own list of apps or saved on it, and words that say it is ready. Health ID sends nothing, makes no link,
 * and keeps no record of who got it.
 */

/** How long a file waits for the second press, where the device asks for one. After that, and after any other answer, the result is read again. */
const READY_MS = 60_000
const SHARE_WORD = 'Share the file'
const SAVE_WORD = 'Save as PDF'
const TELL_WORD = 'Tell the patient it’s ready'

const sharedAt = () => `The share list was opened at ${formatTime(Date.now())}. Finish sending it in the app you picked. Health ID can’t see whether it was sent.`
const NOT_SHARED: Readonly<Record<Exclude<ShareOutcome, 'shared' | 'saved'>, string>> = {
  closed: `Nothing was shared. Press ${SHARE_WORD} to try again.`,
  open: 'The list of apps is open already.',
  'press-again': `The file is ready. Press ${SHARE_WORD} again.`,
}

/** One thing to tick before the file leaves. Nothing is ticked beforehand. */
function Tick({ id, on, onTick, describedBy, children }: {
  readonly id: string; readonly on: boolean; readonly onTick: (on: boolean) => void; readonly describedBy?: string; readonly children: ReactNode
}) {
  return <label htmlFor={id} className={cx('flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ring-1 ring-inset transition-colors',
    on ? 'bg-success-soft ring-success/40' : 'bg-surface ring-line-strong hover:bg-subtle')}>
    <input id={id} type="checkbox" checked={on} aria-describedby={describedBy} onChange={event => onTick(event.target.checked)}
      className="m-0 size-6 shrink-0 cursor-pointer accent-[var(--color-success)]" />
    <span className="min-w-0 text-[15px] text-ink [overflow-wrap:anywhere]">{children}</span>
  </label>
}

// On the page from the start, as an empty line read by nobody: a screen reader says what comes into it.
const Said = ({ children }: { readonly children: string }) => <div role="status" className={children ? undefined : 'sr-only'}>{children
  ? <p className="m-0 text-[14px] font-medium text-ink">{children}</p> : null}</div>

/**
 * "Give the result", for a result that may be given out. `readAgain` reads it once more before a file is made, and says on the
 * page what changed: the file is made only where it answers true. `slip` is the paper the file is made from. `changed`: the page
 * shows something else than when the sheet was opened, so the sheet is closed and the page says it.
 */
export function GiveResult({ laboratory, person, ageYears, requestNumber, fileNumber, lines, released, subject, slip, readAgain, changed }: {
  readonly laboratory: string; readonly person: LabPerson; readonly ageYears: number
  /** The number on the patient's own slip, and the one on the result: the file is named by that. */
  readonly requestNumber: string; readonly fileNumber: string
  readonly lines: readonly SlipLine[]
  /** When they were released, as the paper says it. */
  readonly released: string
  /** Who the result is about, for the sheet. */
  readonly subject: ReactNode
  readonly slip: ReactNode
  readonly readAgain: (button: string) => Promise<boolean>
  readonly changed: (button: string) => void
}) {
  const id = useId()
  const [canShare] = useState(() => canSharePdf())
  const [canTell] = useState(canShareWords)
  const [asking, setAsking] = useState(false)
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [readBack, setReadBack] = useState(false)
  const [missing, setMissing] = useState<'' | 'two' | 'back'>('')
  const [busy, setBusy] = useState(false)
  const [notShared, setNotShared] = useState('')
  const [said, setSaid] = useState('')
  const [told, setTold] = useState('')
  const paper = useRef<HTMLDivElement>(null)
  /** The file that waits for the second press. */
  const made = useRef<{ file: File; at: number } | null>(null)
  /** What came of a press, in the sheet: brought into view and given the focus, as its button was off meanwhile and lost it. */
  const answer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (notShared) { answer.current?.scrollIntoView?.({ block: 'nearest' }); answer.current?.focus({ preventScroll: true }) } }, [notShared])
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  /** What the page shows of the result and the person, now and when the sheet was opened; and which opening it is. */
  const shown = JSON.stringify([lines, released, person, ageYears, requestNumber, fileNumber])
  const now = useRef(shown)
  const asked = useRef({ of: '', turn: 0 })
  useLayoutEffect(() => { now.current = shown })
  useEffect(() => {
    // Another read of the page (Print's, one that came late) brought something else under the open sheet: nobody has checked that.
    if (!asking || asked.current.of === shown) return
    made.current = null; setAsking(false); setBusy(false)
    asked.current = { of: '', turn: asked.current.turn + 1 }
    changed(button)
  })

  const button = canShare ? SHARE_WORD : SAVE_WORD
  const phone = formatPhone(person.phone)
  const words = `Your result from ${laboratory} is ready. Please come with your slip.`
  const whatsapp = /^\+\d{10,15}$/.test(normalizePhone(person.phone ?? '')) ? normalizePhone(person.phone!).slice(1) : null
  const onPaper = onPaperOnly(ageYears, lines)
  const checks = [
    { key: 'name', text: `Name: ${person.name}` }, { key: 'age', text: `Age: ${person.age ?? 'not known'}` },
    ...(phone ? [{ key: 'phone', text: `Phone: ${phone}` }] : []), ...(requestNumber ? [{ key: 'number', text: `Request number: ${requestNumber}` }] : []),
  ]

  function ask() {
    setChecked(new Set()); setReadBack(false); setMissing(''); setNotShared(''); setSaid(''); setAsking(true)
    made.current = null
    asked.current = { of: shown, turn: asked.current.turn + 1 }
  }
  function close() { made.current = null; asked.current = { of: '', turn: asked.current.turn + 1 }; setAsking(false); setBusy(false) }

  async function share() {
    if (busy) return
    const lacks = checked.size < 2 ? 'two' : readBack ? '' : 'back'
    setMissing(lacks); setNotShared('')
    if (lacks) { document.getElementById(lacks === 'two' ? `${id}-${checks.find(({ key }) => !checked.has(key))!.key}` : `${id}-back`)?.focus(); return }
    const root = paper.current
    const { of, turn } = asked.current
    /** This sheet is still the one that asked, over the same result. */
    const mine = () => !gone.current && asked.current.turn === turn && now.current === of
    if (!root || onPaper || !mine()) return
    const ready = made.current && Date.now() - made.current.at < READY_MS ? made.current.file : null
    made.current = null
    let file = ready
    if (!file) {
      setBusy(true)
      const asShown = await readAgain(button)
      if (!mine()) return
      if (!asShown) { close(); return }
      file = await paperFile(root, LAB_RESULT_PAPER, `Result-${fileNumber.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`).catch(() => null)
      if (!mine()) return
      setBusy(false)
      if (!file) { setNotShared(`The file could not be made. Check your internet and press ${button} again, or print the result.`); return }
    }
    // Not busy while the device's own list is open: a list that never answers would keep the sheet with it.
    const outcome = await shareFile(file, ready !== null)
    if (gone.current) return
    const left = outcome === 'shared' || outcome === 'saved'
    if (!left) {
      if (!mine()) return
      if (outcome === 'press-again') made.current = { file, at: Date.now() }
      setNotShared(NOT_SHARED[outcome])
      return
    }
    if (mine()) close()
    setSaid(outcome === 'shared' ? sharedAt()
      : 'Look for the file in the Downloads on this device. To send it, attach it in WhatsApp or Gmail. Delete it from this device once it is sent.')
  }

  async function tell() {
    setTold('')
    const outcome = await shareWords(words)
    if (gone.current) return
    setTold(outcome === 'shared' ? sharedAt() : outcome === 'open' ? NOT_SHARED.open : `Nothing was shared. Press ${TELL_WORD} to try again.`)
  }

  const check = (key: string, on: boolean) => {
    setMissing('')
    setChecked(current => { const next = new Set(current); if (on) next.add(key); else next.delete(key); return next })
  }
  // Beside what it is about, as the sheet can be longer than a phone's screen; read out with the box that gets the focus.
  const lacking = (what: 'two' | 'back', words: string) => missing === what ? <p id={`${id}-missing`} className="m-0 text-[14px] font-medium text-danger-ink">{words}</p> : null

  return <Card>
    <CardHeader as="h2" title="Give the result" description="From this device. Health ID sends nothing." />
    <div className="flex flex-col gap-4 p-5">
      <div className="flex flex-col items-start gap-2">
        <h3 className="m-0 text-[15px] font-semibold text-ink">As a file</h3>
        {onPaper ? <p className="m-0 text-[15px] font-medium text-ink">{onPaper}{onPaper === CRITICAL_ON_PAPER && phone ? ` Their number: ${phone}.` : ''}</p>
          : <Button icon={canShare ? Share2 : Download} onClick={ask}>{button}</Button>}
        <Said>{said}</Said>
      </div>
      {onPaper === CRITICAL_ON_PAPER ? null : <div className="flex flex-col items-start gap-2 border-t border-line pt-4">
        <h3 className="m-0 text-[15px] font-semibold text-ink">{TELL_WORD}</h3>
        <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">“{words}”</p>
        {phone ? <p className="m-0 text-[14px] text-ink-2">For <span className="font-medium text-ink tabular">{phone}</span></p>
          : <p className="m-0 text-[14px] text-ink-2">There is no phone number on this request.</p>}
        {!phone ? null : canTell ? <Button icon={MessageSquare} onClick={() => void tell()}>{TELL_WORD}</Button>
          : whatsapp ? <Button icon={MessageSquare} href={`https://wa.me/${whatsapp}?text=${encodeURIComponent(words)}`}
            onClick={() => setTold(`WhatsApp was opened at ${formatTime(Date.now())}. Press Send there.`)}>Open WhatsApp</Button> : null}
        <Said>{told}</Said>
      </div>}
    </div>
    {asking ? <div ref={paper} data-lab-print="slip" aria-hidden="true" className="hidden print:block">{slip}</div> : null}
    <ConfirmSheet open={asking} onClose={close} title={canShare ? 'Share this result' : 'Save this result'} subject={subject} busy={busy} confirmLabel={busy ? 'Making the file…' : button}
      effect="The file is a PDF of this result, with their name on it. Anyone who has the file can read it, and it can’t be taken back."
      undo="Health ID keeps no record of who got the file." onConfirm={() => void share()}>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-[15px] font-semibold text-ink">Ask them, and check two things</legend>
        {lacking('two', 'Check two things first.')}
        {checks.map(({ key, text }) => <Tick key={key} id={`${id}-${key}`} on={checked.has(key)} describedBy={missing === 'two' ? `${id}-missing` : undefined}
          onTick={on => check(key, on)}>{text}</Tick>)}
      </fieldset>
      <div className="flex flex-col gap-2">
        <p className="m-0 text-[15px] text-ink">{phone
          ? <>Send it to <span className="font-semibold tabular">{phone}</span>, the number on the request. If they aren’t here, send it to no other number: ask them to come.</>
          : 'There is no phone number on this request. Share the file only while they are here.'}</p>
        {lacking('back', 'Read it back to them first.')}
        <Tick id={`${id}-back`} on={readBack} describedBy={missing === 'back' ? `${id}-missing` : undefined} onTick={on => { setMissing(''); setReadBack(on) }}>
          {phone ? 'I read the name and the number back to them' : 'I read the name back to them'}</Tick>
      </div>
      <div ref={answer} role="alert" tabIndex={-1} className="outline-none empty:hidden">{notShared ? <p className="m-0 text-[14px] font-medium text-danger-ink">{notShared}</p> : null}</div>
    </ConfirmSheet>
  </Card>
}

import { formatPhone, formatTime } from '@hid/ui/display'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Download, MessageSquare, Share2 } from 'lucide-react'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Button, Card, CardHeader, cx } from '../../../kasuwa/ui'
import { canSharePdf, canShareWords, paperFile, shareFile, shareWords, type ShareOutcome } from '../../../print/sharePaper'
import { LAB_RESULT_PAPER, type SlipLine } from './labPrint'
import { normalizePhone } from './labText'
import type { LabPerson } from './stage'

/*
 * Giving a walk-in's released result from this device (laboratory/results/:id): the result as a PDF, made on the device and
 * shared from its own list of apps or saved on it, and words that say it is ready. Health ID sends nothing, makes no link,
 * and keeps no record of who got it.
 */

/**
 * The tests whose result may leave as a file, by each name a laboratory writes. Every other one goes on paper, handed over in
 * private: a file can be read by anyone who has it, and a test this list doesn't know may be one to talk about first.
 */
const AS_FILE = new Set(['full blood count', 'fbc', 'cbc', 'complete blood count', 'packed cell volume', 'pcv', 'haematocrit', 'hematocrit', 'hct',
  'haemoglobin', 'hemoglobin', 'hb', 'white cell count', 'white blood cell count', 'wbc', 'platelet count', 'platelets', 'esr', 'erythrocyte sedimentation rate',
  'malaria parasite test', 'malaria parasite', 'malaria parasites', 'malaria test', 'malaria rapid test', 'malaria rapid diagnostic test', 'malaria rdt', 'mrdt', 'mp',
  'fasting blood sugar', 'fbs', 'fasting blood glucose', 'fbg', 'fasting plasma glucose', 'random blood sugar', 'rbs', 'random blood glucose', 'rbg', 'blood sugar', 'blood glucose',
  '2 hour postprandial blood sugar', '2hpp', 'hba1c', 'glycated haemoglobin', 'urinalysis', 'urine dipstick', 'electrolytes', 'serum electrolytes', 'urea', 'serum urea',
  'creatinine', 'serum creatinine', 'eucr', 'e/u/cr', 'liver function test', 'liver function tests', 'lft', 'lipid profile', 'fasting lipid profile', 'uric acid', 'serum uric acid',
  'widal test', 'widal'])
/** Words in a result typed as text that keep it on paper, whatever the test is called. */
const PRIVATE_WORDS = /\b(?:hiv|aids|rvs|rvd|retro ?vir\w*|hepatitis|hbs ?ag|hbv|hcv|syphil\w*|vdrl|gonorr\w*|chlamyd\w*|pregnan\w*|hcg|upt|genotyp\w*|sickl\w*|psa|cancer|carcinoma|malignan\w*|leuka?emi\w*)\b/i

/** "Full blood count (FBC)", "FBC and malaria parasite test": each name in it has to be on the list. */
function mayBeFile(test: string): boolean {
  const whole = test.trim().toLowerCase().replace(/\s+/g, ' ')
  if (AS_FILE.has(whole)) return true
  const names = whole.split(/[()[\],+&/]|\band\b/).map(name => name.trim()).filter(Boolean)
  return names.length > 0 && names.every(name => AS_FILE.has(name))
}

export const CRITICAL_ON_PAPER = 'Needs a doctor now: on paper, and call the patient.'
export const CHILD_ON_PAPER = 'Under 18: on paper only. Hand it to their parent or guardian, in private.'
export const PRIVATE_ON_PAPER = 'On paper only. Hand it to the patient, in private.'

/** Why these results don't leave as a file, in the words the page says it with; null where they may. */
export function onPaperOnly(ageYears: number, lines: readonly SlipLine[]): string | null {
  if (lines.some(line => line.flag === 'critical_candidate')) return CRITICAL_ON_PAPER
  if (!(ageYears >= 18)) return CHILD_ON_PAPER
  return lines.every(line => mayBeFile(line.test) && !PRIVATE_WORDS.test(`${line.value} ${line.range ?? ''}`)) ? null : PRIVATE_ON_PAPER
}

/** How long a file that is ready is shared without reading the result again: the second press, where the device asks for one. */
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

const Said = ({ children }: { readonly children: string }) => <div role="status" className="empty:hidden">{children
  ? <p className="m-0 text-[14px] font-medium text-ink">{children}</p> : null}</div>

/**
 * "Give the result", for a result that may be given out. `readAgain` reads it once more before a file is made, and says on the
 * page what changed: the file is made only where it answers true. `slip` is the paper the file is made from.
 */
export function GiveResult({ laboratory, person, ageYears, requestNumber, fileNumber, lines, subject, slip, readAgain }: {
  readonly laboratory: string; readonly person: LabPerson; readonly ageYears: number
  /** The number on the patient's own slip, and the one on the result: the file is named by that. */
  readonly requestNumber: string; readonly fileNumber: string
  readonly lines: readonly SlipLine[]
  /** Who the result is about, for the sheet. */
  readonly subject: ReactNode
  readonly slip: ReactNode
  readonly readAgain: (button: string) => Promise<boolean>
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
  /** The file made last, and the words of the paper it is of. It is dropped once it was shared or saved, or the sheet is closed. */
  const made = useRef<{ of: string; file: File; at: number } | null>(null)
  /** What came of a press, in the sheet: brought into view, as it can be longer than a phone's screen. */
  const answer = useRef<HTMLDivElement>(null)
  useEffect(() => { if (notShared) answer.current?.scrollIntoView?.({ block: 'nearest' }) }, [notShared])
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])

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
  }
  function close() { made.current = null; setAsking(false) }

  async function share() {
    if (busy) return
    const lacks = checked.size < 2 ? 'two' : readBack ? '' : 'back'
    setMissing(lacks); setNotShared('')
    if (lacks) { document.getElementById(lacks === 'two' ? `${id}-name` : `${id}-back`)?.focus(); return }
    const root = paper.current
    if (!root) return
    const of = root.textContent ?? ''
    const ready = made.current?.of === of && Date.now() - made.current.at < READY_MS ? made.current.file : null
    let file = ready
    setBusy(true)
    if (!file) {
      const asShown = await readAgain(button)
      if (gone.current) return
      if (!asShown) { setBusy(false); close(); return }
      file = await paperFile(root, LAB_RESULT_PAPER, `Result-${fileNumber.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`).catch(() => null)
      if (gone.current) return
      if (!file) { setBusy(false); setNotShared(`The file could not be made. Check your internet and press ${button} again, or print the result.`); return }
      made.current = { of, file, at: Date.now() }
    }
    const outcome = await shareFile(file, ready !== null)
    if (gone.current) return
    setBusy(false)
    if (outcome !== 'shared' && outcome !== 'saved') { setNotShared(NOT_SHARED[outcome]); return }
    close()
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
      <div ref={answer} role="alert" className="empty:hidden">{notShared ? <p className="m-0 text-[14px] font-medium text-danger-ink">{notShared}</p> : null}</div>
    </ConfirmSheet>
  </Card>
}

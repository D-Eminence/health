import { formatPhone, formatTime } from '@hid/ui/display'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Download, MessageSquare, Phone, Printer, RotateCcw, Share2, Wallet } from 'lucide-react'
import { Segmented } from '../../../kasuwa/interactive'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader } from '../../../kasuwa/ui'
import type { PrintJob } from '../../../print/printPaper'
import { canSharePdf, canShareWords, paperFile, shareFile, shareWords, type ShareOutcome } from '../../../print/sharePaper'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { type HandedOver, type HandOverContent, type HandOverForm, type HandOverInput, type WalkInRequest, type WalkInRequestTest, type WalkInRow } from '../../../staff/labWalkIns'
import { isLostAnswer, type CommerceResult, type WorkItemBill } from '../commerce/api'
import { naira } from '../commerce/money'
import { usePointOfCareOpen } from '../commerce/served'
import { reasonOf } from '../commerce/stillUnsure'
import { TakePayment } from '../commerce/TakePayment'
import { counterTakesPayment } from '../pharmacy/pocFields'
import { usePaymentSettings } from '../pharmacy/pointOfCare'
import { normalizePhone } from '../pharmacy/walkIn'
import { forThemAlone, onPaperOnly, PRIVATE_ON_PAPER } from './asFile'
import { callAddress, callNext, callWord } from './calls'
import { ABOUT_THE_RESULT, askedFor, EMPTY, GOES_BACK, HAND_OVER_WORDS, handOverOf, missingIn, needsDoctor, NOT_NOW, whyNot, type Box, type Draft, type Goes, type Receiver } from './handOver'
import { HandOverPaper } from './handOverPaper'
import { isAgain, leftText, type Press, type Tries } from './handOverTries'
import { LAB_RESULT_PAPER, usePrint, type SlipLine } from './labPrint'
import { requestBanner } from './LabRequest'
import { Refused } from './Refused'
import { wholeYears } from './stage'
import { Choose, Tick } from './Tick'
import { walkInAnswer } from './walkInAnswer'
import { owed } from './walkInRequest'
import { callText } from './walkInRow'

/*
 * Giving a walk-in's released result out (laboratory/results/:id), on paper or as a file from this device. The server writes down
 * who takes it before anything is printed or made, and the paper is drawn from its answer alone. Health ID itself sends nothing.
 */

/** How long a file waits for the second press, where the device asks for one. After that it is asked for again, with the same key. */
const READY_MS = 60_000
/** A file that isn't made by then isn't coming, and the sheet can't be closed while it waits. */
const MAKING_MS = 30_000
const PRINT_WORD = 'Print and hand over'
const SHARE_WORD = 'Share the file'
const SAVE_WORD = 'Save as PDF'
const TELL_WORD = 'Tell the patient it’s ready'

const sharedAt = () => `The share list was opened at ${formatTime(Date.now())}. Finish sending it in the app you picked. Health ID can’t see whether it was sent.`
const NOT_SHARED: Readonly<Record<Exclude<ShareOutcome, 'shared' | 'saved'>, string>> = {
  closed: `Nothing was shared. Press ${SHARE_WORD} to try again.`,
  open: 'The list of apps is open already.',
  'press-again': `The file is ready. Press ${SHARE_WORD} again.`,
}

// On the page from the start, as an empty line read by nobody: a screen reader says what comes into it.
export const Said = ({ children }: { readonly children: string }) => <div role="status" className={children ? undefined : 'sr-only'}>{children
  ? <p className="m-0 text-[14px] font-medium text-ink">{children}</p> : null}</div>

/** What is asked of somebody says nothing of somebody else, nor of the same one on the phone. */
const NOT_ASKED: Partial<Draft> = { checked: new Set(), talked: false, readBack: false }
const CHANGED = 'This was changed a moment ago. Check it all again.'

const plain = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()
/** Whether the server's answer is about the person the page shows: the request can be corrected after the page read it. */
const isOfThem = ({ person }: HandOverContent, { name, dateOfBirth }: WalkInRequest['details']) => plain(person.name) === plain(name)
  && (!person.dateOfBirth || !dateOfBirth || person.dateOfBirth.slice(0, 10) === dateOfBirth.slice(0, 10))
/** The result as a PDF, named by the request's number alone; null where it can't be made, or doesn't come. */
async function fileOf(paper: Element, number: string): Promise<File | null> {
  let timer: number | undefined
  const file = await Promise.race([paperFile(paper, LAB_RESULT_PAPER, `Result-${number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`).catch(() => null),
    new Promise<null>(none => { timer = window.setTimeout(() => none(null), MAKING_MS) })])
  window.clearTimeout(timer)
  return file
}

/**
 * "Give the result", for a walk-in's result that may be given out on paper. `results`: the versions the page shows, `lines` the
 * same as they read. `tries`: what was pressed for it before, also if this card was gone since. `onRefused`: it can't be given out after all, so the page reads it again and says why; null once they begin again.
 */
export function GiveResult({ facilityId, laboratory, row, request, test, permissions, results, lines, tries, onReread, onRefused }: {
  readonly facilityId: string; readonly laboratory: string
  readonly row: WalkInRow; readonly request: WalkInRequest; readonly test: WalkInRequestTest
  readonly permissions: readonly string[]
  readonly results: HandOverInput['results']; readonly lines: readonly SlipLine[]; readonly tries: Tries
  readonly onReread: () => void
  readonly onRefused: (notice: { readonly title: string; readonly text: string } | null) => void
}) {
  const id = useId()
  const { details } = request
  const [canShare] = useState(() => canSharePdf())
  const { print, start, quiet, notPrinted, area } = usePrint()
  const focus = useFocusById()
  const [asking, setAsking] = useState<HandOverForm | null>(null)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  /** The server asked for the private talk, where the request didn't say it was needed: then the page asks for it each time. */
  const [talkAsked, setTalkAsked] = useState(false)
  const [problem, setProblem] = useState<{ readonly box: Box; readonly text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  /** The press nobody knows the fate of: the sheet stays as it was sent, and pressed again it sends the same. */
  const [doubt, setDoubt] = useState<Press | null>(null)
  /** The sheet opened with its words. They get the focus after the sheet has, so that it goes back to the button as the sheet closes. */
  const [opening, setOpening] = useState(false)
  const [refused, setRefused] = useState('')
  const [said, setSaid] = useState('')
  /** The paper was sent to the printer, and nothing says that it wasn't printed. */
  const [onPaper, setOnPaper] = useState<PrintJob | null>(null)
  /** The last paper, for a printer that jammed. */
  const [printed, setPrinted] = useState<Press | null>(null)
  /** What the file is being made of. */
  const [making, setMaking] = useState<HandOverContent | null>(null)
  const paper = useRef<HTMLDivElement>(null)
  /** The file that waits for the second press. */
  const made = useRef<{ readonly file: File; readonly at: number; readonly of: Press } | null>(null)
  /** The print whose paper is being asked for; leaving the page drops it. */
  const printing = useRef<PrintJob | null>(null)
  const gone = useRef(false)
  /** The press whose answer is awaited: where the card goes before it comes, nobody knows what became of it until it does. */
  const awaited = useRef<Press | null>(null), { note } = tries
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      printing.current?.cancel(); printing.current = null
      const now = awaited.current
      if (now && !now.written) { now.unsure = true; note(now) }
    }
  }, [note])

  const shareWord = canShare ? SHARE_WORD : SAVE_WORD
  const phone = formatPhone(details.phone)
  const critical = needsDoctor(test) || row.call?.about === 'critical'
  const years = wholeYears(details.age, details.dateOfBirth)
  const notAsFile = onPaperOnly(years, lines, critical) ?? whyNot(test, 'file') ?? (talkAsked ? PRIVATE_ON_PAPER : null)
  const open = asking === 'file' && notAsFile ? null : asking
  const now = { alone: forThemAlone(years, lines, critical), talkAsked }
  const asked = askedFor(open ?? 'paper', request, test, draft, now)

  // What was ticked was about what the request said then (it is read again while the page is open), and about who was to take it.
  const identity = JSON.stringify([details.name, details.phone, details.dateOfBirth, details.age, details.guardian, details.collector, results])
  const sentAs = (form: HandOverForm, ticked: Draft) => {
    const body = handOverOf(form, ticked, askedFor(form, request, test, ticked, now), results)
    return { body, sent: JSON.stringify([identity, body]) }
  }
  /** As the page is when an answer comes. */
  const reread = useRef(onReread)
  const latest = useRef({ open, sheet: tries.sheet, notAsFile, details, sentAs })
  useLayoutEffect(() => { latest.current = { open, sheet: tries.sheet, notAsFile, details, sentAs }; reread.current = onReread })
  const asOf = useRef(identity), moved = draft.to !== '' && asked.to !== draft.to
  useEffect(() => {
    const same = asOf.current === identity && !moved
    asOf.current = identity
    if (same || !open) return
    made.current = null
    setDoubt(null); setDraft(EMPTY); setProblem(null); setRefused(CHANGED)
  }, [identity, moved, open])
  // It may not leave as a file any more: the sheet for one doesn't come back with what was ticked on it, and its button is gone.
  useEffect(() => {
    if (asking !== 'file' || !notAsFile) return
    setAsking(null); setDoubt(null); setRefused(''); focus([`${id}-paper-only`, 'lab-record-title'], true)
  }, [asking, notAsFile, focus, id])

  // Its answer came after all, while the sheet asks about it again: the sheet is as it was ticked, and goes on with the same press.
  const settled = doubt !== null && !doubt.unsure
  useEffect(() => {
    if (!settled) return
    setDoubt(null); setRefused(''); setOpening(false)
    // The focus was on the words, or on "Start again", and goes with them.
    focus(['to', 'here', 'name'].map(box => `${id}-${box}`), true)
    reread.current()
  }, [settled, focus, id])

  function ask(form: HandOverForm) {
    if (busy) return
    // One whose answer was lost is asked about again as it was sent, and as nothing else.
    const again = tries.begin(form, press => sentAs(press.body.form, press.draft).sent === press.sent)
    made.current = null
    setSaid(''); setPrinted(null); quiet(); setAsking(form); onRefused(null)
    setDoubt(again); setDraft(again?.draft ?? EMPTY); setProblem(null); setRefused(again ? stillUnknown(form) : '')
    setOpening(again !== null)
    if (again) focus(`${id}-refused`)
    onReread()
  }
  function startAgain() {
    setDoubt(null); setDraft(EMPTY); setProblem(null); setRefused('')
    focus(`${id}-left`)
    onReread()
  }
  function close() {
    made.current = null
    setAsking(null); setRefused('')
    if (doubt) { setDoubt(null); onReread() }
  }
  const set = (change: Partial<Draft>) => { setProblem(null); setDraft(current => ({ ...current, ...change })) }
  const stillUnknown = (form: HandOverForm, why = '') => `We don’t know yet if this was written down. ${why ? `${why} ` : ''}Press ${form === 'paper' ? PRINT_WORD : shareWord} again: it can’t be written down twice. To change something, press Start again.`

  function submit() {
    if (!open) return
    if (doubt) { give(doubt); return }
    const lacks = missingIn(open, draft, asked, details.phone !== null)
    setProblem(lacks)
    if (lacks) {
      setRefused('')
      const box = lacks.box === 'two' ? asked.checks.find(({ key }) => !draft.checked.has(key))!.key : lacks.box
      document.getElementById(`${id}-${box}`)?.focus()
      return
    }
    const { body, sent } = sentAs(open, draft)
    give(tries.again(sent) ?? tries.press({ sent, body, draft }))
  }
  function give(now: Press) {
    now.sheet = tries.sheet
    void (now.body.form === 'paper' ? printNow(now) : shareNow(now))
  }

  async function send(now: Press) {
    setBusy(true); setOpening(false); setRefused(''); setSaid('')
    awaited.current = now
    now.awaiting += 1
    const came = await walkInAnswer(staffApi.handOverLabResult(facilityId, request.request.id, now.body, now.key), HAND_OVER_WORDS)
    awaited.current = null
    tries.answered(now, came)
    if (!now.unsure) setDoubt(null)
    return came
  }
  /** Whether the page still stands for what was pressed: the same people, answers and results, and a file that may still leave. */
  const stands = ({ sent, draft: ticked, body: { form } }: Press) => latest.current.sentAs(form, ticked).sent === sent && (form === 'paper' || !latest.current.notAsFile)
  /** It doesn't, or the server says another name than the page: nothing is printed or shared. What is left of the press is said by itself. */
  function drop(now: Press) {
    if (latest.current.open) { setDoubt(null); setDraft(EMPTY); setRefused(CHANGED) }
    else if (now.body.form === 'paper') setRefused(`Nothing was printed. ${CHANGED}`)
    onReread()
  }
  /** Says why there is nothing to print or to make a file of. */
  function notGiven(came: CommerceResult<HandedOver>, now: Press) {
    const code = came.ok ? came.data.refusal ?? '' : came.notAvailable ? '' : came.code ?? ''
    const why = came.ok ? HAND_OVER_WORDS[code] ?? NOT_NOW : reasonOf(came)
    if (now.unsure) { setDoubt(now); setRefused(stillUnknown(now.body.form, isLostAnswer(came) ? '' : why)); return }
    if (came.ok || ABOUT_THE_RESULT.has(code)) {
      setAsking(null); setPrinted(null)
      onRefused({ title: !now.written ? 'Not given out' : now.body.form === 'paper' ? 'Not printed' : 'Not shared', text: now.body.results.length > 1 ? `About one of these results: ${why}` : why })
      return
    }
    if (code === 'PRIVATE_TALK_NEEDED') setTalkAsked(true)
    setRefused(why)
  }

  async function printNow(now: Press) {
    // In the press: Safari opens the paper's own tab only then.
    const job: ReturnType<typeof start> = start('slip', () => { tries.notOut(now); setOnPaper(current => current === job ? null : current) })
    printing.current = job
    const came = await send(now)
    if (printing.current !== job) return
    printing.current = null
    setBusy(false)
    const content = came.ok ? came.data.content : null
    if (!stands(now) || (content && !isOfThem(content, latest.current.details))) { job.cancel(); drop(now); return }
    if (!came.ok || !content) { job.cancel(); notGiven(came, now); return }
    now.out += 1
    tries.note(now)
    print('slip', <HandOverPaper content={content} />, job)
    setAsking(null); setPrinted(now); setOnPaper(job)
    setSaid(`Written down at ${formatTime(came.data.handedOverAt)}.`)
    onReread()
  }

  async function shareNow(now: Press) {
    const waiting = made.current
    made.current = null
    let file = waiting?.of === now && Date.now() - waiting.at < READY_MS ? waiting.file : null
    const ready = file !== null
    setRefused('')
    if (!file) {
      const came = await send(now)
      if (gone.current) return
      const content = came.ok ? came.data.content : null
      if (!stands(now) || (content && !isOfThem(content, latest.current.details))) { setBusy(false); drop(now); return }
      if (!content) { setBusy(false); notGiven(came, now); return }
      flushSync(() => setMaking(content))
      file = await fileOf(paper.current!, content.request.number)
      if (gone.current) return
      setMaking(null); setBusy(false)
      // Corrected meanwhile, so the number read back to them may not be theirs any more; or it may not leave as a file any more.
      if (!stands(now)) { drop(now); return }
      onReread()
      if (!file) { setRefused(`The file could not be made. Check your internet and press ${shareWord} again, or print the result.`); return }
    }
    // Not busy while the device's own list is open: a list that never answers would keep the sheet with it.
    now.sharing += 1
    tries.note(now)
    const outcome = await shareFile(file, ready)
    now.sharing -= 1
    if (outcome === 'shared' || outcome === 'saved') now.out += 1
    tries.note(now)
    // It says nothing over a later sheet, nor over one that was begun anew.
    if (gone.current || latest.current.sheet !== now.sheet || !stands(now)) return
    if (outcome !== 'shared' && outcome !== 'saved') {
      if (outcome === 'press-again') made.current = { file, at: Date.now(), of: now }
      setRefused(NOT_SHARED[outcome])
      return
    }
    setAsking(null); setRefused('')
    setSaid(outcome === 'shared' ? sharedAt()
      : 'Look for the file in the Downloads on this device. To send it, attach it in WhatsApp or Gmail. Delete it from this device once it is sent.')
  }

  const wrong = (box: Box) => problem?.box === box ? `${id}-wrong` : undefined
  // Beside what it is about, as the sheet can be longer than a phone's screen; read out with the box that gets the focus.
  const lacking = (box: Box) => problem?.box === box ? <p id={`${id}-wrong`} className="m-0 text-[14px] font-medium text-danger-ink">{problem.text}</p> : null
  const part = (legend: string, children: ReactNode) => <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
    <legend className="mb-2 p-0 text-[15px] font-semibold text-ink">{legend}</legend>{children}</fieldset>
  const choose = (group: string, first: boolean, key: string, on: boolean, onChoose: () => void, children: ReactNode) =>
    <Choose key={key} id={first ? `${id}-${group}` : `${id}-${group}-${key}`} name={`${id}-${group}`} on={on} describedBy={wrong(group as Box)} onChoose={onChoose}>{children}</Choose>
  const receivers = [asked.own, asked.collector].filter((of): of is Receiver => of !== null)
  const places: { readonly key: Goes; readonly text: ReactNode }[] = [...(phone ? [{ key: 'number' as const, text: <>WhatsApp to <strong className="font-semibold tabular">{phone}</strong>, the number on the request</> }] : []),
    { key: 'other_number', text: 'WhatsApp to another number' }, { key: 'email', text: 'Email' }, { key: 'other', text: 'Another way' }]
  const aboutPatient = asked.to === 'guardian' || asked.to === 'collector'
  /** The last paper, while the page still stands for it. */
  const again = printed && sentAs('paper', printed.draft).sent === printed.sent ? printed : null
  const asTicked = open ? sentAs(open, draft).sent : ''
  /** The other tries: pressed as it is ticked now, the sheet would send this one again, and the last paper has its own button. */
  const others = leftText(tries.left.filter(press => open ? !isAgain(press, asTicked, tries.sheet) : press !== again))

  return <Card>
    <CardHeader as="h2" title="Give the result" description="Health ID writes down who takes it. It sends nothing itself." />
    <div className="flex flex-col gap-4 p-5">
      {row.call ? <Alert size="sm" live={false} intent={row.call.about === 'critical' ? 'error' : 'warning'}
        action={callNext(row, permissions) ? <Button size="sm" icon={Phone} to={callAddress({ workItemId: test.workItemId, about: row.call.about })}>{callWord(row)}</Button> : undefined}>{callText(row.call)}</Alert> : null}
      <Owing facilityId={facilityId} request={request} permissions={permissions} onPaid={onReread} />
      <div className="flex flex-col items-start gap-2">
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={Printer} aria-disabled={busy || undefined} onClick={() => ask('paper')}>{PRINT_WORD}</Button>
          {notAsFile ? null : <Button icon={canShare ? Share2 : Download} aria-disabled={busy || undefined} onClick={() => ask('file')}>{shareWord}</Button>}
        </div>
        {notAsFile ? <p id={`${id}-paper-only`} tabIndex={-1} className="m-0 text-[15px] font-medium text-ink outline-none">{notAsFile}{critical && phone ? ` Their number: ${phone}.` : ''}</p> : null}
        <Said>{[said, again && onPaper ? 'Hand the paper over now.' : '', open ? '' : others].filter(Boolean).join(' ')}</Said>
        {again ? <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><span className="text-[14px] text-ink-2">Did the paper come out?</span>
          <Button size="sm" icon={Printer} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={() => { if (!busy) void printNow(again) }}>Print it again</Button></div> : null}
        {notPrinted}
        {refused && !open ? <Refused text={refused} /> : null}
      </div>
      {critical ? null : <TellReady key={details.phone} laboratory={laboratory} given={details.phone} />}
    </div>
    {making ? <div ref={paper} data-lab-print="slip" aria-hidden="true" className="hidden print:block"><HandOverPaper content={making} /></div> : null}
    {area}
    <ConfirmSheet open={open !== null} onClose={close} busy={busy} onConfirm={submit} title={open === 'paper' ? PRINT_WORD : canShare ? 'Share this result' : 'Save this result'}
      confirmLabel={!busy ? open === 'paper' ? PRINT_WORD : shareWord : open === 'paper' ? 'Getting the paper…' : 'Making the file…'}
      subject={requestBanner(details, true)}
      effect={open === 'file' ? 'The file is a PDF with their name on it. Anyone who has the file can read it, and it can’t be taken back.'
        : asked.collector ? 'Only one of these two may take the paper.' : <>Give the paper only to <strong className="font-semibold">{asked.own.name}</strong>{asked.own.to === 'patient' ? ', the patient' : `, ${asked.own.is}`}.</>}
      undo="Health ID writes down who got it, when and how.">
      <fieldset disabled={busy || doubt !== null} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0 disabled:opacity-60">
        {asked.notCollector ? <p className="m-0 text-[15px] text-ink">Not to {asked.notCollector.name}: they may collect other results, not this one.</p> : null}
        {asked.collector ? part('Who is taking it?', <>{lacking('to')}{receivers.map((of, at) => choose('to', at === 0, of.to, draft.to === of.to, () => set({ to: of.to, ...NOT_ASKED }), <>{of.name}<span className="text-ink-2">, {of.is}</span></>))}</>) : null}
        {open === 'file' ? <>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
              <span aria-hidden="true" className="text-[15px] font-semibold text-ink">Are they here?</span>
              <Segmented id={`${id}-here`} ariaLabel="Are they here?" errorId={wrong('here')} value={draft.here} onChange={here => set({ here, ...NOT_ASKED })} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />
            </div>
            {lacking('here')}
            {asked.away ? <p className="m-0 text-[15px] text-ink">{phone ? <>Ring <a href={`tel:${normalizePhone(details.phone!)}`} className="font-semibold whitespace-nowrap text-brand-ink underline underline-offset-2 tabular">{phone}</a>, the number on the request. The file goes there by WhatsApp,
              and to no number that somebody gives you by phone. Do they want it another way? Then they must come.</> : 'There is no phone number on this request. Ask them to come.'}</p> : null}
          </div>
          {draft.here === 'yes' ? part('Where does it go?', <>{lacking('goes')}{places.map(({ key, text }, at) => choose('goes', at === 0, key, asked.goes === key, () => set({ goes: key, readBack: false }), text))}</>) : null}
        </> : null}
        {part(aboutPatient ? 'Ask them about the patient, and check two things' : 'Ask them, and check two things', <>
          {lacking('two')}
          {asked.checks.map(({ key, text }) => <Tick key={key} id={`${id}-${key}`} on={draft.checked.has(key)} describedBy={wrong('two')}
            onTick={on => { const checked = new Set(draft.checked); if (on) checked.add(key); else checked.delete(key); set({ checked }) }}>{text}</Tick>)}
        </>)}
        {asked.others.length > 0 ? part('Other results for the same paper', asked.others.map(other => <Tick key={other.workItemId} id={`${id}-also-${other.workItemId}`} on={draft.also.has(other.workItemId)}
          onTick={on => { const also = new Set(draft.also); if (on) also.add(other.workItemId); else also.delete(other.workItemId); set({ also }) }}>{other.testName}</Tick>)) : null}
        {asked.openEach && asked.collector ? <p className="m-0 text-[15px] text-ink">For the other results, open each one: not all may go to {asked.collector.name}.</p> : null}
        {asked.talk ? <div className="flex flex-col gap-2">
          {lacking('talk')}
          <Tick id={`${id}-talk`} on={draft.talked} describedBy={wrong('talk')} onTick={talked => set({ talked })}>We talked in private</Tick>
        </div> : null}
        {asked.goes ? <div className="flex flex-col gap-2">
          {lacking('back')}
          <Tick id={`${id}-back`} on={draft.readBack} describedBy={wrong('back')} onTick={readBack => set({ readBack })}>{GOES_BACK[asked.goes]}</Tick>
        </div> : null}
      </fieldset>
      {open && others ? <div id={`${id}-left`} tabIndex={-1} className="outline-none"><Alert intent="warning" size="sm">{others}</Alert></div> : null}
      {refused && open ? <Refused id={`${id}-refused`} focused={opening ? 'later' : true} text={refused} /> : null}
      {doubt && !busy ? <div><Button size="sm" icon={RotateCcw} onClick={startAgain}>Start again</Button></div> : null}
    </ConfirmSheet>
  </Card>
}

/** What is still to pay, or to give back, on the request. It never holds the result. */
function Owing({ facilityId, request, permissions, onPaid }: { readonly facilityId: string; readonly request: WalkInRequest; readonly permissions: readonly string[]; readonly onPaid: () => void }) {
  const { bill } = request
  const settings = usePaymentSettings(usePointOfCareOpen(facilityId) && permissions.includes('billing.bill.read') ? facilityId : undefined)
  const takes = counterTakesPayment(settings.status === 'ready' ? settings.data : null, permissions)
  const focus = useFocusById()
  /** The bill as it was when its payment was begun: one read meanwhile changes nothing under it. */
  const [paying, setPaying] = useState<NonNullable<WorkItemBill> | null>(null)
  const back = bill?.refundDueKobo ?? 0
  const due: NonNullable<WorkItemBill> | null = bill ? { billId: bill.id, status: bill.status, dueKobo: bill.dueKobo } : null
  const owing = due ? owed(due) : ''
  return <>
    {owing ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><p className="m-0 text-[15px] font-medium text-ink tabular">{owing}</p>
      {takes ? <Button size="sm" icon={Wallet} onClick={() => setPaying(due)}>Take payment</Button> : null}</div> : null}
    {back > 0 ? <p className="m-0 text-[15px] text-ink"><span className="font-medium tabular">Money to give back: {naira(back)}.</span> It’s given back in Payments, by somebody other than who took it.</p> : null}
    <TakePayment open={paying !== null} bill={paying} onClose={() => { setPaying(null); onPaid(); focus('lab-record-title', true) }} />
  </>
}

/** Words alone, shared from this device: no name, no test and no value. They still show that somebody was at a laboratory, so that is asked first. */
function TellReady({ laboratory, given }: { readonly laboratory: string; readonly given: string | null }) {
  const [canTell] = useState(canShareWords)
  const [agreed, setAgreed] = useState<'' | 'yes' | 'no'>('')
  const [told, setTold] = useState('')
  const phone = formatPhone(given)
  const words = `Your result from ${laboratory} is ready. Please come with your slip.`
  const whatsapp = /^\+\d{10,15}$/.test(normalizePhone(given ?? '')) ? normalizePhone(given!).slice(1) : null
  async function tell() {
    setTold('')
    const outcome = await shareWords(words)
    setTold(outcome === 'shared' ? sharedAt() : outcome === 'open' ? NOT_SHARED.open : `Nothing was shared. Press ${TELL_WORD} to try again.`)
  }
  return <div className="flex flex-col items-start gap-2 border-t border-line pt-4">
    <h3 className="m-0 text-[15px] font-semibold text-ink">{TELL_WORD}</h3>
    {!phone ? <p className="m-0 text-[14px] text-ink-2">There is no phone number on this request.</p> : <>
      <div className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <span aria-hidden="true" className="text-[15px] text-ink">Did the patient say WhatsApp is all right?</span>
        <Segmented ariaLabel="Did the patient say WhatsApp is all right?" value={agreed} onChange={setAgreed} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />
      </div>
      {agreed === 'no' ? <p className="m-0 text-[15px] text-ink">Then ring <a href={`tel:${normalizePhone(given!)}`} className="whitespace-nowrap text-brand-ink underline underline-offset-2 tabular">{phone}</a>. Say only that they can come with their slip.</p> : null}
      {agreed === 'yes' ? <>
        <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">“{words}”</p>
        <p className="m-0 text-[14px] text-ink-2">For <span className="font-medium text-ink tabular">{phone}</span></p>
        {canTell ? <Button icon={MessageSquare} onClick={() => void tell()}>{TELL_WORD}</Button>
          : whatsapp ? <Button icon={MessageSquare} href={`https://wa.me/${whatsapp}?text=${encodeURIComponent(words)}`}
            onClick={() => setTold(`WhatsApp was opened at ${formatTime(Date.now())}. Press Send there.`)}>Open WhatsApp</Button> : null}
      </> : null}
      <Said>{told}</Said>
    </>}
  </div>
}

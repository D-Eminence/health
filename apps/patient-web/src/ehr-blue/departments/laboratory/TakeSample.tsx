import { ageInYears, formatDate, formatDateTime, formatTime, formatTimeOrDateTime, lagosDay } from '@hid/ui/display'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Check, Droplet, PackageCheck, Phone, Printer, RotateCcw } from 'lucide-react'
import { Segmented } from '../../../kasuwa/interactive'
import { FormActions, FormPage } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, DescriptionList, Field, Input } from '../../../kasuwa/ui'
import { staffApi, type LabWorkItem } from '../../../staff/api'
import type { TakeSamplesInput, WalkInRequest, WalkInRequestTest, WalkInSample } from '../../../staff/labWalkIns'
import { useFocusById } from '../../../staff/focus'
import { isDay } from '../pharmacy/walkIn'
import { isLostAnswer, type WorkItemBill } from '../commerce/api'
import { isUrgent } from '../parts/WorkQueue'
import { reasonOf, useStillUnsure } from '../commerce/stillUnsure'
import { billOwing } from '../pharmacy/pocFields'
import { callAddress, callNext, callWord } from './calls'
import { Labels, usePrint } from './labPrint'
import { takenMoment } from './labSteps'
import { personBanner, RequestBill } from './LabRequest'
import { Refused } from './Refused'
import { RequestLink } from './RequestLinks'
import { MaySwapped, useWhoseSample } from './MaySwapped'
import { SampleNoGood } from './SampleNoGood'
import { mayBePregnant, personOf, walkInOf, waitedText } from './stage'
import { Tick } from './Tick'
import { WALK_IN_BEFORE_THE_KEY, walkInAnswer, WALK_IN_WORDS } from './walkInAnswer'
import type { YesNo } from './walkInForm'
import { byTube, numberToCall, readSince, readsSoFar, readWalkInRequest, tubeLabels, useWalkInRequest, waitsForSample } from './walkInRequest'

/** What is ticked, chosen and typed before the samples are taken. Nobody is vouched for beforehand, and no question is answered. */
interface Draft {
  readonly person: boolean; readonly slip: boolean; readonly paper: boolean
  /** Tests whose sample isn't taken now: they stay in the list. `boxes`: one was ticked off, so its box stays, even where it is the only one that still waits. */
  readonly left: readonly string[]; readonly boxes: boolean
  /** The tube really used, where it wasn't the one listed, by the listed one's key. */
  readonly tubes: Readonly<Record<string, string>>
  /** The kind of sample, for the tests the server asks it of. */
  readonly kinds: Readonly<Record<string, string>>
  readonly by: 'me' | 'other'; readonly drawer: string
  readonly taken: string; readonly receivedAt: string
  readonly fasting: YesNo; readonly medicines: string; readonly pregnant: YesNo; readonly period: string
}
const EMPTY: Draft = {
  person: false, slip: false, paper: false, left: [], boxes: false, tubes: {}, kinds: {}, by: 'me', drawer: '', taken: '', receivedAt: '', fasting: '', medicines: '', pregnant: '', period: '',
}
/** The ids of its boxes: `lab-take-<box>`. */
type Box = 'person' | 'slip' | 'paper' | 'tests' | 'drawer' | 'taken' | 'receivedAt' | 'period' | `kind-${string}`
interface Problem { readonly box: Box; readonly text: string }
/** What was done here to a test: its sample as it was taken, or that it was marked as no good. */
type Done = { readonly sample: WalkInSample; readonly tube: string | null } | 'no good'

const HOUR = 60 * 60_000
const DAYS_BACK = 7
/** How long after a press the same one may still say that the sample was taken now. */
const NOW_MS = 5 * 60_000
const TIME_WRONG: Readonly<Record<string, Problem>> = {
  future: { box: 'taken', text: 'This time hasn’t come yet. Check it, and the date and time of this device.' },
  too_old: { box: 'taken', text: 'More than 7 days ago.' },
  before_collected: { box: 'receivedAt', text: 'Received before it was drawn?' },
}
const sampleOf = ({ tests }: WalkInRequest, id: string) => JSON.stringify(tests.find(test => test.workItemId === id)?.sample ?? null)

const half = (box: Box) => (document.getElementById(`lab-take-${box}`) as HTMLInputElement | null)?.validity.badInput === true
const words = (typed: string) => typed.trim().replace(/\s+/g, ' ')

/** What is still wrong, the first to go to first. `half`: a date typed by half reads as empty, and would send the time of the press. */
function wrongWith(draft: Draft, { paper, tests, kinds }: { paper: boolean; tests: readonly WalkInRequestTest[]; kinds: ReadonlySet<string> }, received: boolean): Problem | null {
  const unticked = ([['person', draft.person], ['slip', draft.slip], ['paper', draft.paper || !paper]] as const).find(([, ticked]) => !ticked)
  if (unticked) return { box: unticked[0], text: 'Tick each one first.' }
  if (tests.length === 0) return { box: 'tests', text: 'Tick at least one test.' }
  const unsaid = tests.find(test => kinds.has(test.workItemId) && words(draft.kinds[test.workItemId] ?? '').length < 2)
  if (unsaid) return { box: `kind-${unsaid.workItemId}`, text: WALK_IN_WORDS.SPECIMEN_TYPE_NEEDED! }
  if (draft.by === 'other' && words(draft.drawer).length < 2) return { box: 'drawer', text: 'Type the name of who drew it.' }
  const taken = Date.parse(takenMoment(draft.taken)), got = Date.parse(takenMoment(draft.receivedAt))
  if (half('taken')) return { box: 'taken', text: 'Enter the date and the time, or clear both.' }
  if (draft.taken && !(taken <= Date.now())) return TIME_WRONG.future!
  if (draft.taken && taken < Date.now() - DAYS_BACK * 24 * HOUR) return TIME_WRONG.too_old!
  if (received && draft.taken) {
    if (half('receivedAt')) return { box: 'receivedAt', text: 'Enter the date and the time, or clear both.' }
    if (draft.receivedAt && !(got <= Date.now())) return { ...TIME_WRONG.future!, box: 'receivedAt' }
    if (draft.receivedAt && got < taken) return TIME_WRONG.before_collected!
  }
  if (half('period') || (draft.period && !isDay(draft.period))) return { box: 'period', text: 'Type the whole date, with a four-digit year, or clear it.' }
  return draft.period > lagosDay() ? { box: 'period', text: 'The date can’t be after today.' } : null
}

/** What is sent. A time typed is Nigeria's; without one it is now, by the server's clock. */
function samplesOf(draft: Draft, { paper, tests, kinds, asksPregnancy }: { paper: boolean; tests: readonly WalkInRequestTest[]; kinds: ReadonlySet<string>; asksPregnancy: boolean }, received: boolean): TakeSamplesInput {
  const at = (typed: string) => new Date(takenMoment(typed)).toISOString()
  return {
    samples: tests.map(test => ({
      workItemId: test.workItemId, specimenType: kinds.has(test.workItemId) ? words(draft.kinds[test.workItemId] ?? '') : null,
      tube: words(draft.tubes[test.tube ?? test.workItemId] ?? '') || null,
    })),
    collectedAt: draft.taken ? at(draft.taken) : null,
    received, receivedAt: received && draft.taken && draft.receivedAt ? at(draft.receivedAt) : null,
    personChecked: draft.person, slipSigned: draft.slip, paperCompared: paper ? draft.paper : null,
    drawnBy: draft.by === 'other' ? words(draft.drawer) : null,
    fasting: draft.fasting || null, medicines: words(draft.medicines) || null,
    pregnant: asksPregnancy ? draft.pregnant || null : null, lastPeriod: asksPregnancy ? draft.period || null : null,
  }
}

/** A question that holds nothing up. "Not asked" is how it starts, and how it prints: as not given. */
function Question({ ask, value, onAnswer }: { readonly ask: string; readonly value: YesNo; readonly onAnswer: (answer: YesNo) => void }) {
  return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
    <span aria-hidden="true" className="text-[0.9375rem] text-ink">{ask}</span>
    <Segmented ariaLabel={ask} value={value} onChange={onAnswer} options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }, { value: '', label: 'Not asked' }]} />
  </div>
}

/**
 * "Take the sample" of somebody who walked in (laboratory/work/:id, while it waits for one): who they are, the slip and the
 * paper, each its own tick; the tests by the tube they share; then one press for all that were drawn. What is taken is shown
 * below with its labels, also when the page is opened again. A bill that isn't paid is shown and holds nothing up.
 */
export function TakeSample({ facilityId, item, permissions, backTo, bill, onTakePayment, onChanged, onGoOn }: {
  readonly facilityId: string; readonly item: LabWorkItem; readonly permissions: readonly string[]; readonly backTo: string
  readonly bill: WorkItemBill | undefined
  /** Given where this session takes payment at the counter; focus comes back to `returnTo`. */
  readonly onTakePayment?: (returnTo: string) => void
  /** A sample was taken, or is no good: the work list is read again, and this page stays. */
  readonly onChanged: () => void
  /** Nothing is left to take: on to this test. */
  readonly onGoOn: (workItemId: string) => void
}) {
  const row = walkInOf(item)!
  const read = useWalkInRequest(facilityId, row.requestId)
  const person = personOf(item)
  const focus = useFocusById()
  const toWhoseSample = useWhoseSample()
  const { print, notPrinted, area } = usePrint()
  const [draft, setDraft] = useState(EMPTY)
  /** The tests the server wants the kind of sample of, and those it doesn't take at this age. */
  const [kinds, setKinds] = useState<ReadonlySet<string>>(new Set())
  const [problem, setProblem] = useState<Problem | null>(null)
  const [refused, setRefused] = useState('')
  /** What a press did. Samples it saved (`of`) are said until all of them are no good. */
  const [notice, setNotice] = useState<{ readonly text: string; readonly of?: readonly string[]; readonly late?: boolean } | null>(null)
  const [sending, setSending] = useState<'only' | 'received' | null>(null)
  /**
   * What was done here, by test, and when among the reads of the request. A read asked for since says it itself, and what a
   * colleague did after it; one that was on its way may not know it yet.
   */
  const [here, setHere] = useState<ReadonlyMap<string, { readonly done: Done; readonly at: number }>>(new Map())
  /** What was sent and got no answer: the same press again goes as it went, with its key. `at` is when, by this device, to show until the request is read again. */
  const sent = useRef<{ readonly said: string; readonly key: string; readonly body: TakeSamplesInput; readonly at: string } | null>(null)
  const stillUnsure = useStillUnsure(WALK_IN_WORDS, WALK_IN_BEFORE_THE_KEY)
  /** By test, the first press whose answer was lost, whatever was filled in since, until one is saved: when it was, and the sample there was. */
  const lost = useRef(new Map<string, { readonly at: string; readonly sample: string }>())
  const gone = useRef(false)
  useLayoutEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  // Also where this page takes another's place on the same request: its last sample was no good.
  useLayoutEffect(() => focus('lab-record-title', true), [focus])

  function addHere(more: readonly (readonly [string, Done])[]) {
    const at = readsSoFar()
    setHere(current => new Map([...current, ...more.map(([id, done]) => [id, { done, at }] as const)]))
  }
  const asRead = read.data
  const request: WalkInRequest | null = asRead && { ...asRead, tests: asRead.tests.map(test => {
    const mine = test.ended ? undefined : here.get(test.workItemId)
    const done = mine && !readSince(asRead, mine.at) ? mine.done : null
    return !done ? test : done === 'no good' ? { ...test, takeAgain: true } : { ...test, takeAgain: false, sample: done.sample, tube: done.tube }
  }) }
  const waits = request?.tests.filter(waitsForSample) ?? []
  /** Those that can be taken. One that isn't for this age is named, and asks for nothing. */
  const waiting = waits.filter(test => !test.notForAge)
  const tooYoung = waits.filter(test => test.notForAge)
  const ticked = waiting.filter(test => !draft.left.includes(test.workItemId))
  const taken = request?.tests.filter(test => test.sample && !test.ended && !waitsForSample(test)) ?? []
  const again = waiting.filter(test => test.takeAgain)
  const did = notice?.of?.every(id => again.some(test => test.workItemId === id)) ? null : notice
  const paper = request?.request.outside ?? null
  const years = person.dateOfBirth ? ageInYears(person.dateOfBirth) : row.age ? (row.age.unit === 'years' ? row.age.value : 0) : null
  const facts = { paper: paper !== null, tests: ticked, kinds, asksPregnancy: mayBePregnant(person.sex, years) }
  const collects = permissions.includes('lab.specimen.collect')
  const receives = permissions.includes('lab.specimen.receive')
  const call = request && numberToCall(request), next = callNext(row, permissions)
  const subject = personBanner(person, true)

  // Once the last sample is taken the form goes, and the focus with it: on to the labels.
  const asked = waiting.length > 0
  const wasAsked = useRef(false)
  useLayoutEffect(() => {
    if (wasAsked.current && !asked && request) focus(['lab-take-labels', 'lab-record-title'], true)
    wasAsked.current = asked
  }, [asked, request, focus])
  // What is read again after a sheet that was closed unsure can take away the button it gave the focus back to.
  const unsure = useRef(false)
  useLayoutEffect(() => {
    if (!unsure.current) return
    unsure.current = false
    focus('lab-record-title', true)
  }, [read.data, focus])

  function set(patch: Partial<Draft>) {
    if (sending) return
    setProblem(null); setRefused('')
    setDraft(current => ({ ...current, ...patch }))
  }
  // In the commit that shows its words, so they are read out with the box.
  function goTo(wrong: Problem) { setProblem(wrong); focus(`lab-take-${wrong.box}`) }

  async function take(how: 'only' | 'received') {
    if (sending || !request) return
    setRefused(''); setNotice(null)
    const received = how === 'received'
    const wrong = wrongWith(draft, facts, received)
    if (wrong) { goTo(wrong); return }
    setProblem(null)
    const body = samplesOf(draft, facts, received), said = JSON.stringify(body)
    const before = sent.current?.said === said ? sent.current : null, now = before ?? { said, key: crypto.randomUUID(), body, at: new Date().toISOString() }
    const unknown = (why: string) => setRefused(`We don’t know yet if this was saved. ${why ? `${why} ` : ''}Press the same button again: it can’t be saved twice.`)
    const send = async () => {
      setSending(how)
      const answer = await walkInAnswer(staffApi.takeLabWalkInSamples(facilityId, row.requestId, now.body, now.key)), unsure = stillUnsure(now.key, answer)
      sent.current = unsure ? now : null
      for (const { workItemId } of now.body.samples) {
        if (answer.ok) lost.current.delete(workItemId)
        else if (unsure && !lost.current.has(workItemId)) lost.current.set(workItemId, { at: now.at, sample: sampleOf(request, workItemId) })
      }
      if (gone.current) return answer
      setSending(null)
      if (unsure) unknown(answer.ok || isLostAnswer(answer) ? '' : reasonOf(answer))
      return answer
    }
    const stillWaits = ({ tests }: WalkInRequest) => tests.some(test => waitsForSample(test) && body.samples.some(({ workItemId }) => workItemId === test.workItemId))
    const pressed = () => body.samples.flatMap(({ workItemId }) => { const was = lost.current.get(workItemId); return was ? [{ workItemId, ...was }] : [] })
    /** Those pressed before that have another sample now. A press is saved for all its tests or for none. */
    const savedSince = (found: WalkInRequest) => pressed().filter(({ workItemId, sample }) => sample !== sampleOf(found, workItemId)).length
    const earlier = pressed(), firstAt = earlier.map(({ at }) => at).sort()[0]
    // "Now" was when it was pressed first. Much later the server would write down another time, so it is typed.
    const isNow = body.collectedAt === null ? 'taken' : received && body.receivedAt === null ? 'receivedAt' : null
    const late = firstAt !== undefined && isNow !== null && Date.now() - Date.parse(firstAt) > NOW_MS
    if (firstAt && (late || !before)) {
      setSending(how)
      const found = await readWalkInRequest(facilityId, row.requestId)
      if (gone.current) return
      setSending(null)
      if (!found.ok) { unknown(''); return }
      const saved = savedSince(found.data), at = formatTimeOrDateTime(firstAt)
      // That sample can be the one of then, and no good by now: what is filled in here may not become a second one.
      if (!before && saved > 0) {
        sent.current = null
        for (const { workItemId } of earlier) lost.current.delete(workItemId)
        setDraft(EMPTY); setKinds(new Set()); read.replace(found.data)
        setRefused(`A sample was saved after you pressed this at ${at}. Look at it before you take another.`)
        return
      }
      if (late && saved < earlier.length && stillWaits(found.data)) {
        sent.current = null; read.replace(found.data)
        goTo({ box: isNow, text: `You pressed this at ${at}, and it wasn’t saved. Type when it was ${isNow === 'taken' ? 'taken' : 'received'}.` })
        return
      }
    }
    let result = await send(), there: WalkInRequest | null = null
    if (gone.current) return
    if (sent.current) {
      const found = await readWalkInRequest(facilityId, row.requestId)
      if (gone.current || sent.current !== now || !found.ok) return
      if (stillWaits(found.data) && savedSince(found.data) < body.samples.length) { read.replace(found.data); return }
      // There are samples, these or a colleague's, or the tests were ended: the same press again says which, and can't save anything twice.
      result = await send()
      if (gone.current || sent.current) return
      there = found.data
      setRefused(''); setDraft(EMPTY); setKinds(new Set()); read.replace(there)
    }
    if (result.ok) {
      const answered = new Map(result.data.tests.map(test => [test.workItemId, test]))
      addHere(body.samples.filter(({ workItemId }) => answered.has(workItemId) && !there?.tests.some(test => test.workItemId === workItemId && waitsForSample(test))).map(({ workItemId, tube }) => [workItemId, {
        tube: answered.get(workItemId)!.tube ?? tube ?? request.tests.find(test => test.workItemId === workItemId)?.tube ?? null,
        sample: there?.tests.find(test => test.workItemId === workItemId)?.sample ?? { collectedAt: body.collectedAt ?? now.at, drawnBy: body.drawnBy, fasting: body.fasting, medicines: body.medicines, pregnant: body.pregnant, lastPeriod: body.lastPeriod },
      }]))
      setNotice({ text: received ? 'Drawn and received. Print the labels now, beside the patient.' : 'Drawn. Print the labels now, beside the patient.', of: [...answered.keys()], late: result.data.lateSample })
      setDraft(EMPTY); setKinds(new Set())
      read.reload(); onChanged()
      focus(['lab-take-labels', 'lab-record-title'])
      return
    }
    if (result.notAvailable) { setRefused('Samples of people who walk in can’t be saved here yet.'); return }
    const named = (result.named ?? []).filter(id => waits.some(test => test.workItemId === id))
    const list = waits.filter(test => named.includes(test.workItemId)).map(test => test.testName).join(', ')
    const time = result.code === 'SAMPLE_TIME_NOT_ALLOWED' ? TIME_WRONG[result.rule ?? ''] ?? { box: 'taken' as const, text: result.error } : null
    // Without a time typed there is no box for the receiving: then it is this device's clock.
    if (time) { goTo(time.box === 'receivedAt' && !(received && draft.taken) ? { box: 'taken', text: result.error } : time); return }
    if (result.code === 'SPECIMEN_TYPE_NEEDED') {
      const of = named.length > 0 ? named : ticked.map(test => test.workItemId)
      setKinds(current => new Set([...current, ...of])); goTo({ box: `kind-${of[0]!}`, text: result.error })
      return
    }
    setRefused(list ? `${result.error} ${list}.` : result.error)
    // Somebody else took it, or it was ended: what there is now is read, and the list with it.
    if (result.status === 404 || result.status === 409) { read.reload(); onChanged() }
  }

  const tick = (box: 'person' | 'slip' | 'paper', label: string) => <Tick id={`lab-take-${box}`} on={draft[box]} describedBy={problem?.box === box ? 'lab-take-checks-wrong' : undefined}
    onTick={on => set({ [box]: on })}>{label}</Tick>
  const errorAt = (box: Box) => problem?.box === box ? problem.text : undefined
  const marked = (box: Box) => ({ 'aria-invalid': errorAt(box) ? true as const : undefined, 'aria-describedby': errorAt(box) ? `lab-take-${box}-wrong` : undefined })
  const hoursAgo = draft.taken ? (Date.now() - Date.parse(takenMoment(draft.taken))) / HOUR : 0
  const timeLimits = { min: `${lagosDay(Date.now() - DAYS_BACK * 24 * HOUR)}T00:00`, max: `${lagosDay()}T${formatTime(Date.now())}` }
  const child = request?.details.guardian ?? null
  const birth = person.dateOfBirth ? 'date of birth' : 'age'
  const waited = waitedText(item.acceptedAt)

  return <FormPage wide back={{ to: backTo, label: 'Back to the work list' }} title={<span id="lab-record-title" tabIndex={-1} className="outline-none">{asked || taken.length === 0 ? 'Take the sample' : 'Sample taken'}</span>}
    description={[row.number, isUrgent(item.priority) ? 'Urgent' : null, asked && waited ? `waiting ${waited}` : null].filter(Boolean).join(' · ')}>
    {personBanner(person)}
    {row.swap ? <MaySwapped requestId={row.requestId} from="Back to the test" /> : null}
    {read.error ? <Alert intent="error" title="Couldn’t load this request" action={<Button size="sm" icon={RotateCcw} onClick={read.reload}>Try again</Button>}>{read.error}</Alert> : null}
    {read.status === 'off' ? <Alert intent="warning">Requests of people who walk in can’t be opened here yet.</Alert> : null}
    {read.status === 'loading' && !request ? <p role="status" className="m-0 text-[0.875rem] text-ink-3">Loading…</p> : null}
    <div role="status" aria-live="polite">{did ? <p className="m-0 inline-flex items-center gap-2 text-[0.9375rem] font-medium text-success-ink"><Check className="size-4 shrink-0" aria-hidden />{did.text}</p> : null}</div>
    {did?.late ? <Alert intent="warning">Drawn more than 24 hours ago. Is the time right?</Alert> : null}
    {again.length > 0 ? <Alert intent="warning" live={false} title="A new sample is needed"
      action={next ? <Button size="sm" icon={Phone} to={callAddress({ workItemId: item.id, about: next.about })}>{callWord(row)}</Button> : undefined}>
      {again.map(test => test.testName).join(', ')}: the last sample can’t be used. The new one costs nothing extra.{call ? <> If they have gone home, call them: <span className="whitespace-nowrap font-medium tabular">{call}</span>.</> : ' There is no phone number on this request.'}
    </Alert> : null}
    {tooYoung.length > 0 ? <Alert intent="warning" live={false}>{tooYoung.map(test => test.testName).join(', ')}: not taken at the counter at this age. {permissions.includes('lab.walk-in.create') ? `Cancel ${tooYoung.length === 1 ? 'it' : 'them'} on the request,` : 'Ask a colleague who takes requests to cancel it:'} <RequestLink requestId={row.requestId} number={row.number} />.</Alert> : null}

    {request && asked && !collects ? <Card><p className="m-0 p-5 text-[0.9375rem] text-ink-2">Your role can’t take samples. Ask a colleague who can.</p></Card> : null}
    {request && asked && collects ? <form noValidate className="flex flex-col gap-5" onSubmit={(event: FormEvent) => { event.preventDefault(); void take(receives ? 'received' : 'only') }}>
      <Card>
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-5">
          <legend className="float-left mb-1 w-full p-0 text-title-3 text-ink">{child ? `Ask ${child.name} to say the child’s name and ${birth}.` : `Ask them to say their name and ${birth}.`}</legend>
          {problem && ['person', 'slip', 'paper'].includes(problem.box) ? <p id="lab-take-checks-wrong" className="m-0 text-[0.875rem] font-medium text-danger-ink">{problem.text}</p> : null}
          {tick('person', `Said name and ${birth}`)}
          {tick('slip', 'Slip signed')}
          {paper ? tick('paper', 'Compared with the paper') : null}
        </fieldset>
      </Card>

      <Card>
        <CardHeader as="h2" title={<span id="lab-take-tests" tabIndex={-1} className="outline-none">Tubes</span>} description={waiting.length > 1 ? 'Untick what you don’t take now. It stays in the list.' : undefined} />
        <div className="flex flex-col divide-y divide-line px-5">
          {errorAt('tests') ? <p role="alert" className="m-0 py-3 text-[0.875rem] font-medium text-danger-ink">{errorAt('tests')}</p> : null}
          {byTube(waiting).map(({ key, tube, tests }) => {
            const listed = tube ?? tests[0]!.workItemId, other = draft.tubes[listed], box = `lab-take-tube-${tests[0]!.workItemId}`
            return <div key={key} role="group" aria-label={tube ?? 'Tube not listed'} className="flex flex-col gap-2 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="m-0 text-[0.9375rem] font-semibold text-ink">{tube ?? 'No tube is listed for this test'}</p>
                <Button id={`${box}-open`} size="sm" onClick={() => { const { [listed]: _, ...rest } = draft.tubes; set({ tubes: other === undefined ? { ...rest, [listed]: '' } : rest }); focus(other === undefined ? box : `${box}-open`) }}>
                  {other === undefined ? tube ? 'Another tube' : 'Name the tube' : tube ? 'The listed tube' : 'Don’t name it'}<span className="sr-only">: {tests.map(test => test.testName).join(', ')}</span></Button>
              </div>
              {other !== undefined ? <Field label="Which tube did you use?" htmlFor={box} hint={tube ? 'Leave it empty if it was the listed one.' : undefined} hintId={`${box}-hint`}>
                <Input id={box} value={other} maxLength={120} autoComplete="off" className="h-11" aria-describedby={tube ? `${box}-hint` : undefined} onChange={event => set({ tubes: { ...draft.tubes, [listed]: event.target.value } })} />
              </Field> : null}
              {tests.map(test => <div key={test.workItemId} className="flex flex-col gap-2">
                {waiting.length > 1 || draft.boxes ? <Tick id={`lab-take-test-${test.workItemId}`} on={!draft.left.includes(test.workItemId)}
                    onTick={on => set({ boxes: true, left: on ? draft.left.filter(id => id !== test.workItemId) : [...draft.left, test.workItemId] })}>{test.testName}</Tick>
                  : <p className="m-0 text-[0.9375rem] text-ink">{test.testName}</p>}
                {kinds.has(test.workItemId) ? <Field label={`Kind of sample for ${test.testName}`} htmlFor={`lab-take-kind-${test.workItemId}`} error={errorAt(`kind-${test.workItemId}`)} errorId={`lab-take-kind-${test.workItemId}-wrong`}>
                  <Input id={`lab-take-kind-${test.workItemId}`} value={draft.kinds[test.workItemId] ?? ''} maxLength={120} autoComplete="off" className="h-11" placeholder="Blood, urine, swab…" {...marked(`kind-${test.workItemId}`)}
                    onChange={event => set({ kinds: { ...draft.kinds, [test.workItemId]: event.target.value } })} />
                </Field> : null}
              </div>)}
            </div>
          })}
        </div>
      </Card>

      <Card>
        <CardHeader as="h2" title="About the sample" description="What isn’t asked prints as “Not given”." />
        <div className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
            <span aria-hidden="true" className="text-[0.9375rem] text-ink">Drawn by</span>
            <Segmented ariaLabel="Drawn by" value={draft.by} onChange={by => set({ by })} options={[{ value: 'me', label: 'Me' }, { value: 'other', label: 'Someone else' }]} />
          </div>
          {draft.by === 'other' ? <Field label="Name of who drew it" htmlFor="lab-take-drawer" error={errorAt('drawer')} errorId="lab-take-drawer-wrong">
            <Input id="lab-take-drawer" value={draft.drawer} maxLength={120} autoComplete="off" className="h-11" {...marked('drawer')} onChange={event => set({ drawer: event.target.value })} />
          </Field> : null}
          <Field label="When it was taken" htmlFor="lab-take-taken" optional error={errorAt('taken')} errorId="lab-take-taken-wrong" hintId="lab-take-taken-hint"
            hint={hoursAgo > 24 ? <strong className="font-medium text-ink">Drawn more than 24 hours ago. Is the time right?</strong> : 'Only for a sample taken earlier. Leave it empty if you take it now.'}>
            <Input id="lab-take-taken" type="datetime-local" value={draft.taken} {...timeLimits} className="h-11" {...marked('taken')} {...(errorAt('taken') ? {} : { 'aria-describedby': 'lab-take-taken-hint' })}
              onChange={event => set({ taken: event.target.value })} />
          </Field>
          {draft.taken && receives ? <Field label="When it was received" htmlFor="lab-take-receivedAt" optional error={errorAt('receivedAt')} errorId="lab-take-receivedAt-wrong" hint="Leave it empty if you receive it now." hintId="lab-take-receivedAt-hint">
            <Input id="lab-take-receivedAt" type="datetime-local" value={draft.receivedAt} {...timeLimits} className="h-11" {...marked('receivedAt')} {...(errorAt('receivedAt') ? {} : { 'aria-describedby': 'lab-take-receivedAt-hint' })}
              onChange={event => set({ receivedAt: event.target.value })} />
          </Field> : null}
          <Question ask="Are they fasting?" value={draft.fasting} onAnswer={fasting => set({ fasting })} />
          <Field label="Medicines they take" htmlFor="lab-take-medicines" optional>
            <Input id="lab-take-medicines" value={draft.medicines} maxLength={300} autoComplete="off" className="h-11" onChange={event => set({ medicines: event.target.value })} />
          </Field>
          {facts.asksPregnancy ? <>
            <Question ask="Are they pregnant?" value={draft.pregnant} onAnswer={pregnant => set({ pregnant })} />
            <Field label="First day of the last period" htmlFor="lab-take-period" optional error={errorAt('period')} errorId="lab-take-period-wrong">
              <Input id="lab-take-period" type="date" value={draft.period} max={lagosDay()} className="h-11" {...marked('period')} onChange={event => set({ period: event.target.value })} />
            </Field>
          </> : null}
        </div>
      </Card>

      {refused ? <Refused text={refused} /> : null}
      <FormActions>
        {receives ? <Button size="lg" icon={Droplet} aria-busy={sending === 'only' || undefined} aria-disabled={sending !== null || undefined} onClick={() => void take('only')}>{sending === 'only' ? 'Saving…' : 'Drawn, not received yet'}</Button> : null}
        <Button type="submit" variant="primary" size="lg" icon={receives ? PackageCheck : Droplet} aria-busy={(sending !== null && sending !== (receives ? 'only' : null)) || undefined} aria-disabled={sending !== null || undefined}>
          {sending && (sending === 'received' || !receives) ? 'Saving…' : receives ? 'Drawn and received' : 'Drawn'}</Button>
      </FormActions>
    </form> : null}
    {/* The form is gone with its words: what was refused is still said. */}
    {refused && !(asked && collects) ? <Refused text={refused} /> : null}

    {request && taken.length > 0 ? <Card>
      <CardHeader as="h2" title="Taken" actions={<Button id="lab-take-labels" icon={Printer} onClick={() => print('label', <Labels labels={tubeLabels(request, person, taken)} />)}>
        {byTube(taken).length > 1 ? 'Print labels' : 'Print label'}</Button>} />
      <div className="flex flex-col divide-y divide-line px-5">
        {notPrinted}
        {byTube(taken).map(({ tube, tests }) => <div key={tests[0]!.workItemId} className="flex flex-wrap items-start justify-between gap-3 py-4">
          <div className="min-w-0 flex-[1_1_14rem]">
            <p className="m-0 text-[0.9375rem] font-semibold text-ink break-words">{tests.map(test => test.testName).join(', ')}</p>
            <p className="m-0 text-[0.875rem] text-ink-2 break-words">{[tube, `drawn ${formatDateTime(tests[0]!.sample!.collectedAt)}${tests[0]!.sample!.drawnBy ? ` by ${tests[0]!.sample!.drawnBy}` : ''}`].filter(Boolean).join(' · ')}</p>
          </div>
          {permissions.includes('lab.specimen.reject') && tests.every(test => !test.resultId) ? <SampleNoGood facilityId={facilityId} requestId={row.requestId} tests={tests} known={request.tests} subject={subject}
            onSaved={(ids, swap) => {
              read.reload(); onChanged(); setRefused('')
              if (swap && toWhoseSample(row.requestId)) return
              if (ids.length === 0) { unsure.current = true; return }
              addHere(ids.map(id => [id, 'no good']))
              setNotice({ text: 'Marked as no good. A new sample is needed.' }); focus('lab-record-title')
            }} /> : null}
        </div>)}
      </div>
      {!asked ? <div className="border-t border-line p-5"><FormActions sticky={false}>
        <Button to={backTo}>Back to the work list</Button>
        <Button variant="primary" iconRight={ArrowRight} onClick={() => onGoOn((taken.find(test => test.workItemId === item.id) ?? taken[0]!).workItemId)}>Go on to the test</Button>
      </FormActions></div> : null}
    </Card> : null}

    {request ? <Card>
      <CardHeader as="h2" title="Request" actions={bill !== undefined ? <RequestBill bill={bill} onTake={onTakePayment && billOwing(bill) ? onTakePayment : undefined} /> : undefined} />
      <DescriptionList items={[
        ['Request', <RequestLink requestId={row.requestId} number={request.request.number} />],
        ['Phone', call ?? 'None'],
        child ? ['Adult', `${child.name} (${child.relation})`] : null,
        paper ? ['Doctor’s paper', [paper.prescriberName, paper.facilityName, paper.writtenOn ? formatDate(paper.writtenOn) : null].filter(Boolean).join(', ')] : null,
        request.request.clinicalNote ? ['Clinical note', <span className="whitespace-pre-line break-words">{request.request.clinicalNote}</span>] : null,
      ]} />
    </Card> : null}
    {area}
  </FormPage>
}

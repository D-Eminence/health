import { formatDate, formatPhone, formatTime, formatTimeOrDateTime, lagosDay } from '@hid/ui/display'
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { Check, Phone, RotateCcw } from 'lucide-react'
import { Segmented } from '../../../kasuwa/interactive'
import { FormActions, FormPage } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, Field, Input, Textarea, cx } from '../../../kasuwa/ui'
import { staffApi, type LabResult } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { ageText, type CalledPerson, type CallHow, type LabCall, type LabCallInput, type WalkInRequest } from '../../../staff/labWalkIns'
import { isLostAnswer } from '../commerce/api'
import { labCounterOpen } from '../commerce/served'
import { reasonOf, useStillUnsure } from '../commerce/stillUnsure'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { useTabReturn } from '../commerce/useTabReturn'
import { useDeptAccess } from '../parts/access'
import { callAddress, callGroups, dueWords, mayWarn, saidWords, triedWords, useLabCalls, useNow, whoText, type CallGroup } from './calls'
import { CallRow } from './CallsCard'
import { ResultValue, takenMoment } from './labSteps'
import { personBanner } from './LabRequest'
import { Refused } from './Refused'
import { sexWord } from './stage'
import { Tick } from './Tick'
import { WALK_IN_BEFORE_THE_KEY, WALK_IN_WORDS, walkInAnswer } from './walkInAnswer'
import { useWalkInRequest } from './walkInRequest'
import { callText } from './walkInRow'

const WORK_LIST = '/provider/laboratory/work'

/** Somebody a call can go to, or come from. */
interface Who { readonly key: string; readonly person: CalledPerson; readonly name: string | null; readonly phone: string | null }

/**
 * Those the server names, in its order; the patient (or the adult with a child) also without a number, as they may be here,
 * once the request says which of the two; and a hospital that rings back.
 */
function peopleOf(call: LabCall, request: WalkInRequest | null): Who[] {
  const named = call.people.map((of, at) => ({ key: `${of.person}-${at}`, ...of }))
  const guardian = request?.details.guardian ?? null
  return [...named,
    ...(!request || named.some(({ person }) => person === 'patient' || person === 'guardian') ? []
      : [{ key: 'here', person: guardian ? 'guardian' as const : 'patient' as const, name: guardian ? guardian.name : call.name, phone: null }]),
    ...(call.about === 'critical' ? [{ key: 'hospital', person: 'hospital_doctor' as const, name: null, phone: null }] : [])]
}

/** What is chosen, ticked and typed about one call. Nothing is chosen or vouched for beforehand but that it was by phone. */
interface Draft {
  readonly who: string; readonly how: Exclude<CallHow, 'handed_on'>
  /** Who answered a phone call. */
  readonly came: '' | 'them' | 'else' | 'nobody'
  readonly identity: boolean; readonly said: boolean; readonly readBack: boolean; readonly repeated: boolean
  readonly contacting: '' | 'yes' | 'no'
  readonly note: string; readonly at: string
}
const EMPTY: Draft = { who: '', how: 'phone', came: '', identity: false, said: false, readBack: false, repeated: false, contacting: '', note: '', at: '' }
type Box = 'who' | 'came' | 'repeated' | 'identity' | 'said' | 'readBack' | 'contacting' | 'note' | 'at'
interface Problem { readonly box: Box; readonly text: string }

const DAYS_BACK = 7
const NOTE_MAX = 500
const isDoctor = (person: CalledPerson) => person === 'outside_doctor' || person === 'hospital_doctor'
/** Somebody who may only be asked to pass on that the patient calls: reaching them doesn't close a call. */
const passesOn = (person: CalledPerson) => person === 'second_contact' || person === 'other'
const words = (typed: string) => typed.trim().replace(/\s+/g, ' ')

/** What this call is, from what was chosen: whether somebody was reached who counts, and whether the result is said. */
function callOf(draft: Draft, who: Who | undefined, { sensitive, critical, swap }: { sensitive: boolean; critical: boolean; swap: boolean }) {
  const spoke = draft.how === 'in_person' || (draft.how === 'phone' && draft.came === 'them')
  const reached = spoke && who !== undefined && !passesOn(who.person)
  const quiet = (sensitive && draft.how !== 'in_person') || swap
  return { reached, quiet, saysResult: reached && critical && !quiet, asksDoctor: reached && who?.person === 'outside_doctor' }
}

function wrongWith(draft: Draft, who: Who | undefined, warn: boolean, call: ReturnType<typeof callOf>): Problem | null {
  const at = Date.parse(takenMoment(draft.at)), half = (document.getElementById('lab-call-at') as HTMLInputElement | null)?.validity.badInput === true
  if (warn && !draft.repeated) return { box: 'repeated', text: 'Repeat the test first.' }
  if (!who) return { box: 'who', text: 'Choose whom you call.' }
  if (draft.how === 'phone' && !draft.came) return { box: 'came', text: 'Choose what happened.' }
  if (call.reached && !draft.identity) return { box: 'identity', text: 'Ask this first, and tick it.' }
  if (call.saysResult && !draft.said) return { box: 'said', text: 'Tick each one you did.' }
  if (call.saysResult && !draft.readBack) return { box: 'readBack', text: 'Say the result and ask them to read it back.' }
  if (call.asksDoctor && !draft.contacting) return { box: 'contacting', text: 'Choose Yes or No.' }
  if (who.person === 'hospital_doctor' && words(draft.note).length < 2) return { box: 'note', text: 'Type who rang, and from which hospital.' }
  if (half) return { box: 'at', text: 'Enter the date and the time, or clear both.' }
  if (draft.at && !(at <= Date.now())) return { box: 'at', text: 'This time hasn’t come yet. Check it, and the date and time of this device.' }
  return draft.at && at < Date.now() - DAYS_BACK * 24 * 60 * 60_000 ? { box: 'at', text: 'More than 7 days ago.' } : null
}

function inputOf(draft: Draft, who: Who, { first, calls }: CallGroup, warn: boolean, { reached, saysResult, asksDoctor }: ReturnType<typeof callOf>): LabCallInput {
  return {
    about: warn ? 'warning' : first.about,
    tests: calls.map(({ workItemId, resultId, resultVersion }) => first.about === 'new_sample' ? { workItemId, resultId: null, resultVersion: null } : { workItemId, resultId, resultVersion }),
    how: draft.how, person: who.person, reached, identityChecked: reached && draft.identity,
    valueSaid: saysResult && draft.said, readBack: saysResult && draft.readBack,
    doctorIsContactingPatient: asksDoctor ? draft.contacting === 'yes' : null, testRepeated: warn ? draft.repeated : null,
    carriedOnBy: null, note: words(draft.note) || null, happenedAt: draft.at ? new Date(takenMoment(draft.at)).toISOString() : null,
  }
}

/** What a call is about. Who is asked for and what is said follow it, so a tick made for one thing says nothing of another. */
interface Stands { readonly about: string; readonly swap: boolean; readonly who: string; readonly tests: readonly string[] }
const isOther = (before: Stands, now: Stands) => before.about !== now.about || before.swap !== now.swap || before.who !== now.who
  || now.tests.some(test => !before.tests.includes(test))
const ONE_CLOSED = 'One of these tests needs no call any more. Look at what is left, then save again.'

/** One call (laboratory/calls/:work item/:what it is about), or the warning before a check (…/warn). */
export function Calls() {
  const { facilityId } = useDeptAccess()
  const [, id, about = ''] = /\/laboratory\/calls\/([^/]+)(?:\/([^/]+))?\/?$/.exec(useLocation().pathname) ?? []
  return id && facilityId && labCounterOpen(facilityId)
    ? <OneCall key={`${facilityId}:${id}:${about}`} facilityId={facilityId} workItemId={decodeURIComponent(id)} about={about === 'warn' ? 'critical' : about} early={about === 'warn'} /> : <Navigate replace to={WORK_LIST} />
}

function OneCall({ facilityId, workItemId, about, early }: {
  readonly facilityId: string; readonly workItemId: string; readonly about: string
  /** Opened to warn before the check. */
  readonly early: boolean
}) {
  const read = useLabCalls(facilityId)
  const now = useNow()
  const focus = useFocusById()
  const [draft, setDraft] = useState(EMPTY)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [refused, setRefused] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  /** The call as it was sent: what is asked stays on the page until it is known what became of it. */
  const [waiting, setWaiting] = useState<CallGroup | null>(null)
  const sent = useRef<{ readonly said: string; readonly key: string; readonly body: LabCallInput } | null>(null)
  const stillUnsure = useStillUnsure(WALK_IN_WORDS, WALK_IN_BEFORE_THE_KEY)
  /** This call is over; and the other calls about the same patient, as the server's last answer has them. */
  const [over, setOver] = useState(false)
  const [more, setMore] = useState<readonly LabCall[]>([])
  const [swapSaid, setSwapSaid] = useState(false)
  /** How often what there is to tell changed while the page was open. */
  const [changed, setChanged] = useState(0)
  const names = useId()
  const gone = useRef(false)
  useLayoutEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  useLayoutEffect(() => focus('lab-call-title', true), [focus])

  const listed = callGroups(read.data?.items ?? []).filter(({ calls }) => calls.some(call => call.workItemId === workItemId))
  const group = over ? null : waiting ?? listed.find(({ first: of }) => of.about === about) ?? listed[0] ?? null
  const first = group?.first ?? null
  const request = useWalkInRequest(facilityId, first?.requestId ?? null)
  const details = request.data?.details ?? null
  // Perhaps somebody else's sample: whatever became of the result, they are warned, and the value isn't said.
  const swap = first?.about === 'critical' && (swapSaid || Boolean(request.data?.swap))
  const warn = early || swap
  // Checked or released meanwhile, or not yet, or warned: what is to be done is another thing than this page's.
  const callable = first !== null && (swap ? !first.warned : early ? first.about === 'critical' && first.state === 'check_first' && !first.warned : first.state !== 'check_first' && first.state !== 'release_first')
  const people = first ? peopleOf(first, request.data) : []
  const who = people.find(({ key }) => key === draft.who)
  const facts = { sensitive: first?.sensitive === true, critical: first?.about === 'critical', swap }
  const call = callOf(draft, who, facts)
  const due = first && dueWords(first, now), tried = first && triedWords(first, now)
  const born = details?.dateOfBirth ? formatDate(details.dateOfBirth) : details?.age ? ageText(details.age) : null
  const birth = details?.dateOfBirth ? 'date of birth' : details?.age ? 'age' : 'date of birth or age'

  const shown = group !== null && callable
  const stands: Stands | null = first && details ? { about: first.about, swap, who: JSON.stringify([first.name, born, details.guardian?.name ?? null]),
    tests: group!.calls.map(({ workItemId: of, resultId, resultVersion }) => JSON.stringify([of, resultId, resultVersion])) } : null
  const standing = stands && JSON.stringify(stands), held = waiting !== null
  const before = useRef<Stands | null>(null)
  useLayoutEffect(() => {
    // While it isn't known what became of a press, the page stays as it was sent.
    if (!standing || held) return
    const now = JSON.parse(standing) as Stands, was = before.current
    before.current = now
    if (!was || !isOther(was, now)) return
    setDraft(current => ({ ...EMPTY, who: current.who, how: current.how, note: current.note, at: current.at }))
    setProblem(null); setRefused(''); setNotice(''); setChanged(times => times + 1)
  }, [standing, held])
  // The form can go while somebody is in it: a colleague was first.
  const wasShown = useRef(false)
  useLayoutEffect(() => {
    if (wasShown.current && !shown) focus('lab-call-title', true)
    wasShown.current = shown
  }, [shown, focus])
  const [had, setHad] = useState(false)
  if (shown && !had) setHad(true)
  // Back from the phone: the list reads itself again, and who they are may have been corrected.
  useTabReturn(() => { if (!held) request.reload() })

  function set(patch: Partial<Draft>) {
    if (busy) return
    setProblem(null); setRefused(''); setNotice('')
    setDraft(current => ({ ...current, ...patch }))
  }
  function goTo(wrong: Problem) { setProblem(wrong); focus(wrong.box === 'who' ? `lab-call-who-${people[0]?.key}` : `lab-call-${wrong.box}`) }

  async function save() {
    if (busy || !group) return
    setRefused(''); setNotice('')
    const wrong = wrongWith(draft, who, warn, call)
    if (call.reached && !details && (wrong?.box !== 'repeated')) { setRefused('Who is speaking can’t be checked until the request is loaded. Save it then.'); return }
    if (wrong) { goTo(wrong); return }
    setProblem(null)
    const body = inputOf(draft, who!, group, warn, call), said = JSON.stringify(body)
    const sending = sent.current?.said === said ? sent.current : { said, key: crypto.randomUUID(), body }
    setBusy(true); setWaiting(group)
    const result = await walkInAnswer(staffApi.saveLabCall(facilityId, group.first.requestId, sending.body, sending.key))
    const unsure = stillUnsure(sending.key, result)
    sent.current = unsure ? sending : null
    if (gone.current) return
    setBusy(false)
    if (result.ok) {
      const ours = (of: LabCall) => of.about === group.first.about && group.calls.some(mine => mine.workItemId === of.workItemId)
      const open = result.data.calls.some(ours), others = result.data.calls.filter(of => !ours(of))
      setNotice(!open ? others.length > 0 ? 'Saved. There is more about this patient.' : 'Saved. Nothing more to call about here.'
        : !warn ? 'Saved. This stays on the list until they are reached.' : call.reached ? 'The warning is saved.' : 'Saved. They aren’t warned yet.')
      setDraft(EMPTY); setWaiting(null); setChanged(0); setOver(!open); setMore(call.reached ? others : [])
      // What the server says is open now, until the list is read again.
      const rest = (read.data?.items ?? []).filter(({ requestId }) => requestId !== group.first.requestId)
      read.replace({ items: [...result.data.calls, ...rest] }); read.reload()
      focus('lab-call-title')
      return
    }
    if (unsure) { setRefused(`We don’t know yet if this was saved. ${isLostAnswer(result) ? '' : `${reasonOf(result)} `}Press the same button again: it can’t be saved twice.`); return }
    setWaiting(null)
    if (result.notAvailable) { setRefused('Calls can’t be saved here yet.'); return }
    if (result.code === 'TIME_NOT_ALLOWED') { goTo({ box: 'at', text: result.error }); return }
    if (result.code === 'SWAP_OPEN') setSwapSaid(true)
    setRefused(result.code === 'CALL_NOT_OPEN' && group.calls.length > 1 ? ONE_CLOSED : result.code === 'WARNING_TOO_EARLY' && result.allowedAt ? `${result.error} A warning is possible from ${formatTimeOrDateTime(result.allowedAt)}.` : result.error)
    // There is a newer result, or a colleague was there first: what is true now is read.
    if (result.status === 404 || result.status === 409) { read.reload(); request.reload() }
  }

  const error = (box: Box) => problem?.box === box ? problem.text : undefined
  const tick = (box: 'repeated' | 'identity' | 'said' | 'readBack', label: string) => <div className="flex flex-col gap-1">
    {error(box) ? <p id={`lab-call-${box}-wrong`} className="m-0 text-[14px] font-medium text-danger-ink">{error(box)}</p> : null}
    <Tick id={`lab-call-${box}`} on={draft[box]} describedBy={error(box) ? `lab-call-${box}-wrong` : undefined} onTick={on => set({ [box]: on })}>{label}</Tick>
  </div>
  const tests = group?.calls.map(({ testName }) => testName).join(', ') ?? ''
  const noteLabel = who?.person === 'hospital_doctor' ? 'Who rang, and from which hospital?' : 'Note'
  const say = first ? saidWords(first.say, request.data?.laboratory?.phone ? formatPhone(request.data.laboratory.phone) : null) : []
  // What is asked and said on the call stays in view until it is clear that nobody was there to hear it.
  const talks = who && draft.how !== 'message' && draft.came !== 'else' && draft.came !== 'nobody'
  // What was wrong with a call that is gone altogether is no longer the point.
  const refusal = refused === ONE_CLOSED && !first ? WALK_IN_WORDS.CALL_NOT_OPEN! : refused

  return <FormPage wide back={{ to: WORK_LIST, label: 'Back to the work list' }} title={<span id="lab-call-title" tabIndex={-1} className="outline-none">{warn ? 'Warn the patient' : 'Call the patient'}</span>}
    description={first ? `${first.number} · ${tests}` : undefined}>
    {first ? personBanner({ name: first.name, age: details?.age ? ageText(details.age) : null, sex: sexWord(details?.sex), dateOfBirth: details?.dateOfBirth ?? null, hidText: 'No Health ID' }) : null}
    {read.error ? <Alert intent="error" title="Couldn’t load the calls" action={<Button size="sm" icon={RotateCcw} onClick={read.reload}>Try again</Button>}>{read.error}</Alert> : null}
    {request.error ? <Alert intent="error" title="Couldn’t load this request" action={<Button size="sm" icon={RotateCcw} onClick={request.reload}>Try again</Button>}>{request.error}</Alert> : null}
    {read.status === 'off' ? <Alert intent="warning">Calls can’t be opened here yet.</Alert> : null}
    {read.status === 'loading' && !read.data ? <p role="status" className="m-0 text-[14px] text-ink-3">Loading…</p> : null}
    <div role="status" aria-live="polite">{notice ? <p className="m-0 inline-flex items-center gap-2 text-[15px] font-medium text-success-ink"><Check className="size-4 shrink-0" aria-hidden />{notice}</p> : null}</div>
    {first ? <Alert intent={first.about === 'critical' ? 'error' : 'warning'} live={false} title={first.state === 'check_first' ? 'Critical, and not checked yet.' : callText(first)}>
      {[due?.text, tried, first.carriedOnBy ? `${first.carriedOnBy} goes on with this.` : null, first.warned ? 'The patient was warned.' : null].filter(Boolean).join(' ')}</Alert>
      : read.data && !refused && !notice ? <Alert intent="info" live={had}>Nothing to call about any more.</Alert> : null}
    {more.length > 0 ? <Card aria-labelledby="lab-call-more">
      <CardHeader as="h2" titleId="lab-call-more" title="Also about this patient" />
      <ul aria-labelledby="lab-call-more" className="m-0 list-none divide-y divide-line p-0">{callGroups(more).map(of => <CallRow key={of.key} group={of} now={now} />)}</ul>
    </Card> : null}
    {changed > 0 && shown ? <Refused key={changed} focused text="What there is to tell changed while this page was open. Look at it again, then tick what you did." /> : null}
    {swap && shown ? <Alert intent="warning">It may be someone else’s sample. Warn them without the value.</Alert> : null}

    {first && !callable ? <Card><div className="flex flex-col items-start gap-4 p-5">
      <p className="m-0 text-[15px] text-ink-2">{swap ? 'The patient was warned. Say no value until it is clear whose sample it is.' : first.state === 'release_first' ? 'Release the result first, then call.' : first.state !== 'check_first' ? 'The result is checked: make the full call.' : first.warned ? 'Check the result as soon as you can, then make the full call.' : 'Check the result first.'}</p>
      <div className="flex flex-wrap gap-2">
        {!swap && first.state === 'check_first' && mayWarn(first, now) ? <Button icon={Phone} to={callAddress(first, true)}>Warn the patient</Button> : null}
        <Button variant="primary" to={swap || first.state === 'check_first' || first.state === 'release_first' ? `${WORK_LIST}/${encodeURIComponent(first.workItemId)}` : callAddress(first)}>
          {swap ? 'Open the test' : first.state === 'release_first' ? 'Release it' : first.state === 'check_first' ? 'Check it' : 'Go to the call'}</Button>
      </div>
    </div></Card> : null}

    {group && first && callable ? <form noValidate className="flex flex-col gap-5" onSubmit={(event: FormEvent) => { event.preventDefault(); void save() }}>
      {warn ? <Card><div className="flex flex-col gap-2 p-5"><h2 className="m-0 text-title-3 text-ink">Repeat the test first.</h2>{tick('repeated', 'The test was repeated')}</div></Card> : null}
      <Card>
        <fieldset aria-describedby={error('who') ? 'lab-call-who-wrong' : undefined} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-5">
          <legend className="float-left mb-1 w-full p-0 text-title-3 text-ink">Whom do you call?</legend>
          {error('who') ? <p id="lab-call-who-wrong" className="m-0 text-[14px] font-medium text-danger-ink">{error('who')}</p> : null}
          {people.map(of => <WhoRow key={of.key} group={names} who={of} chosen={draft.who === of.key} describedBy={error('who') ? 'lab-call-who-wrong' : undefined}
            onChoose={() => set({ who: of.key, ...(of.person === 'hospital_doctor' ? { how: 'phone' } : {}), came: '', identity: false, said: false, readBack: false, contacting: '' })} />)}
        </fieldset>
        {who && who.person !== 'hospital_doctor' ? <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line p-5">
          <span aria-hidden="true" className="text-[15px] text-ink">How</span>
          <Segmented ariaLabel="How" value={draft.how} onChange={how => set({ how, came: '' })} options={[{ value: 'phone', label: 'By phone' }, { value: 'in_person', label: 'In person' }, { value: 'message', label: 'A message' }]} />
        </div> : null}
      </Card>

      {who && draft.how === 'message' ? <Card><p className="m-0 p-5 text-[15px] text-ink">Write only that they should call the laboratory. Write no test and no result.</p></Card> : null}
      {talks && passesOn(who.person) ? <Card><p className="m-0 p-5 text-[15px] text-ink">Ask only that the patient calls the laboratory. Say no test and no result.</p></Card> : null}
      {talks && !passesOn(who.person) && !details ? <Card><p role="status" className="m-0 p-5 text-[15px] text-ink">{request.status === 'loading' ? 'Loading who they are…' : 'Who is speaking can’t be checked until the request is loaded.'} Say nothing yet.</p></Card> : null}
      {talks && !passesOn(who.person) && details ? <Card>
        <CardHeader as="h2" title={draft.how === 'in_person' ? 'What you say' : 'On the phone'} />
        <ol className="m-0 flex list-none flex-col gap-5 p-5">
          <Part title={isDoctor(who.person) ? 'Ask who is speaking, and which patient it is about.' : who.person === 'guardian' ? 'Ask who is speaking. They say the child’s name too.' : 'Ask who is speaking.'}>
            <p className="m-0 text-[15px] text-ink-2">The name and the {birth} must match: <strong className="font-semibold text-ink">{[first.name, born].filter(Boolean).join(', ')}</strong>. Until then, say nothing.</p>
            {tick('identity', isDoctor(who.person) ? `Said who they are, and the patient’s name and ${birth}` : who.person === 'guardian' ? `Said the child’s name and ${birth}` : `Said name and ${birth}`)}
          </Part>
          <Part title="Then say:">
            {facts.sensitive && draft.how === 'in_person' ? <p className="m-0 text-[15px] font-medium text-ink">Talk in private first.</p> : null}
            {say.map(sentence => <p key={sentence} className="m-0 border-l-2 border-line-strong pl-3 text-[16px] text-ink">{sentence}</p>)}
            {call.quiet ? <p className="m-0 text-[15px] font-medium text-danger-ink">{facts.sensitive && draft.how !== 'in_person' ? 'Don’t say the test or the result by phone.' : 'Don’t say the value.'}</p>
              : first.about === 'critical' ? <>
                {group.calls.map(of => <CallValue key={of.workItemId} facilityId={facilityId} call={of} />)}
                {tick('said', 'Said the result')}
                {tick('readBack', 'They read it back')}
              </> : null}
          </Part>
          {who.person === 'outside_doctor' ? <Part title="Ask the doctor:">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
              <span aria-hidden="true" className="text-[15px] text-ink">Are you contacting the patient now?</span>
              <Segmented id="lab-call-contacting" ariaLabel="Are you contacting the patient now?" errorId={error('contacting') ? 'lab-call-contacting-wrong' : undefined} value={draft.contacting} onChange={contacting => set({ contacting })}
                options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />
            </div>
            {error('contacting') ? <p id="lab-call-contacting-wrong" className="m-0 text-[14px] font-medium text-danger-ink">{error('contacting')}</p> : null}
          </Part> : null}
        </ol>
      </Card> : null}

      {who ? <Card>
        <div className="flex flex-col gap-4 p-5">
          {draft.how === 'phone' ? <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
              <span aria-hidden="true" className="text-[15px] text-ink">What happened?</span>
              <Segmented id="lab-call-came" ariaLabel="What happened?" errorId={error('came') ? 'lab-call-came-wrong' : undefined} value={draft.came} onChange={came => set({ came })}
                options={passesOn(who.person) ? [{ value: 'else', label: 'They answered' }, { value: 'nobody', label: 'Nobody answered' }]
                  : who.person === 'hospital_doctor' ? [{ value: 'them', label: 'Spoke to them' }, { value: 'else', label: 'Somebody else spoke' }]
                    : [{ value: 'them', label: 'Spoke to them' }, { value: 'else', label: 'Somebody else answered' }, { value: 'nobody', label: 'Nobody answered' }]} />
            </div>
            {error('came') ? <p id="lab-call-came-wrong" className="m-0 text-[14px] font-medium text-danger-ink">{error('came')}</p> : null}
          </div> : null}
          <Field label={noteLabel} htmlFor="lab-call-note" optional={who.person !== 'hospital_doctor'} error={error('note')} errorId="lab-call-note-wrong">
            <Textarea id="lab-call-note" rows={2} value={draft.note} maxLength={NOTE_MAX} aria-invalid={error('note') ? true : undefined} aria-describedby={error('note') ? 'lab-call-note-wrong' : undefined}
              onChange={event => set({ note: event.target.value })} />
          </Field>
          <Field label="When it was" htmlFor="lab-call-at" optional hint="Only for a call made earlier. Leave it empty if it was now." hintId="lab-call-at-hint" error={error('at')} errorId="lab-call-at-wrong">
            <Input id="lab-call-at" type="datetime-local" value={draft.at} min={`${lagosDay(Date.now() - DAYS_BACK * 24 * 60 * 60_000)}T00:00`} max={`${lagosDay()}T${formatTime(Date.now())}`} className="h-11"
              aria-invalid={error('at') ? true : undefined} aria-describedby={error('at') ? 'lab-call-at-wrong' : 'lab-call-at-hint'} onChange={event => set({ at: event.target.value })} />
          </Field>
        </div>
      </Card> : null}

      {refused ? <Refused text={refused} /> : null}
      <FormActions>
        <Button type="submit" variant="primary" size="lg" icon={Check} aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Saving…' : 'Save'}</Button>
      </FormActions>
    </form> : null}
    {refused && !shown ? <Refused text={refusal} focused /> : null}
    {read.data && !first ? <FormActions sticky={false}><Button variant="primary" to={WORK_LIST}>Back to the work list</Button></FormActions> : null}
  </FormPage>
}

/** One thing to do on the call, in the order it is done. */
function Part({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return <li className="flex flex-col gap-2"><p className="m-0 text-[15px] font-semibold text-ink">{title}</p>{children}</li>
}

/** Somebody to call: one to choose, with the number beside it to press. */
function WhoRow({ group, who, chosen, describedBy, onChoose }: { readonly group: string; readonly who: Who; readonly chosen: boolean; readonly describedBy: string | undefined; readonly onChoose: () => void }) {
  const id = `lab-call-who-${who.key}`
  const name = who.person === 'hospital_doctor' ? 'A hospital’s doctor who rings us' : who.name ?? whoText(who.person)
  return <div className={cx('flex flex-wrap items-center gap-x-3 rounded-lg ring-1 ring-inset', chosen ? 'bg-brand-soft ring-brand/40' : 'bg-surface ring-line-strong')}>
    <label htmlFor={id} className="flex min-h-12 min-w-0 flex-[1_1_14rem] cursor-pointer items-center gap-3 px-3 py-2">
      <input id={id} type="radio" name={`lab-call-who-${group}`} checked={chosen} aria-describedby={describedBy} onChange={onChoose} className="m-0 size-5 shrink-0 cursor-pointer accent-[var(--color-brand)]" />
      <span className="min-w-0 text-[15px] text-ink [overflow-wrap:anywhere]">{name}{who.person === 'hospital_doctor' ? null : <span className="text-ink-2">, {whoText(who.person)}</span>}</span>
    </label>
    {who.phone ? <a href={`tel:${who.phone}`} className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap px-3 text-[15px] font-medium text-brand-ink underline underline-offset-2 tabular">
      <Phone className="size-4" aria-hidden />{formatPhone(who.phone)}</a> : who.person === 'hospital_doctor' ? null : <span className="px-3 text-[14px] text-ink-3">No phone number</span>}
  </div>
}

/** The result to say, as it was released: the version the call is about. */
function CallValue({ facilityId, call }: { readonly facilityId: string; readonly call: LabCall }) {
  const read = useCommerceRead<LabResult>(call.resultId ? `lab-call-result:${facilityId}:${call.resultId}:${call.resultVersion}` : null, () => walkInAnswer(staffApi.labResultHistory(facilityId, call.resultId!)))
  return <div className="flex flex-col gap-1 rounded-lg bg-subtle px-3 py-2">
    <p className="m-0 text-[14px] text-ink-2">{call.testName}</p>
    {read.data ? <ResultValue result={read.data} version={call.resultVersion ?? undefined} /> : read.status === 'loading' ? <span role="status" className="text-[14px] text-ink-3">Loading…</span>
      : <span className="flex flex-wrap items-center gap-2 text-[14px] text-danger-ink">Couldn’t load the result.<Button size="sm" icon={RotateCcw} onClick={read.reload}>Try again</Button></span>}
  </div>
}

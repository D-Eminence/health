import { formatDate, formatPhone, formatTime, formatTimeOrDateTime, lagosDay } from '@hid/ui/display'
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { Check, Phone, RotateCcw } from 'lucide-react'
import { Segmented } from '../../../kasuwa/interactive'
import { FormActions, FormPage } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, Field, Input, Textarea, cx } from '../../../kasuwa/ui'
import { staffApi, type LabResult } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { ageOf, ageText, type CalledPerson, type CallHow, type LabCall, type LabCallInput, type ValueFor, type WalkInRequest } from '../../../staff/labWalkIns'
import { isLostAnswer } from '../commerce/api'
import { labCounterOpen } from '../commerce/served'
import { reasonOf, useStillUnsure } from '../commerce/stillUnsure'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { useTabReturn } from '../commerce/useTabReturn'
import { useDeptAccess } from '../parts/access'
import { surelyPrivate } from './asFile'
import { callAddress, callGroups, dueWords, inDoubt, mayWarn, isWatched, repeatFirst, saidWords, STEP_WORDS, stepOf, toHospital, triedWords, valueFor, warnableFrom, warnAddress, useEveryMinute, useLabCalls, useLasting, useNow, whoText, withAnswer, type CallGroup } from './calls'
import { CallRow } from './CallsCard'
import { ResultValue, takenMoment } from './labSteps'
import { revisionText } from './labText'
import { personBanner } from './LabRequest'
import { Refused } from './Refused'
import { ASK_WHO_SETTLES, useSettlesSwaps, WhoseSampleLink } from './MaySwapped'
import { sexWord } from './stage'
import { Tick } from './Tick'
import { WALK_IN_BEFORE_THE_KEY, WALK_IN_WORDS, walkInAnswer } from './walkInAnswer'
import { useWalkInRequest } from './walkInRequest'
import { callText } from './walkInRow'

const WORK_LIST = '/provider/laboratory/work'

/** Somebody a call can go to, or come from. */
interface Who { readonly key: string; readonly person: CalledPerson; readonly name: string | null; readonly phone: string | null }

/** Nobody agreed that the doctor on the paper is told. */
const notTheDoctor = (request: WalkInRequest | null) => request?.details.tellDoctor === false
/**
 * Those the server names, in its order, without a doctor who isn't to be told; the patient (or the adult with a child) also without
 * a number, as they may be here, once the request says which of the two; and a hospital that rings back.
 */
function peopleOf(call: LabCall, request: WalkInRequest | null): Who[] {
  const named = call.people.map((of, at) => ({ key: `${of.person}-${at}`, ...of })).filter(({ person }) => person !== 'outside_doctor' || !notTheDoctor(request))
  const guardian = request?.details.guardian ?? null
  return [...named,
    ...(!request || named.some(({ person }) => person === 'patient' || person === 'guardian') ? []
      : [{ key: guardian ? 'here-guardian' : 'here', person: guardian ? 'guardian' as const : 'patient' as const, name: guardian ? guardian.name : call.name, phone: null }]),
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
const NOTHING_READ: ReadonlySet<string> = new Set()
const UNCHANGED = { times: 0, here: false, apart: [] as readonly Told[] }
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
function callOf(draft: Draft, who: Who | undefined, { hears, critical, swap }: { hears: ValueFor; critical: boolean; swap: boolean }) {
  const spoke = draft.how === 'in_person' || (draft.how === 'phone' && draft.came === 'them')
  const reached = spoke && who !== undefined && !passesOn(who.person)
  /** The value is for the doctor on the paper alone, and this is somebody else. */
  const kept = hears === 'doctor' && who?.person !== 'outside_doctor'
  const quiet = kept || (hears === 'in_person' && draft.how !== 'in_person') || swap
  return { reached, kept, quiet, saysResult: reached && critical && !quiet, asksDoctor: reached && who?.person === 'outside_doctor' }
}

function wrongWith(draft: Draft, who: Who | undefined, repeat: boolean, call: ReturnType<typeof callOf>): Problem | null {
  const at = Date.parse(takenMoment(draft.at)), half = (document.getElementById('lab-call-at') as HTMLInputElement | null)?.validity.badInput === true
  if (repeat && !draft.repeated) return { box: 'repeated', text: 'Repeat the test first.' }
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

function inputOf(draft: Draft, who: Who, { first, calls }: CallGroup, { warn, repeat }: { warn: boolean; repeat: boolean }, { reached, saysResult, asksDoctor }: ReturnType<typeof callOf>): LabCallInput {
  return {
    about: warn ? 'warning' : first.about,
    tests: calls.map(({ workItemId, resultId, resultVersion }) => first.about === 'new_sample' ? { workItemId, resultId: null, resultVersion: null } : { workItemId, resultId, resultVersion }),
    how: draft.how, person: who.person, reached, identityChecked: reached && draft.identity,
    valueSaid: saysResult && draft.said, readBack: saysResult && draft.readBack,
    doctorIsContactingPatient: asksDoctor ? draft.contacting === 'yes' : null, testRepeated: repeat ? draft.repeated : null,
    carriedOnBy: null, note: words(draft.note) || null, happenedAt: draft.at ? new Date(takenMoment(draft.at)).toISOString() : null,
  }
}

/** What the page shows: one call, and the request it belongs to as it was read. */
interface Shown { readonly group: CallGroup | null; readonly request: WalkInRequest | null }
/** One call as it was sent, with what the page showed. */
interface Sending { readonly said: string; readonly key: string; readonly body: LabCallInput; readonly group: CallGroup; readonly request: WalkInRequest | null }

/** One test of a call, with the version of its result that is told. */
interface Told { readonly id: string; readonly name: string; readonly value: string }
/**
 * What a call is about. Who is asked for and what is said follow it, so a tick made for one thing says nothing of another.
 * `who`, and who `hears` the value, are null until the request is read. `people`: those the server names.
 */
interface Stands { readonly about: string; readonly tests: readonly Told[]; readonly people: readonly string[]; readonly who: string | null; readonly swap: boolean; readonly hears: string | null }
const isOther = (was: Stands, now: Stands) => was.about !== now.about || now.tests.some(test => !was.tests.some(({ id, value }) => id === test.id && value === test.value))
  || was.people.some(person => !now.people.includes(person))
  || was.swap !== now.swap
  || (was.who !== null && now.who !== null && (was.who !== now.who || was.hears !== now.hears))
const valueOf = ({ resultId, resultVersion }: LabCall) => `${resultId}:${resultVersion}`
/** One thing to tell about one test: a newer result is another. */
const tellOf = (call: LabCall) => JSON.stringify([call.about, call.workItemId, valueOf(call)])
/** What a press was refused about: a call, and where it stood. */
const pressed = ({ first, calls }: CallGroup) => JSON.stringify([first.state, inDoubt(first), ...calls.map(tellOf)])
const ONE_CLOSED = 'One of these tests needs no call any more. Look at what is left, then save again.'
const NOT_NEEDED = 'This call isn’t needed any more. There is more about this patient below.'
const WHO_FIRST = 'Who is speaking can’t be checked until the request is loaded. Save it then.'
const KEPT_NOT_SAVED = 'This call can’t be saved here yet. Still don’t say the result. Write down that you called, and tell whoever leads the laboratory.'
const SAY_FIRST = 'The result isn’t shown yet. Say it first, then save.'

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
  /** Why a press came to nothing, and about what (`pressed`): said only while that stands on the page. */
  const [refused, setRefused] = useState<{ readonly text: string; readonly of: string } | null>(null)
  /** What a save did, and what was left to tell then (tellOf). Said as long as it is so. */
  const [notice, setNotice] = useState<{ readonly did: 'over' | 'stays' | 'warned' | 'not warned' | 'newer'; readonly left: readonly string[] } | null>(null)
  const [busy, setBusy] = useState(false)
  /**
   * The press of which it isn't known yet what became: the page stays as it was then, and the same press sends the same call.
   * Whatever is changed after it is another call, about what is true by then.
   */
  const [doubt, setDoubt] = useState<Sending | null>(null)
  /** The keys of such presses, until another call is saved. */
  const keys = useRef(new Map<string, string>())
  const stillUnsure = useStillUnsure(WALK_IN_WORDS, WALK_IN_BEFORE_THE_KEY)
  /** The call shown last: its other tests are still to be told when one of them is closed. */
  const [last, setLast] = useState('')
  /** The results that are on the page to be read out. */
  const [values, setValues] = useState<ReadonlySet<string>>(new Set())
  /** The results under 18 that turned out to be private once they were read (valueOf). */
  const [told, setTold] = useState<ReadonlySet<string>>(new Set())
  /** The tests whose result the server refused to be said to them: kept from them while the page is open, whatever else is read. */
  const [notForThem, setNotForThem] = useState<ReadonlySet<string>>(new Set())
  /** How often what there is to tell changed while the page was open; whether that was about what stands `here`; and the tests that have a call of their own since. */
  const [changed, setChanged] = useState<{ readonly times: number; readonly here: boolean; readonly apart: readonly Told[] }>(UNCHANGED)
  /** The tests of this call that need none any more: a colleague was first. */
  const [over, setOver] = useState<readonly Told[]>([])
  const names = useId()
  useLayoutEffect(() => focus('lab-call-title', true), [focus])

  const listed = callGroups(read.data?.items ?? []), [lastRequest, lastAbout, ...lastTests] = last ? JSON.parse(last) as string[] : []
  const open = listed.find(({ first: of, calls }) => of.about === about && calls.some(call => call.workItemId === workItemId))
    ?? listed.find(({ first: of, calls }) => of.requestId === lastRequest && of.about === lastAbout && calls.some(call => lastTests.includes(call.workItemId)))
    ?? (notice?.did === 'over' ? null : listed.find(({ calls }) => calls.some(call => call.workItemId === workItemId))) ?? null
  const requestId = (doubt?.group ?? open)?.first.requestId ?? null
  const request = useLasting(requestId, useWalkInRequest(facilityId, requestId))
  const shows: Shown = doubt ?? { group: open, request: request.data }
  const { group } = shows, first = group?.first ?? null
  const details = shows.request?.details ?? null
  const showing = first ? JSON.stringify([first.requestId, first.about, ...group!.calls.map(call => call.workItemId)]) : last
  if (showing !== last) setLast(showing)
  /** What else is to be told about the same patient. */
  const more = listed.filter(of => of !== open && of.first.requestId === (first?.requestId ?? lastRequest))
  // Perhaps somebody else's sample: whatever became of the result, they are warned, and the value isn't said.
  const swap = first?.about === 'critical' && first.swapOpen
  const warn = early || swap, repeat = warn && first !== null && repeatFirst(first), step = first ? stepOf(first) : 'call'
  // Checked or released meanwhile, or not yet, or warned: what is to be done is another thing than this page's.
  const callable = first !== null && (warn ? mayWarn(first, now) : step === 'call')
  const settles = useSettlesSwaps()
  const people = first ? peopleOf(first, shows.request) : []
  const who = people.find(({ key }) => key === draft.who)
  /** Several tests are one call: what is kept of one of them is kept of all. `read`: what results say that are on the page. */
  const heardBy = (read: ReadonlySet<string>): ValueFor => {
    const each = group?.calls.map(of => notForThem.has(of.workItemId) ? 'doctor' : valueFor(of, shows.request, read.has(valueOf(of)))) ?? []
    return each.find(of => of === 'doctor') ?? each[0] ?? 'them'
  }
  const hears = heardBy(told)
  const call = callOf(draft, who, { hears, critical: first?.about === 'critical', swap })
  /** Who hears it isn't known before the result is read: nothing of it is said until then, and a call saved meanwhile says none of it. */
  const unread = group?.calls.some(of => isWatched(of, shows.request) && !values.has(valueOf(of))) === true
  const saying = { ...call, saysResult: call.saysResult && !unread }
  /** They hear that it is urgent and where to go, and no more. Before the check, or with somebody else's sample, the server's words say just that. */
  const urgent = (call.kept || unread) && !warn && first?.about === 'critical' && who !== undefined && !isDoctor(who.person)
  const warnFrom = first?.about === 'critical' && !first.warned && !mayWarn(first, now) && (step === 'check' || step === 'settle') ? warnableFrom(first) : null
  const due = first && dueWords(first, now), tried = first && triedWords(first, now)
  const age = details && ageOf(details)
  const born = details?.dateOfBirth ? formatDate(details.dateOfBirth) : age ? ageText(age) : null
  const birth = details?.dateOfBirth ? 'date of birth' : age ? 'age' : 'date of birth or age'

  const shown = group !== null && callable
  const stands: Stands | null = first ? { about: first.about, tests: group!.calls.map(call => ({ id: call.workItemId, name: call.testName, value: valueOf(call) })),
    people: first.people.map(({ person, name }) => JSON.stringify([person, name])), who: details && JSON.stringify([first.name, born, details.guardian?.name ?? null, notTheDoctor(shows.request)]), swap: inDoubt(first), hears: details && heardBy(NOTHING_READ) } : null
  const standing = stands && JSON.stringify(stands), begun = draft.who !== '' || draft.repeated
  const before = useRef<Stands | null>(null)
  /** The tests with a call, whatever it is about. */
  const called = useRef<ReadonlySet<string>>(new Set())
  const isCalled = ({ id }: Told) => read.data?.items.some(call => call.workItemId === id) === true
  /** The list as it is on the page: a save can take longer than the next reading of it. */
  const items = useRef<readonly LabCall[]>([])
  useLayoutEffect(() => { items.current = read.data?.items ?? []; called.current = new Set(items.current.map(({ workItemId }) => workItemId)) })
  useLayoutEffect(() => {
    if (!standing) return
    const now = JSON.parse(standing) as Stands, was = before.current
    before.current = now
    if (!was) return
    // One of several tests that isn't in this call any more: there is something else to tell about it, or nothing.
    const went = was.tests.filter(({ id }) => !now.tests.some(test => test.id === id))
    const apart = went.filter(({ id }) => called.current.has(id)), done = went.filter(({ id }) => !called.current.has(id))
    if (done.length > 0) setOver(current => [...current, ...done])
    const here = isOther(was, now)
    if (!begun || (apart.length === 0 && !here)) return
    setDraft(current => ({ ...EMPTY, who: current.who, how: current.how, note: current.note, at: current.at }))
    setProblem(null); setChanged(before => ({ times: before.times + 1, here: before.here || here, apart: [...before.apart, ...apart] }))
  }, [standing, begun])
  // The form can go while somebody is in it: a colleague was first.
  const wasShown = useRef(false)
  useLayoutEffect(() => {
    if (wasShown.current && !shown) focus('lab-call-title', true)
    wasShown.current = shown
  }, [shown, focus])
  const [had, setHad] = useState(false)
  if (shown && !had) setHad(true)
  // As the list: who they are may have been corrected, or it turned out that it may be somebody else's sample.
  useTabReturn(request.reload)
  useEveryMinute(request.reload)

  function set(patch: Partial<Draft>) {
    if (busy) return
    setProblem(null); setRefused(null); setNotice(null)
    setDraft(current => ({ ...current, ...patch }))
    if (doubt) { setDoubt(null); read.reload(); request.reload() }
  }
  function goTo(wrong: Problem) { setProblem(wrong); focus(wrong.box === 'who' ? `lab-call-who-${people[0]?.key}` : `lab-call-${wrong.box}`) }

  async function save() {
    if (busy || !group) return
    const no = (text: string) => setRefused({ text, of: pressed(group) })
    const known = items.current
    setRefused(null); setNotice(null)
    let sending = doubt
    if (!sending) {
      const wrong = wrongWith(draft, who, repeat, saying)
      if (call.reached && !details && wrong?.box !== 'repeated') { no(WHO_FIRST); return }
      if (saying.saysResult && draft.identity && !loaded) { no(SAY_FIRST); return }
      if (wrong) { goTo(wrong); return }
      setProblem(null)
      const body = inputOf(draft, who!, group, { warn, repeat }, saying), said = JSON.stringify(body)
      sending = { said, key: keys.current.get(said) ?? crypto.randomUUID(), body, group, request: shows.request }
      setDoubt(sending)
    }
    setBusy(true)
    const result = await walkInAnswer(staffApi.saveLabCall(facilityId, group.first.requestId, sending.body, sending.key))
    const unsure = stillUnsure(sending.key, result)
    if (unsure) keys.current.set(sending.said, sending.key)
    else keys.current.delete(sending.said)
    setBusy(false)
    if (result.ok) {
      keys.current.clear()
      const ours = (of: LabCall) => of.about === group.first.about && group.calls.some(mine => mine.workItemId === of.workItemId)
      const left = result.data.calls.filter(ours), newer = left.some(of => of.about !== 'new_sample' && !group.calls.some(mine => valueOf(mine) === valueOf(of)))
      setNotice({ left: left.map(tellOf), did: left.length === 0 ? 'over' : newer ? 'newer' : sending.body.about !== 'warning' ? 'stays' : left.every(({ warned }) => warned) ? 'warned' : 'not warned' })
      // That these tests need no call any more is this save's doing.
      if (left.length === 0) before.current = null
      setDraft(EMPTY); setDoubt(null); setChanged(UNCHANGED); setOver([])
      // What the server says is open now, until the list is read again.
      read.replace({ items: withAnswer(items.current, group.calls, result.data.calls, known) }); read.reload()
      focus('lab-call-title')
      return
    }
    if (unsure) { no(`We don’t know yet if this was saved. ${isLostAnswer(result) ? '' : `${reasonOf(result)} `}Press the same button again: it can’t be saved twice.`); return }
    setDoubt(null)
    if (result.notAvailable) { no('Calls can’t be saved here yet.'); return }
    if (result.code === 'TIME_NOT_ALLOWED') { goTo({ box: 'at', text: result.error }); return }
    // The page says so itself, and turns into the warning, or says what comes first: by the server's word until the list is read again.
    if (result.code === 'SWAP_OPEN') read.replace({ items: items.current.map(of => group.calls.some(mine => tellOf(mine) === tellOf(of)) ? { ...of, swapOpen: true } : of) })
    else if (result.code === 'VALUE_NOT_FOR_THEM') { setNotForThem(current => new Set([...current, ...group.calls.map(of => of.workItemId)])); no(result.error); read.reload(); request.reload() }
    // The page keeps it from them by its own reading, and the server wants it said: it isn't said for that.
    else if (result.code === 'READ_BACK_NEEDED' && !sending.body.valueSaid) no(KEPT_NOT_SAVED)
    else if (result.code === 'WARNING_TOO_EARLY') no([group.first.state === 'release_first' ? 'It is too early for a warning.' : result.error, result.allowedAt ? `A warning is possible from ${formatTimeOrDateTime(result.allowedAt)}.` : ''].filter(Boolean).join(' '))
    else no(result.code === 'CALL_NOT_OPEN' && group.calls.length > 1 ? ONE_CLOSED : result.error)
    // There is a newer result, or a colleague was there first: what is true now is read.
    if (result.status === 404 || result.status === 409) { read.reload(); request.reload() }
  }

  const error = (box: Box) => problem?.box === box ? problem.text : undefined
  const tick = (box: 'repeated' | 'identity' | 'said' | 'readBack', label: string) => <div className="flex flex-col gap-1">
    {error(box) ? <p id={`lab-call-${box}-wrong`} className="m-0 text-[0.875rem] font-medium text-danger-ink">{error(box)}</p> : null}
    <Tick id={`lab-call-${box}`} on={draft[box]} describedBy={error(box) ? `lab-call-${box}-wrong` : undefined} onTick={on => set({ [box]: on })}>{label}</Tick>
  </div>
  const tests = group?.calls.map(({ testName }) => testName).join(', ') ?? ''
  const noteLabel = who?.person === 'hospital_doctor' ? 'Who rang, and from which hospital?' : 'Note'
  const say = first ? saidWords(urgent ? toHospital(who?.person === 'guardian', first.name) : first.say, shows.request?.laboratory?.phone ? formatPhone(shows.request.laboratory.phone) : null) : []
  const loaded = group !== null && group.calls.every(of => values.has(valueOf(of)))
  // What is asked and said on the call stays in view until it is clear that nobody was there to hear it.
  const talks = who && draft.how !== 'message' && draft.came !== 'else' && draft.came !== 'nobody'
  // What a press or a save said is said only as long as it is so: the list is read again every minute, and others work on it.
  const nothing = WALK_IN_WORDS.CALL_NOT_OPEN!
  // Gone for good: should the same call be open again one day, that is another one.
  // That one of several was closed is said for what is left, and never again once that one is back.
  if (refused && (!group || (refused.of !== pressed(group) && refused.of !== ''))) setRefused(group && refused.text === ONE_CLOSED ? { text: ONE_CLOSED, of: '' } : null)
  const refusal = !refused || !group || refused.of !== pressed(group) || (refused.text === WHO_FIRST && details) || (refused.text === SAY_FIRST && loaded) || (refused.text === KEPT_NOT_SAVED && !call.kept && !unread) ? '' : refused.text
  const did = notice && (!group || notice.did === 'over' || group.calls.every(of => notice.left.includes(tellOf(of)))) ? notice.did : null
  const said = did === 'over' ? first ? '' : more.length > 0 ? 'Saved. There is more about this patient.' : 'Saved. Nothing more to call about here.'
    : did === 'warned' ? 'The warning is saved.' : !first ? '' : did === 'newer' ? `Saved. ${WALK_IN_WORDS.RESULT_CHANGED}`
      : did === 'stays' ? 'Saved. This stays on the list until they are reached.' : did === 'not warned' && !first.warned ? 'Saved. They aren’t warned yet.' : ''
  const isHere = ({ id }: Told) => group?.calls.some(call => call.workItemId === id) === true, named = (of: readonly Told[]) => [...new Set(of.map(({ name }) => name))].join(', ')
  const closed = named(over.filter(test => !isCalled(test))), apart = named(changed.apart.filter(test => isCalled(test) && !isHere(test)))

  return <FormPage wide back={{ to: WORK_LIST, label: 'Back to the work list' }} title={<span id="lab-call-title" tabIndex={-1} className="outline-none">{warn ? 'Warn the patient' : 'Call the patient'}</span>}
    description={first ? `${first.number} · ${tests}` : undefined}>
    {first ? personBanner({ name: first.name, age: age ? ageText(age) : null, sex: sexWord(details?.sex), dateOfBirth: details?.dateOfBirth ?? null, hidText: 'No Health ID' }) : null}
    {read.error ? <Alert intent="error" title="Couldn’t load the calls" action={<Button size="sm" icon={RotateCcw} onClick={read.reload}>Try again</Button>}>{read.error}</Alert> : null}
    {request.error ? <Alert intent="error" title="Couldn’t load this request" action={<Button size="sm" icon={RotateCcw} onClick={request.reload}>Try again</Button>}>{request.error}</Alert> : null}
    {read.status === 'off' ? <Alert intent="warning">Calls can’t be opened here yet.</Alert> : null}
    {read.status === 'loading' && !read.data ? <p role="status" className="m-0 text-[0.875rem] text-ink-3">Loading…</p> : null}
    <div role="status" aria-live="polite">{did === 'over' && first ? <p className="m-0 text-[0.9375rem] font-semibold text-ink">There is a new call about this patient.</p>
      : said ? <p className="m-0 inline-flex items-center gap-2 text-[0.9375rem] font-medium text-success-ink"><Check className="size-4 shrink-0" aria-hidden />{said}</p>
        : closed && first ? <p className="m-0 text-[0.9375rem] font-semibold text-ink">{closed}: no call is needed any more.{refused?.text === ONE_CLOSED && callable ? ' Look at what is left, then save again.' : ''}</p> : null}</div>
    {first ? <Alert intent={first.about === 'critical' ? 'error' : 'warning'} live={false} title={first.state === 'check_first' ? 'Critical, and not checked yet.' : callText(first, step === 'settle')}>
      {[due?.text, tried, first.carriedOnBy ? `${first.carriedOnBy} goes on with this.` : null, first.warned ? 'The patient was warned.' : null].filter(Boolean).join(' ')}</Alert>
      : read.data && !refusal && !said ? <Alert intent="info" live={had}>{more.length > 0 ? NOT_NEEDED : nothing}</Alert> : null}
    {changed.times > 0 && first ? <Refused key={changed.times} focused text={[changed.here || !apart ? 'What there is to tell changed while this page was open.' : '',
      apart ? `${apart}: now under “Also about this patient” below.` : '', callable ? 'Look at it again, then tick what you did.' : ''].filter(Boolean).join(' ')} /> : null}
    {swap && shown ? <Alert intent="warning">It may be someone else’s sample. Warn them without the value.</Alert> : null}

    {first && !callable ? <Card><div className="flex flex-col items-start gap-4 p-5">
      <p className="m-0 text-[0.9375rem] text-ink-2">{swap && first.warned ? 'The patient was warned. Say no value until it is clear whose sample it is.'
        : step === 'check' && first.warned ? 'Check the result as soon as you can, then make the full call.' : step === 'check' ? 'Check the result first.'
          : step === 'settle' ? 'Settle first whose sample it is.' : step === 'release' ? 'Release the result first, then call.'
            : first.about !== 'critical' ? 'There is something else to tell the patient now.' : 'The result is checked: make the full call.'}{warnFrom ? ` A warning is possible from ${formatTimeOrDateTime(warnFrom, now)}.` : ''}{step === 'settle' && !settles ? ` ${ASK_WHO_SETTLES}` : ''}</p>
      <div className="flex flex-wrap gap-2">
        {mayWarn(first, now) ? <Button icon={Phone} to={warnAddress(first)}>Warn the patient</Button> : null}
        {step === 'settle' ? <WhoseSampleLink requestId={first.requestId} from="Back to the call" variant="primary" size="md" />
          : <Button variant="primary" to={step === 'call' ? callAddress(first) : `${WORK_LIST}/${encodeURIComponent(first.workItemId)}`}>{step === 'call' ? 'Go to the call' : STEP_WORDS[step]}</Button>}
      </div>
    </div></Card> : null}

    {group && first && callable ? <form noValidate className="flex flex-col gap-5" onSubmit={(event: FormEvent) => { event.preventDefault(); void save() }}>
      {repeat ? <Card><div className="flex flex-col gap-2 p-5"><h2 className="m-0 text-title-3 text-ink">Repeat the test first.</h2>{tick('repeated', 'The test was repeated')}</div></Card> : null}
      <Card>
        <fieldset aria-describedby={error('who') ? 'lab-call-who-wrong' : undefined} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-5">
          <legend className="float-left mb-1 w-full p-0 text-title-3 text-ink">Whom do you call?</legend>
          {error('who') ? <p id="lab-call-who-wrong" className="m-0 text-[0.875rem] font-medium text-danger-ink">{error('who')}</p> : null}
          {people.map(of => <WhoRow key={of.key} group={names} who={of} chosen={draft.who === of.key} describedBy={error('who') ? 'lab-call-who-wrong' : undefined}
            onChoose={() => set({ who: of.key, ...(of.person === 'hospital_doctor' ? { how: 'phone' } : {}), came: '', identity: false, said: false, readBack: false, contacting: '' })} />)}
        </fieldset>
        {who && who.person !== 'hospital_doctor' ? <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line p-5">
          <span aria-hidden="true" className="text-[0.9375rem] text-ink">How</span>
          <Segmented ariaLabel="How" value={draft.how} onChange={how => set({ how, came: '' })} options={[{ value: 'phone', label: 'By phone' }, { value: 'in_person', label: 'In person' }, { value: 'message', label: 'A message' }]} />
        </div> : null}
      </Card>

      {who && draft.how === 'message' ? <Card><p className="m-0 p-5 text-[0.9375rem] text-ink">Write only that they should call the laboratory. Write no test and no result.</p></Card> : null}
      {talks && passesOn(who.person) ? <Card><p className="m-0 p-5 text-[0.9375rem] text-ink">Ask only that the patient calls the laboratory. Say no test and no result.</p></Card> : null}
      {talks && !passesOn(who.person) && !details ? <Card><p role="status" className="m-0 p-5 text-[0.9375rem] text-ink">{request.status === 'loading' ? 'Loading who they are…' : 'Who is speaking can’t be checked until the request is loaded.'} Say nothing yet.</p></Card> : null}
      {talks && !passesOn(who.person) && details ? <Card>
        <CardHeader as="h2" title={draft.how === 'in_person' ? 'What you say' : 'On the phone'} />
        <ol className="m-0 flex list-none flex-col gap-5 p-5">
          <Part title={isDoctor(who.person) ? 'Ask who is speaking, and which patient it is about.' : who.person === 'guardian' ? 'Ask who is speaking. They say the child’s name too.' : 'Ask who is speaking.'}>
            <p className="m-0 text-[0.9375rem] text-ink-2">The name and the {birth} must match: <strong className="font-semibold text-ink">{[first.name, born].filter(Boolean).join(', ')}</strong>. Until then, say nothing.</p>
            {tick('identity', isDoctor(who.person) ? `Said who they are, and the patient’s name and ${birth}` : who.person === 'guardian' ? `Said the child’s name and ${birth}` : `Said name and ${birth}`)}
          </Part>
          <Part title="Then say:">
            {hears !== 'them' && !call.kept && draft.how === 'in_person' ? <p className="m-0 text-[0.9375rem] font-medium text-ink">Talk in private first.</p> : null}
            {say.map(sentence => <p key={sentence} className="m-0 border-l-2 border-line-strong pl-3 text-[1rem] text-ink">{sentence}</p>)}
            {call.quiet ? <p className="m-0 text-[0.9375rem] font-medium text-danger-ink">{call.kept ? who.person === 'hospital_doctor' ? 'You may name the test. Don’t say the value.' : 'Don’t say the test or the result.'
              : hears === 'in_person' && draft.how !== 'in_person' ? 'Don’t say the test or the result by phone.' : 'Don’t say the value.'}</p>
              : first.about === 'critical' ? <>
                {group.calls.map(of => <CallValue key={valueOf(of)} facilityId={facilityId} call={of} watched={isWatched(of, shows.request)}
                  onPrivate={value => setTold(current => new Set([...current, value]))} onShown={(value, there) => setValues(current => new Set([...current, value].filter(of => there || of !== value)))} />)}
                {loaded ? <>{tick('said', 'Said the result')}{tick('readBack', 'They read it back')}</> : null}
              </> : null}
          </Part>
          {who.person === 'outside_doctor' ? <Part title="Ask the doctor:">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
              <span aria-hidden="true" className="text-[0.9375rem] text-ink">Are you contacting the patient now?</span>
              <Segmented id="lab-call-contacting" ariaLabel="Are you contacting the patient now?" errorId={error('contacting') ? 'lab-call-contacting-wrong' : undefined} value={draft.contacting} onChange={contacting => set({ contacting })}
                options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />
            </div>
            {error('contacting') ? <p id="lab-call-contacting-wrong" className="m-0 text-[0.875rem] font-medium text-danger-ink">{error('contacting')}</p> : null}
          </Part> : null}
        </ol>
      </Card> : null}

      {who ? <Card>
        <div className="flex flex-col gap-4 p-5">
          {draft.how === 'phone' ? <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
              <span aria-hidden="true" className="text-[0.9375rem] text-ink">What happened?</span>
              <Segmented id="lab-call-came" ariaLabel="What happened?" errorId={error('came') ? 'lab-call-came-wrong' : undefined} value={draft.came} onChange={came => set({ came })}
                options={passesOn(who.person) ? [{ value: 'else', label: 'They answered' }, { value: 'nobody', label: 'Nobody answered' }]
                  : who.person === 'hospital_doctor' ? [{ value: 'them', label: 'Spoke to them' }, { value: 'else', label: 'Somebody else spoke' }]
                    : [{ value: 'them', label: 'Spoke to them' }, { value: 'else', label: 'Somebody else answered' }, { value: 'nobody', label: 'Nobody answered' }]} />
            </div>
            {error('came') ? <p id="lab-call-came-wrong" className="m-0 text-[0.875rem] font-medium text-danger-ink">{error('came')}</p> : null}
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

      {refusal ? <Refused text={refusal} /> : null}
      <FormActions>
        <Button type="submit" variant="primary" size="lg" icon={Check} aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Saving…' : 'Save'}</Button>
      </FormActions>
    </form> : null}
    {refusal && !shown ? <Refused text={refusal} focused /> : null}
    {more.length > 0 ? <Card aria-labelledby="lab-call-more">
      <CardHeader as="h2" titleId="lab-call-more" title="Also about this patient" />
      <ul aria-labelledby="lab-call-more" className="m-0 list-none divide-y divide-line p-0">{more.map(of => <CallRow key={of.key} group={of} now={now} />)}</ul>
    </Card> : null}
    {read.data && !first ? <FormActions sticky={false}><Button variant="primary" to={WORK_LIST}>Back to the work list</Button></FormActions> : null}
  </FormPage>
}

/** One thing to do on the call, in the order it is done. */
function Part({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return <li className="flex flex-col gap-2"><p className="m-0 text-[0.9375rem] font-semibold text-ink">{title}</p>{children}</li>
}

/** Somebody to call: one to choose, with the number beside it to press. */
function WhoRow({ group, who, chosen, describedBy, onChoose }: { readonly group: string; readonly who: Who; readonly chosen: boolean; readonly describedBy: string | undefined; readonly onChoose: () => void }) {
  const id = `lab-call-who-${who.key}`
  const name = who.person === 'hospital_doctor' ? 'A hospital’s doctor who rings us' : who.name ?? whoText(who.person)
  return <div className={cx('flex flex-wrap items-center gap-x-3 rounded-lg ring-1 ring-inset', chosen ? 'bg-brand-soft ring-brand/40' : 'bg-surface ring-line-strong')}>
    <label htmlFor={id} className="flex min-h-12 min-w-0 flex-[1_1_14rem] cursor-pointer items-center gap-3 px-3 py-2">
      <input id={id} type="radio" name={`lab-call-who-${group}`} checked={chosen} aria-describedby={describedBy} onChange={onChoose} className="m-0 size-5 shrink-0 cursor-pointer accent-[var(--color-brand)]" />
      <span className="min-w-0 text-[0.9375rem] text-ink [overflow-wrap:anywhere]">{name}{who.person === 'hospital_doctor' ? null : <span className="text-ink-2">, {whoText(who.person)}</span>}</span>
    </label>
    {who.phone ? <a href={`tel:${who.phone}`} className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap px-3 text-[0.9375rem] font-medium text-brand-ink underline underline-offset-2 tabular">
      <Phone className="size-4" aria-hidden />{formatPhone(who.phone)}</a> : who.person === 'hospital_doctor' ? null : <span className="px-3 text-[0.875rem] text-ink-3">No phone number</span>}
  </div>
}

/** The result to say, as it was released: the version the call is about. */
function CallValue({ facilityId, call, watched, onPrivate, onShown }: {
  readonly facilityId: string; readonly call: LabCall
  /** Somebody under 18, and the server doesn't say who hears the value: the result's own words may (onPrivate), before they are drawn. */
  readonly watched: boolean
  readonly onPrivate: (value: string) => void
  /** Whether it is on the page (valueOf): only then can it be said. */
  readonly onShown: (value: string, there: boolean) => void
}) {
  const read = useCommerceRead<LabResult>(call.resultId ? `lab-call-result:${facilityId}:${call.resultId}:${call.resultVersion}` : null, () => walkInAnswer(staffApi.labResultHistory(facilityId, call.resultId!)))
  const revision = read.data?.revisions.find(({ version }) => version === call.resultVersion), value = valueOf(call)
  const isPrivate = watched && revision !== undefined && surelyPrivate(call.testName, [{ key: value, test: call.testName, value: revisionText(revision), text: revision.resultType === 'text', unit: revision.unit, range: revision.referenceRange, flag: revision.abnormalFlag }])
  const there = revision !== undefined
  const shown = useRef(onShown), turnedOut = useRef(onPrivate)
  useLayoutEffect(() => { shown.current = onShown; turnedOut.current = onPrivate })
  useLayoutEffect(() => { if (isPrivate) turnedOut.current(value) }, [isPrivate, value])
  useLayoutEffect(() => {
    if (!there) return
    shown.current(value, true)
    return () => shown.current(value, false)
  }, [there, value])
  return <div className="flex flex-col gap-1 rounded-lg bg-subtle px-3 py-2">
    <p className="m-0 text-[0.875rem] text-ink-2">{call.testName}</p>
    {read.data ? <ResultValue result={read.data} version={call.resultVersion ?? undefined} /> : read.status === 'loading' ? <span role="status" className="text-[0.875rem] text-ink-3">Loading…</span>
      : <span className="flex flex-wrap items-center gap-2 text-[0.875rem] text-danger-ink">Couldn’t load the result.<Button size="sm" icon={RotateCcw} onClick={read.reload}>Try again</Button></span>}
  </div>
}

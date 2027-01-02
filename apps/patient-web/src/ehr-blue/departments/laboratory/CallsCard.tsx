import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, Moon, Phone, RotateCcw } from 'lucide-react'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, Field, Input, cx } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import type { LabCall } from '../../../staff/labWalkIns'
import { useStillUnsure } from '../commerce/stillUnsure'
import { callAddress, callGroups, dueWords, mayWarn, STEP_WORDS, stepOf, triedWords, useLabCalls, useNow, useSlow, warnAddress, withAnswer, type CallGroup } from './calls'
import { ASK_WHO_SETTLES, useSettlesSwaps, WhoseSampleLink } from './MaySwapped'
import { WALK_IN_BEFORE_THE_KEY, WALK_IN_WORDS, walkInAnswer } from './walkInAnswer'
import { callText } from './walkInRow'

const testsOf = ({ calls }: CallGroup) => calls.map(call => call.testName).join(', ')

/** What was sent with one save, what the server answered, and the list at the press. */
interface Answered { readonly sent: readonly LabCall[]; readonly calls: readonly LabCall[]; readonly known: readonly LabCall[] }

/**
 * Who must still be called, the first to call first: on the work list, and again on the page where the day is closed. It is
 * the only reminder there is, and says so.
 */
export function CallsCard({ facilityId, again }: {
  readonly facilityId: string
  /** What the page around it has read: read again with it. */
  readonly again?: unknown
}) {
  const read = useLabCalls(facilityId, again)
  const now = useNow()
  const focus = useFocusById()
  /** The list as it is on the page: a save can take longer than the next reading of it. */
  const items = useRef<readonly LabCall[]>([])
  useLayoutEffect(() => { items.current = read.data?.items ?? [] })
  const [handing, setHanding] = useState(false)
  /** What the sheet did: who goes on with every call there was, or null where none was left to hand on. */
  const [notice, setNotice] = useState<{ readonly name: string | null } | null>(null)
  const waiting = read.status === 'loading' && !read.data
  const slow = useSlow(waiting)
  // Not open here yet: the page around it is as it was. A list that takes long says so: an empty place looks like nobody to call.
  if (read.status === 'off' || (waiting && !slow)) return null
  const calls = read.data?.items ?? [], groups = callGroups(calls)
  // Said for as long as the list says so too. One that came in during the press or since, and that nobody goes on with, is named:
  // a sheet that closes looks as if all were done. One that somebody else goes on with ends it for good.
  const left = groups.filter(({ first }) => first.carriedOnBy === null)
  const holds = notice !== null && (left.length > 0 || (notice.name === null ? calls.length === 0 : calls.length > 0 && calls.every(({ carriedOnBy }) => carriedOnBy === notice.name)))
  if (notice && !holds) setNotice(null)
  const said = !notice || !holds || left.length > 0 ? '' : notice.name === null ? 'Nothing to call about any more.' : `Handed on to ${notice.name}.`
  const undone = notice && left.length > 0 ? `Nobody goes on with ${left.length === 1 ? 'this call' : 'these calls'} yet: ${left.map(group => `${group.first.name}, ${testsOf(group)}`).join('; ')}.` : ''
  return <Card aria-labelledby="lab-calls-title">
    <CardHeader as="h2" titleId="lab-calls-title" title={groups.length > 0 ? `Calls to make (${groups.length})` : 'Calls to make'} description="This list is the only reminder. Nobody gets an alarm."
      actions={groups.length > 0 || handing ? <HandOn facilityId={facilityId} groups={groups} onOpen={open => { setHanding(open); if (!open) focus('lab-calls-said', true) }}
        onRead={list => { items.current = list; read.replace({ items: list }) }}
        onAnswers={answers => { read.replace({ items: answers.reduce<readonly LabCall[]>((list, { sent, calls, known }) => withAnswer(list, sent, calls, known), items.current) }); read.reload() }}
        onDone={name => setNotice({ name })} /> : undefined} />
    <div id="lab-calls-said" tabIndex={-1} role="status" aria-live="polite" className="outline-none">{undone ? <p className="m-0 px-5 pt-4 text-[0.9375rem] font-medium text-danger-ink">{undone}</p> : said ? <p className="m-0 px-5 pt-4 text-[0.9375rem] font-medium text-success-ink">{said}</p> : waiting ? <p className="m-0 px-5 py-4 text-[0.9375rem] text-ink-2">Loading the calls…</p> : null}</div>
    {read.error ? <div className="p-5"><Alert intent="error" title="Couldn’t load the calls" action={<Button size="sm" icon={RotateCcw} onClick={read.reload}>Try again</Button>}>
      {read.error}{groups.length > 0 ? ' What is shown may be old.' : ''}</Alert></div> : null}
    {groups.length > 0 ? <ul aria-labelledby="lab-calls-title" className="m-0 list-none divide-y divide-line p-0">
      {groups.map(group => <CallRow key={group.key} group={group} now={now} />)}
    </ul> : read.error || waiting ? null : <p className="m-0 px-5 py-4 text-[0.9375rem] text-ink-2">Nobody to call now.</p>}
  </Card>
}

export function CallRow({ group, now }: { readonly group: CallGroup; readonly now: number }) {
  const { first } = group
  const settles = useSettlesSwaps()
  const due = dueWords(first, now), tried = triedWords(first, now), warn = mayWarn(first, now), step = stepOf(first)
  const whom = <span className="sr-only">: {first.name}, {testsOf(group)}</span>
  const own = `/provider/laboratory/work/${encodeURIComponent(first.workItemId)}`
  return <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-5 py-4">
    <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
      <p className={cx('m-0 text-[0.9375rem] font-semibold', first.about === 'critical' ? 'text-danger-ink' : 'text-warn-ink')}>{callText(first, step === 'settle')}</p>
      <p className="m-0 break-words text-[0.9375rem] font-medium text-ink">{first.name} · {testsOf(group)}</p>
      <p className="m-0 text-[0.875rem] text-ink-2"><span className="tabular">{first.number}</span>{due ? <> · <span className={due.tone === 'danger' ? 'font-semibold text-danger-ink' : undefined}>{due.text}</span></> : null}</p>
      {tried ? <p className="m-0 text-[0.875rem] text-ink-2">{tried}</p> : null}
      {first.carriedOnBy ? <p className="m-0 break-words text-[0.875rem] text-ink-2">{first.carriedOnBy} goes on with this.</p> : null}
      {first.warned ? <p className="m-0 text-[0.875rem] text-ink-2">The patient was warned.</p> : null}
      {warn && step === 'check' ? <p className="m-0 text-[0.875rem] font-medium text-ink">Not checked. You may warn the patient.</p> : null}
      {step === 'settle' ? <p className="m-0 text-[0.875rem] font-medium text-ink">{warn ? WALK_IN_WORDS.SWAP_OPEN : 'Settle first whose sample it is.'}{settles ? '' : ` ${ASK_WHO_SETTLES}`}</p> : null}
      {first.about === 'ended' ? <p className="m-0 max-w-prose text-[0.875rem] text-ink-2">Still here? If a new sample can be tested and checked within 30 minutes, do that first and ask them to stay.</p> : null}
    </div>
    <div className="flex flex-wrap gap-2">
      {/* To settle whose sample it is can take long: where they may be warned, that is what to do now. */}
      {warn ? <Button variant={step === 'settle' ? 'primary' : undefined} icon={Phone} to={warnAddress(first)}>Warn the patient{whom}</Button> : null}
      {step === 'call' ? <Button variant="primary" icon={Phone} to={callAddress(first)}>Call{whom}</Button>
        : step === 'settle' ? <WhoseSampleLink requestId={first.requestId} from="Back to the calls" variant={warn ? undefined : 'primary'} size="md">{whom}</WhoseSampleLink>
          : <Button variant="primary" iconRight={ArrowRight} to={own}>{STEP_WORDS[step]}{whom}</Button>}
    </div>
  </li>
}

/** One call: what there is to tell about one test. */
const keyOf = ({ workItemId, about }: LabCall) => `${workItemId}:${about}`

/** Closing for the day: who goes on with the calls that are still open. They stay on the list. */
function HandOn({ facilityId, groups, onOpen, onRead, onAnswers, onDone }: {
  readonly facilityId: string; readonly groups: readonly CallGroup[]
  readonly onOpen: (open: boolean) => void
  /** The list, where it was read again in between. */
  readonly onRead: (list: readonly LabCall[]) => void
  readonly onAnswers: (answers: readonly Answered[]) => void
  /** All of them are handed on to this name; null: none was left. */
  readonly onDone: (name: string | null) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [problem, setProblem] = useState('')
  const [failed, setFailed] = useState<{ readonly words: readonly string[]; readonly unsure: boolean; readonly others: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  /** The calls this sheet handed on. To whom is what the server says. */
  const handed = useRef(new Set<string>())
  /** The key of each press of which it isn't known what became. */
  const keys = useRef(new Map<string, string>())
  const stillUnsure = useStillUnsure(WALK_IN_WORDS, WALK_IN_BEFORE_THE_KEY)
  const typed = name.trim().replace(/\s+/g, ' ')

  function start() { setName(''); setProblem(''); setFailed(null); handed.current.clear(); keys.current.clear(); setOpen(true); onOpen(true) }
  function close() { setOpen(false); onOpen(false) }

  /** One row to one name: what the server answers decides who goes on with it, never that it answered. */
  async function handOne({ first, calls }: CallGroup) {
    const sample = first.about === 'new_sample'
    const input = { about: first.about, tests: calls.map(({ workItemId, resultId, resultVersion }) => ({ workItemId, resultId: sample ? null : resultId, resultVersion: sample ? null : resultVersion })),
      how: 'handed_on' as const, person: null, reached: false, identityChecked: false, valueSaid: false, readBack: false,
      doctorIsContactingPatient: null, testRepeated: null, carriedOnBy: typed, note: null, happenedAt: null }
    const said = JSON.stringify([first.requestId, input])
    const before = keys.current.get(said), key = before ?? crypto.randomUUID()
    const result = await walkInAnswer(staffApi.saveLabCall(facilityId, first.requestId, input, key))
    const unsure = stillUnsure(key, result)
    if (unsure) keys.current.set(said, key)
    else keys.current.delete(said)
    return { result, unsure, again: before !== undefined }
  }

  /** Each of them that isn't handed on yet. Gives back what wasn't saved, what the server answered, and whether `some` are handed on. */
  async function hand(list: readonly CallGroup[]) {
    const not: string[] = [], answers: Answered[] = []
    const known = list.flatMap(({ calls }) => calls)
    let unsure = false, old = false, some = false
    for (const row of list) {
      const calls = row.calls.filter(call => call.carriedOnBy !== typed || !handed.current.has(keyOf(call))), group = { ...row, calls }
      if (calls.length < row.calls.length) some = true
      if (calls.length === 0) continue
      const goesOn = (answer: readonly LabCall[]) => answer.filter(call => calls.some(ours => keyOf(ours) === keyOf(call)))
      let came = await handOne(group)
      // A press from before was saved after all, and a colleague has named somebody else since: this one is said again.
      if (came.result.ok && came.again && goesOn(came.result.data.calls).some(({ carriedOnBy }) => carriedOnBy !== typed)) came = await handOne(group)
      const { result } = came
      const about = `${row.first.name}, ${calls.map(({ testName }) => testName).join(', ')}`
      if (result.ok) {
        const now = goesOn(result.data.calls)
        for (const call of now) handed.current.add(keyOf(call))
        if (now.some(({ carriedOnBy }) => carriedOnBy === typed)) some = true
        if (now.some(({ carriedOnBy }) => carriedOnBy !== typed)) not.push(`${about}: not handed on yet.`)
        answers.push({ sent: calls, calls: result.data.calls, known })
        continue
      }
      if (came.unsure) unsure = true
      else if (!result.notAvailable && (result.status === 404 || result.status === 409)) old = true
      not.push(`${about}: ${came.unsure ? 'we don’t know yet if this was saved.' : result.notAvailable ? 'this can’t be saved here yet.' : result.error}`)
    }
    return { not, unsure, old, answers, some }
  }

  async function save() {
    if (typed.length < 2) { setProblem('Type the name of who goes on.'); document.getElementById(`${id}-name`)?.focus(); return }
    setBusy(true); setProblem(''); setFailed(null)
    let came = await hand(groups)
    if (came.old) {
      // A colleague closed one, or there is a newer result: what is still open of the calls shown here is handed on as it is now.
      const shown = new Set(groups.flatMap(({ calls }) => calls.map(({ workItemId }) => workItemId)))
      const again = await walkInAnswer(staffApi.labCalls(facilityId))
      if (again.ok) {
        onRead(again.data.items)
        came = await hand(callGroups(again.data.items.filter(({ workItemId }) => shown.has(workItemId))))
      }
    }
    setBusy(false)
    onAnswers(came.answers)
    if (came.not.length > 0) { setFailed({ words: came.not, unsure: came.unsure, others: came.some }); return }
    close()
    onDone(came.some ? typed : null)
  }

  return <>
    <Button icon={Moon} onClick={start}>Hand on for the night</Button>
    <ConfirmSheet open={open} onClose={close} busy={busy} title="Hand on the calls" confirmLabel="Hand on" onConfirm={() => void save()}
      effect={groups.length === 0 ? 'Nothing to call about any more.' : groups.length === 1 ? 'Who goes on with this call? It stays on the list until somebody is reached.'
        : `Who goes on with these ${groups.length} calls? They stay on the list until somebody is reached.`}>
      <Field label="Name of who goes on" htmlFor={`${id}-name`} error={problem || undefined} errorId={`${id}-wrong`}>
        <Input id={`${id}-name`} value={name} maxLength={120} autoComplete="off" className="h-11" aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-wrong` : undefined}
          onChange={event => { setName(event.target.value); setProblem('') }} />
      </Field>
      {failed ? <Alert intent="error" size="sm" title={failed.unsure ? 'It isn’t clear yet what was handed on' : 'Not handed on'}>
        <ul className="m-0 list-none p-0">{failed.words.map(words => <li key={words}>{words}</li>)}</ul>
        {failed.unsure ? 'Press Hand on again. What is saved isn’t saved twice.' : failed.others ? 'The others are handed on.' : null}</Alert> : null}
    </ConfirmSheet>
  </>
}

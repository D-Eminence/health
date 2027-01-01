import { useId, useRef, useState } from 'react'
import { ArrowRight, Moon, Phone, RotateCcw } from 'lucide-react'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, Field, Input, cx } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { isLostAnswer } from '../commerce/api'
import { callAddress, callGroups, dueWords, mayWarn, triedWords, useLabCalls, useNow, type CallGroup } from './calls'
import { walkInAnswer } from './walkInAnswer'
import { callText } from './walkInRow'

const testsOf = ({ calls }: CallGroup) => calls.map(call => call.testName).join(', ')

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
  const [notice, setNotice] = useState('')
  // Not open here yet, or not read yet: the page around it is as it was.
  if (read.status === 'off' || (read.status === 'loading' && !read.data)) return null
  const groups = callGroups(read.data?.items ?? [])
  return <Card aria-labelledby="lab-calls-title">
    <CardHeader as="h2" titleId="lab-calls-title" title={groups.length > 0 ? `Calls to make (${groups.length})` : 'Calls to make'} description="This list is the only reminder. Nobody gets an alarm."
      actions={groups.length > 0 ? <HandOn facilityId={facilityId} groups={groups} onDone={said => { setNotice(said); read.reload() }} /> : undefined} />
    <div role="status" aria-live="polite">{notice ? <p className="m-0 px-5 pt-4 text-[15px] font-medium text-success-ink">{notice}</p> : null}</div>
    {read.error ? <div className="p-5"><Alert intent="error" title="Couldn’t load the calls" action={<Button size="sm" icon={RotateCcw} onClick={read.reload}>Try again</Button>}>
      {read.error}{groups.length > 0 ? ' What is shown may be old.' : ''}</Alert></div> : null}
    {groups.length > 0 ? <ul aria-labelledby="lab-calls-title" className="m-0 list-none divide-y divide-line p-0">
      {groups.map(group => <CallRow key={group.key} group={group} now={now} />)}
    </ul> : read.error ? null : <p className="m-0 px-5 py-4 text-[15px] text-ink-2">Nobody to call now.</p>}
  </Card>
}

function CallRow({ group, now }: { readonly group: CallGroup; readonly now: number }) {
  const { first } = group
  const due = dueWords(first, now), tried = triedWords(first, now), warn = mayWarn(first, now)
  const whom = <span className="sr-only">: {first.name}, {testsOf(group)}</span>
  const own = `/provider/laboratory/work/${encodeURIComponent(first.workItemId)}`
  return <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-5 py-4">
    <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
      <p className={cx('m-0 text-[15px] font-semibold', first.about === 'critical' ? 'text-danger-ink' : 'text-warn-ink')}>{callText(first)}</p>
      <p className="m-0 break-words text-[15px] font-medium text-ink">{first.name} · {testsOf(group)}</p>
      <p className="m-0 text-[14px] text-ink-2"><span className="tabular">{first.number}</span>{due ? <> · <span className={due.tone === 'danger' ? 'font-semibold text-danger-ink' : undefined}>{due.text}</span></> : null}</p>
      {tried ? <p className="m-0 text-[14px] text-ink-2">{tried}</p> : null}
      {first.carriedOnBy ? <p className="m-0 break-words text-[14px] text-ink-2">{first.carriedOnBy} goes on with this.</p> : null}
      {first.warned ? <p className="m-0 text-[14px] text-ink-2">The patient was warned.</p> : null}
      {warn ? <p className="m-0 text-[14px] font-medium text-ink">Not checked. You may warn the patient.</p> : null}
      {first.about === 'ended' ? <p className="m-0 max-w-prose text-[14px] text-ink-2">Still here? If a new sample can be tested and checked within 30 minutes, do that first and ask them to stay.</p> : null}
    </div>
    <div className="flex flex-wrap gap-2">
      {first.state === 'check_first' ? <>
        {warn ? <Button icon={Phone} to={callAddress(first, true)}>Warn the patient{whom}</Button> : null}
        <Button variant="primary" iconRight={ArrowRight} to={own}>Check it{whom}</Button>
      </> : first.state === 'release_first' ? <Button variant="primary" iconRight={ArrowRight} to={own}>Release it{whom}</Button>
        : <Button variant="primary" icon={Phone} to={callAddress(first)}>Call{whom}</Button>}
    </div>
  </li>
}

/** Closing for the day: who goes on with the calls that are still open. They stay on the list. */
function HandOn({ facilityId, groups, onDone }: { readonly facilityId: string; readonly groups: readonly CallGroup[]; readonly onDone: (said: string) => void }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [problem, setProblem] = useState('')
  const [failed, setFailed] = useState<readonly string[]>([])
  const [busy, setBusy] = useState(false)
  /** Something was sent: what is open now is another thing than what was read. */
  const sent = useRef(false)
  /** The calls handed on by this sheet, and the key of each press that got no answer. */
  const handed = useRef(new Map<string, string>())
  const lost = useRef(new Map<string, { readonly said: string; readonly key: string }>())
  const typed = name.trim().replace(/\s+/g, ' ')
  const count = groups.length === 1 ? 'this call' : `these ${groups.length} calls`

  function start() { setName(''); setProblem(''); setFailed([]); handed.current = new Map(); sent.current = false; setOpen(true) }
  function close() {
    setOpen(false)
    if (sent.current) onDone('')
  }
  async function save() {
    if (busy) return
    if (typed.length < 2) { setProblem('Type the name of who goes on.'); document.getElementById(`${id}-name`)?.focus(); return }
    setBusy(true); setProblem(''); setFailed([]); sent.current = true
    const not: string[] = []
    for (const group of groups) {
      if (handed.current.get(group.key) === typed) continue
      const { first, calls } = group
      const input = { about: first.about, tests: calls.map(({ workItemId, resultId, resultVersion }) => ({ workItemId, resultId: first.about === 'new_sample' ? null : resultId, resultVersion: first.about === 'new_sample' ? null : resultVersion })),
        how: 'handed_on' as const, person: null, reached: false, identityChecked: false, valueSaid: false, readBack: false,
        doctorIsContactingPatient: null, testRepeated: null, carriedOnBy: typed, note: null, happenedAt: null }
      const said = JSON.stringify(input), before = lost.current.get(group.key)
      const key = before?.said === said ? before.key : crypto.randomUUID()
      const result = await walkInAnswer(staffApi.saveLabCall(facilityId, first.requestId, input, key))
      if (isLostAnswer(result)) lost.current.set(group.key, { said, key })
      else lost.current.delete(group.key)
      // One that a colleague closed meanwhile needs nobody to go on with it.
      if (result.ok || (!result.notAvailable && result.code === 'CALL_NOT_OPEN')) handed.current.set(group.key, typed)
      else not.push(`${first.name}, ${testsOf(group)}: ${isLostAnswer(result) ? 'we don’t know yet if this was saved.' : result.notAvailable ? 'this can’t be saved here yet.' : result.error}`)
    }
    setBusy(false)
    if (not.length > 0) { setFailed(not); return }
    setOpen(false)
    onDone(`Handed on to ${typed}.`)
  }

  return <>
    <Button icon={Moon} onClick={start}>Hand on for the night</Button>
    <ConfirmSheet open={open} onClose={close} busy={busy} title="Hand on the calls" confirmLabel="Hand on" onConfirm={() => void save()}
      effect={<>Who goes on with {count}? They stay on the list until somebody is reached.</>}>
      <Field label="Name of who goes on" htmlFor={`${id}-name`} error={problem || undefined} errorId={`${id}-wrong`}>
        <Input id={`${id}-name`} value={name} maxLength={120} autoComplete="off" className="h-11" aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-wrong` : undefined}
          onChange={event => { setName(event.target.value); setProblem('') }} />
      </Field>
      {failed.length > 0 ? <Alert intent="error" size="sm" title="Not handed on">
        <ul className="m-0 list-none p-0">{failed.map(words => <li key={words}>{words}</li>)}</ul>
        Press Hand on again. What is saved isn’t saved twice.</Alert> : null}
    </ConfirmSheet>
  </>
}

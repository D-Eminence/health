import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Ban } from 'lucide-react'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Button, Field, Textarea } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import type { CancelTestsInput, TestsCancelled, WalkInRequestTest } from '../../../staff/labWalkIns'
import { isLostAnswer } from '../commerce/api'
import { useAttemptKey } from '../commerce/attemptKey'
import { reasonOf, settles } from '../commerce/stillUnsure'
import { Refused } from './Refused'
import { Choose, Tick } from './Tick'
import { walkInAnswer, WALK_IN_BEFORE_THE_KEY, WALK_IN_WORDS } from './walkInAnswer'

const REASONS = ['The patient doesn’t want it', 'No sample could be taken', 'Not for this age', 'Asked for by mistake'] as const
const OTHER = 'other'
const REASON_MIN = 8
const REASON_MAX = 500

/** Those that can be cancelled: a result that is there is corrected or withdrawn instead. */
const cancellable = (tests: readonly WalkInRequestTest[]) => tests.filter(test => !test.ended && !test.resultId)

/**
 * "Cancel tests", below the tests of a request, for those that have no result yet: which, and why. One whose sample was never taken comes
 * off the bill, also when it was paid; one whose sample was taken stays on it. The sheet keeps to the tests it was opened with: the
 * request is read again beneath it, and a press whose answer never came must stay the same press.
 */
export function CancelTests({ facilityId, requestId, tests: all, subject, onDone, onMoved }: {
  readonly facilityId: string; readonly requestId: string; readonly tests: readonly WalkInRequestTest[]; readonly subject: ReactNode
  readonly onDone: (cancelled: readonly WalkInRequestTest[], answer: TestsCancelled) => void
  /** The sheet is closed, and what is shown is to be read again: `why` where the request isn't as it was, or '' where an answer never came. */
  readonly onMoved: (why: string) => void
}) {
  const id = useId()
  const now = cancellable(all)
  const [open, setOpen] = useState(false)
  const [tests, setTests] = useState(now)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [reason, setReason] = useState('')
  const [other, setOther] = useState('')
  const [problem, setProblem] = useState<{ readonly at: 'tests' | 'reason' | 'other'; readonly text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState('')
  /** The same press again goes with the same key. Those whose answer never came, as far as no later answer says what became of them. */
  const keyFor = useAttemptKey()
  const lost = useRef(new Set<string>())
  const focus = useFocusById()
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])

  function start() {
    setTests(now)
    setChosen(new Set(now.length === 1 ? [now[0]!.workItemId] : []))
    setReason(''); setOther(''); setProblem(null); setRefused('')
    lost.current.clear()
    setOpen(true)
  }
  function close() {
    setOpen(false)
    if (lost.current.size > 0) onMoved('')
  }
  function lacks(at: 'tests' | 'reason' | 'other', text: string, box: string) { setProblem({ at, text }); setRefused(''); document.getElementById(box)?.focus() }

  async function save() {
    if (busy) return
    const these = tests.filter(test => chosen.has(test.workItemId)), typed = other.trim().replace(/\s+/g, ' ')
    if (these.length === 0) return lacks('tests', 'Tick at least one test.', `${id}-${tests[0]?.workItemId}`)
    if (!reason) return lacks('reason', 'Choose why.', `${id}-why-0`)
    if (reason === OTHER && typed.length < REASON_MIN) return lacks('other', `Write at least ${REASON_MIN} characters.`, `${id}-other`)
    const input: CancelTestsInput = { workItemIds: these.map(test => test.workItemId), reason: reason === OTHER ? typed : reason }
    const key = keyFor(JSON.stringify(input))
    setBusy(true); setProblem(null); setRefused('')
    const came = await walkInAnswer(staffApi.cancelLabWalkInTests(facilityId, requestId, input, key))
    if (isLostAnswer(came)) lost.current.add(key)
    else if (settles(came, WALK_IN_WORDS, WALK_IN_BEFORE_THE_KEY)) lost.current.delete(key)
    if (gone.current) return
    setBusy(false)
    if (came.ok) { setOpen(false); onDone(these, came.data); return }
    const why = reasonOf(came)
    if (lost.current.has(key)) { setRefused(`We don’t know yet if this was saved. ${isLostAnswer(came) ? '' : `${why} `}Press the same button again: it can’t be saved twice.`); return }
    if (!came.notAvailable && (came.status === 404 || came.status === 409)) {
      // All of them or none; but another press before this one may have been saved.
      const about = these.filter(test => came.named?.includes(test.workItemId)).map(test => test.testName).join(', ')
      setOpen(false)
      onMoved([lost.current.size > 0 ? '' : 'Nothing was cancelled.', about ? `${about}: ${why}` : why].filter(Boolean).join(' '))
      return
    }
    setRefused(why)
  }
  // With no test left to cancel the button goes, and the focus that the closing sheet gave back to it.
  const some = now.length > 0, had = useRef(some)
  useEffect(() => {
    if (had.current && !some && !open) focus('lab-record-title', true)
    had.current = some || open
  }, [some, open, focus])
  // Said below the last box, the words would stand behind the buttons of the sheet.
  useEffect(() => { if (problem) document.getElementById(`${id}-wrong`)?.scrollIntoView?.({ block: 'nearest' }) }, [problem, id])
  const wrong = (at: 'tests' | 'reason' | 'other') => problem?.at === at ? `${id}-wrong` : undefined
  const lacking = (at: 'tests' | 'reason') => problem?.at === at ? <p id={`${id}-wrong`} className="m-0 text-[14px] font-medium text-danger-ink">{problem.text}</p> : null

  return <>
    {now.length > 0 ? <Button id="lab-cancel-tests" variant="danger" icon={Ban} onClick={start}>{now.length === 1 && all.length === 1 ? 'Cancel this test' : 'Cancel tests'}</Button> : null}
    <ConfirmSheet open={open} onClose={close} busy={busy} destructive subject={subject} title={tests.length === 1 ? `Cancel ${tests[0]!.testName}` : 'Cancel tests'} closeLabel="Go back"
      confirmLabel={busy ? 'Saving…' : chosen.size > 1 ? 'Cancel these tests' : 'Cancel the test'} onConfirm={() => void save()}
      effect="Nothing more is done for a test that is cancelled, and no result comes." undo="It can’t be brought back. To do it after all, take a new request.">
      <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="mb-2 p-0 text-[15px] font-semibold text-ink">Which tests?</legend>{lacking('tests')}
          {tests.map(test => <Tick key={test.workItemId} id={`${id}-${test.workItemId}`} on={chosen.has(test.workItemId)} describedBy={wrong('tests')}
            onTick={on => { setProblem(null); setChosen(current => { const next = new Set(current); if (on) next.add(test.workItemId); else next.delete(test.workItemId); return next }) }}>
            {test.testName}<span className="block text-[14px] text-ink-2">{(all.find(({ workItemId }) => workItemId === test.workItemId) ?? test).sample ? 'The sample was taken: it stays on the bill.' : 'No sample yet: it comes off the bill.'}</span></Tick>)}
        </fieldset>
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="mb-2 p-0 text-[15px] font-semibold text-ink">Why?</legend>{lacking('reason')}
          {[...REASONS, OTHER].map((why, at) => <Choose key={why} id={`${id}-why-${at}`} name={`${id}-why`} on={reason === why} describedBy={wrong('reason')}
            onChoose={() => { setProblem(null); setReason(why) }}>{why === OTHER ? 'Another reason' : why}</Choose>)}
        </fieldset>
        {reason === OTHER ? <Field label="What is the reason?" htmlFor={`${id}-other`} error={problem?.at === 'other' ? problem.text : undefined} errorId={`${id}-wrong`}>
          <Textarea id={`${id}-other`} rows={3} value={other} maxLength={REASON_MAX} aria-invalid={problem?.at === 'other' || undefined} aria-describedby={wrong('other')}
            onChange={event => { setProblem(null); setOther(event.target.value) }} />
        </Field> : null}
      </fieldset>
      {refused ? <Refused focused text={refused} /> : null}
    </ConfirmSheet>
  </>
}

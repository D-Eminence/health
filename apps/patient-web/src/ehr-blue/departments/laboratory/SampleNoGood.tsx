import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Ban } from 'lucide-react'
import { ConfirmSheet } from '../../../kasuwa/parts'
import { Button, Field, Input, cx } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import type { NoGoodReason, SampleNoGoodInput } from '../../../staff/labWalkIns'
import { isLostAnswer } from '../commerce/api'
import { Refused } from './Refused'
import { Tick } from './Tick'
import { walkInAnswer } from './walkInAnswer'

const REASONS: readonly { readonly value: NoGoodReason; readonly label: string }[] = [
  { value: 'haemolysed', label: 'Haemolysed' }, { value: 'clotted', label: 'Clotted' }, { value: 'too_little', label: 'Too little' },
  { value: 'wrong_tube', label: 'Wrong tube' }, { value: 'leaked_or_broken', label: 'Leaked or broken' },
  { value: 'may_be_swapped', label: 'It may be someone else’s' }, { value: 'too_old', label: 'Too old' }, { value: 'other', label: 'Something else' },
]
const NOTE_MIN = 3
const NOTE_MAX = 200

interface Test { readonly workItemId: string; readonly testName: string }

/**
 * "Sample no good", for a walk-in's sample that was taken, also when they have gone home: why, and for which of the tests in
 * the tube. From then on nothing can be entered on it, and the test waits for a new sample. The server may name other tests
 * of the same tube, which are asked about next.
 */
export function SampleNoGood({ facilityId, requestId, tests, known, subject, onSaved }: {
  readonly facilityId: string; readonly requestId: string
  /** The tests of this tube. */
  readonly tests: readonly Test[]
  /** Every test of the request, by which the server's answer is named. */
  readonly known: readonly Test[]
  readonly subject: ReactNode
  /**
   * This sheet is closed, and what is shown is to be read again: those that are no good now, or none where it isn't known
   * (the answer never came) or a colleague was there first. `swap`: it is to be settled now whose sample it is.
   */
  readonly onSaved: (workItemIds: readonly string[], swap: boolean) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<NoGoodReason | ''>('')
  const [note, setNote] = useState('')
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  /** The other tests the server found in the tube, once the first are saved. */
  const [also, setAlso] = useState<readonly Test[] | null>(null)
  const [problem, setProblem] = useState<{ at: 'reason' | 'note' | 'tests' | 'save'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  /** The press whose answer never came: the same one again goes with the same key. */
  const lost = useRef<{ said: string; key: string } | null>(null)
  /** What is no good now. Told once the sheet closes, as the page may have no place for it any more. */
  const saved = useRef<readonly string[]>([])
  const swap = useRef(false)
  /** What the page shows may not be so any more: an answer never came, or the sample isn't as it was. */
  const doubt = useRef(false)
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  const offered = also ?? tests
  // The next question takes the place of the first, and of the button that was pressed: on to its first answer.
  const next = also?.[0]?.workItemId
  useLayoutEffect(() => { if (next) document.getElementById(`${id}-${next}`)?.focus() }, [id, next])
  const names = (of: readonly Test[]) => of.map(test => test.testName).join(', ')

  function start() {
    setReason(''); setNote(''); setAlso(null); setProblem(null)
    setChosen(new Set(tests.map(test => test.workItemId)))
    setOpen(true)
  }
  function close() {
    setOpen(false)
    const done = saved.current, unsure = doubt.current, asked = swap.current
    saved.current = []; doubt.current = false; swap.current = false
    if (done.length > 0 || unsure) onSaved(done, asked)
  }
  const pick = (workItemId: string, on: boolean) => { setProblem(null); setChosen(current => { const next = new Set(current); if (on) next.add(workItemId); else next.delete(workItemId); return next }) }
  function missing(at: 'reason' | 'note' | 'tests', text: string, box: string) { setProblem({ at, text }); document.getElementById(box)?.focus() }

  async function save() {
    if (busy) return
    const written = note.trim().replace(/\s+/g, ' ')
    const workItemIds = offered.map(test => test.workItemId).filter(test => chosen.has(test))
    if (!reason) return missing('reason', 'Choose why it can’t be used.', `${id}-${REASONS[0]!.value}`)
    if (reason === 'other' && written.length < NOTE_MIN) return missing('note', 'Say what is wrong with it.', `${id}-note`)
    if (workItemIds.length === 0) return missing('tests', 'Tick at least one test.', `${id}-${offered[0]!.workItemId}`)
    const input: SampleNoGoodInput = { workItemIds, reason, note: reason === 'other' ? written : null }
    const said = JSON.stringify(input)
    const key = lost.current?.said === said ? lost.current.key : crypto.randomUUID()
    setBusy(true); setProblem(null)
    const result = await walkInAnswer(staffApi.labWalkInSampleNoGood(facilityId, requestId, input, key))
    lost.current = isLostAnswer(result) ? { said, key } : null
    if (gone.current) return
    setBusy(false)
    if (!result.ok) {
      if (lost.current || (!result.notAvailable && (result.status === 404 || result.status === 409))) doubt.current = true
      setProblem({ at: 'save', text: lost.current ? 'We don’t know yet if this was saved. Press the button again: it can’t be saved twice.'
        : result.notAvailable ? 'This can’t be saved here yet.' : result.error })
      return
    }
    const more = result.data.sameTube.flatMap(other => known.filter(test => test.workItemId === other))
    saved.current = [...saved.current, ...workItemIds]
    if (result.data.swapQuestion) swap.current = true
    if (more.length === 0) { close(); return }
    setAlso(more); setChosen(new Set())
  }

  return <>
    <Button variant="ghost" icon={Ban} onClick={start}>Sample no good<span className="sr-only">: {names(tests)}</span></Button>
    <ConfirmSheet open={open} onClose={close} busy={busy} subject={subject} title={also ? 'These too?' : 'Sample no good'}
      effect={also ? <span id={`${id}-also`}>These were in the same tube as the one you marked. Tick each one that can’t be used either, or press Cancel.</span>
        : <>Nothing more can be entered on this sample{tests.length === 1 ? <> for <strong>{tests[0]!.testName}</strong></> : null}. A new one is needed. It costs nothing extra.</>}
      confirmLabel="Mark as no good" onConfirm={() => void save()}>
      {also ? null : <fieldset aria-describedby={problem?.at === 'reason' ? `${id}-wrong` : undefined} className="m-0 flex min-w-0 flex-col border-0 p-0">
        <legend className="mb-2 p-0 text-[0.9375rem] font-semibold text-ink">Why can’t it be used?</legend>
        {problem?.at === 'reason' ? <p id={`${id}-wrong`} className="m-0 mb-2 text-[0.875rem] font-medium text-danger-ink">{problem.text}</p> : null}
        {REASONS.map(({ value, label }) => <label key={value} htmlFor={`${id}-${value}`} className={cx('flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3', reason === value && 'bg-subtle')}>
          <input id={`${id}-${value}`} type="radio" name={`${id}-why`} checked={reason === value} aria-describedby={problem?.at === 'reason' ? `${id}-wrong` : undefined}
            onChange={() => { setReason(value); setProblem(null) }} className="m-0 size-5 shrink-0 cursor-pointer accent-[var(--color-brand)]" />
          <span className="text-[0.9375rem] text-ink">{label}</span>
        </label>)}
      </fieldset>}
      {!also && reason === 'other' ? <Field label="What is wrong with it?" htmlFor={`${id}-note`} error={problem?.at === 'note' ? problem.text : undefined} errorId={`${id}-note-wrong`}>
        <Input id={`${id}-note`} value={note} maxLength={NOTE_MAX} autoComplete="off" className="h-11" aria-invalid={problem?.at === 'note' || undefined}
          aria-describedby={problem?.at === 'note' ? `${id}-note-wrong` : undefined} onChange={event => { setNote(event.target.value); setProblem(null) }} />
      </Field> : null}
      {offered.length > 1 || also ? <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-[0.9375rem] font-semibold text-ink">{also ? 'In the same tube' : 'For which tests?'}</legend>
        {problem?.at === 'tests' ? <p id={`${id}-none`} className="m-0 text-[0.875rem] font-medium text-danger-ink">{problem.text}</p> : null}
        {offered.map(test => <Tick key={test.workItemId} id={`${id}-${test.workItemId}`} on={chosen.has(test.workItemId)} describedBy={problem?.at === 'tests' ? `${id}-none` : also ? `${id}-also` : undefined}
          onTick={on => pick(test.workItemId, on)}>{test.testName}</Tick>)}
      </fieldset> : null}
      {problem?.at === 'save' ? <Refused focused text={problem.text} /> : null}
    </ConfirmSheet>
  </>
}

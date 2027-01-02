import type { LabResult } from '../../../staff/api'
import { isCritical } from '../../../staff/labWithdrawal'
import { Choose } from './Tick'

/*
 * "Does this result need a doctor now?": asked of whoever checks a walk-in's result, and of whoever takes one back that nobody
 * had checked. Nobody else may see it in time: there is often no doctor behind a request made at the counter.
 */
export const NEEDS_DOCTOR = 'Does this result need a doctor now?'
export const ANSWER_FIRST = 'Answer this first.'
/** Said where the result can't be shown: nobody answers “No” to a value they can't see (the clinical read of 2 Jan 2027). */
export const CANT_SEE_IT = 'If you can’t see it, answer Yes.'

/** Nothing is chosen for them. `wrong`: pressed without an answer. `busy`: it is being sent, as it stands. `about`: what says which result it is. */
export function NeedsDoctor({ id, answer, onAnswer, wrong, busy, about, result }: {
  readonly id: string; readonly answer: boolean | null; readonly onAnswer: (critical: boolean) => void; readonly wrong: boolean; readonly busy: boolean; readonly about?: string
  /** The result being checked, whose flag “No” leaves as it is; null where it is taken back. */
  readonly result: LabResult | null
}) {
  const flagged = answer === false && result !== null && isCritical(result.revisions.find(({ version }) => version === result.currentVersion))
  return <div role="radiogroup" aria-labelledby={`${id}-question`} aria-invalid={wrong || undefined} aria-describedby={[about, wrong && `${id}-wrong`].filter(Boolean).join(' ') || undefined} className="flex flex-col gap-2">
    <p id={`${id}-question`} className="m-0 text-[0.9375rem] font-medium text-ink">{NEEDS_DOCTOR}</p>
    {wrong ? <p id={`${id}-wrong`} className="m-0 text-[0.8125rem] font-medium text-danger-ink">{ANSWER_FIRST}</p> : null}
    <div className="grid grid-cols-2 gap-2">
      {[true, false].map(critical => <Choose key={String(critical)} id={critical ? id : `${id}-no`} name={id} on={answer === critical} disabled={busy} describedBy={wrong ? `${id}-wrong` : undefined}
        onChoose={() => onAnswer(critical)}>{critical ? 'Yes' : 'No'}</Choose>)}
    </div>
    <div role="status">{flagged ? <p className="m-0 text-[0.875rem] text-ink-2">It is flagged critical, and “No” doesn’t take the flag away. If the flag is wrong, close this and correct the result first: the same value, the right flag, and the
      reason “Flag corrected”.</p> : null}</div>
  </div>
}

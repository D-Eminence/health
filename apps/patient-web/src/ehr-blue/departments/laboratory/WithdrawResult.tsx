import { useId, useState, type ReactNode } from 'react'
import { formatTimeOrDateTime } from '@hid/ui/display'
import { isHidApiError } from '@hid/http'
import { Ban } from 'lucide-react'
import { Modal } from '../../../kasuwa/interactive'
import { Alert, Button, Card, CardHeader } from '../../../kasuwa/ui'
import type { LabExecution, LabResult, LabResultWithdrawal } from '../../../staff/api'
import { criticalSteps, FIND_WHOSE_NOW, REASON_WORDS, wasCriticalWords, WITHDRAW_REASONS, WITHDRAWN, withdrawReason, type AskedBy, type LabWithdrawal, type WithdrawReason } from '../../../staff/labWithdrawal'
import { correctionWaiting, LAB_RESULTS_HIDDEN, type LabResultsHiddenReason } from './labText'
import { ResultValue, stepProblem, type LabSubject } from './labSteps'
import { CANT_SEE_IT, NeedsDoctor } from './NeedsDoctor'
import { ASK_WHO_ENDS, useEndsForWrongPerson } from './WrongPersonLink'

/*
 * A laboratory withdraws its own result, at any step (INTERFACE_CONTRACT.md, "Withdrawing a result"): the window that asks
 * why, what a press that didn't do it says, and the result once it is withdrawn, with what to do now. A result on an order
 * from another facility isn't withdrawn here: its own way is on that order.
 */

/** What a press that didn't withdraw it said. It stands beside the button until the next press, also once the window is closed. */
export interface WithdrawProblem {
  readonly text: string
  /** Whether it may have been withdrawn after all: the same request is sent again. */
  readonly unknown?: true
  /** The result changed meanwhile: it is read again, and shown as it is now before it can be pressed again. */
  readonly changed?: true
}

/** Who asked for the test, and whether the patient is known to be 18 or older: else an adult may be named, who is phoned for the child. */
type Asked = AskedBy & { readonly adult: boolean }
const PATIENT = (adult: boolean) => `phone the patient${adult ? '' : ', or the adult named for a child'}, and tell them not to use the result.`
const PATIENT_NOW = (adult: boolean) => `phone the patient${adult ? '' : ', or the adult named for a child,'} now. Tell them not to use the result, and to go to a hospital now if they feel unwell.`
const first = (words: string) => words[0]!.toUpperCase() + words.slice(1)

/** Where the request couldn't be read: whether a doctor asked isn't known, so nobody is told that there was none. */
const IF_A_PAPER = 'If a doctor asked for this test, phone that doctor now.'

const DONT_KNOW = 'We don’t know if it was withdrawn. Press again: it can’t be done twice.'
export const RESULT_CHANGED = 'This result changed after you opened it. It was not withdrawn. Check it as it is now, then press again if it is still wrong.'
/** Whom a withdrawal that was refused leaves to be told by phone: of a walk-in that no doctor asked for, whoever has a released result is the patient. */
const phoneNow = ({ doctor, adult }: Asked, released: boolean) => doctor ? 'Phone the doctor and the clinical lead now.'
  : doctor === null ? `${IF_A_PAPER}${released ? ` If not, ${PATIENT(adult)}` : ''} Then phone the clinical lead now.`
  : released ? `${first(PATIENT(adult))} Then phone the clinical lead now.` : 'Phone the clinical lead now.'

/** Of a walk-in's result that belongs to another person: then none of the request is this person's. */
const WHOLE_REQUEST = 'This request was made here, so use Wrong person instead: it ends the whole request, and takes back each result.'
/** The person and the sample can be right: ending the whole request would take back good results, and mean another needle. */
const ONLY_THIS_ONE = `Is only this result on the wrong request? Then choose “${REASON_WORDS.wrong_test_or_double}”.`

/** Before what is to be done only then, where the reason doesn't say. */
const IF_ANOTHERS = 'If it was another person’s result:'

/** Whether an error leaves open what became of the request: nothing came back, or the service failed. */
const noAnswer = (caught: unknown) => !isHidApiError(caught) || caught.status === 0 || caught.status === 408 || caught.status >= 500

/** A refused withdrawal, or one with no answer, in plain words. */
export function withdrawProblem(caught: unknown, asked: Asked, released: boolean): WithdrawProblem {
  if (!isHidApiError(caught) || noAnswer(caught)) return { text: DONT_KNOW, unknown: true }
  // A backend without this route answers 404 too, but not with this code: then nobody can do it yet.
  if (caught.status === 404) return { text: caught.code === 'LAB_RESULT_NOT_FOUND' ? `You can’t withdraw this result here. ${phoneNow(asked, released)}`
    : `This can’t be done yet. The result was not withdrawn. ${phoneNow(asked, released)}` }
  if (caught.status === 412) return { changed: true, text: RESULT_CHANGED }
  if (caught.status === 403) return { text: `You can’t withdraw this result. ${phoneNow(asked, released)}` }
  if (caught.code === 'ORDER_FROM_ANOTHER_FACILITY') return { text: 'This order came from another facility, so its result can’t be withdrawn here. Phone that facility now.' }
  if (caught.code === 'USE_WRONG_PERSON') return { text: `The result was not withdrawn. ${WHOLE_REQUEST}` }
  if (caught.code === 'IDEMPOTENCY_CONFLICT') return { text: 'The result was not withdrawn. Press again.' }
  return { text: `The result was not withdrawn. ${stepProblem(caught, 'Try again.')}` }
}

/** The clinical lead's words (30 Dec 2026). The notices to clinicians are off, so the page has to say it. */
const PHONE_WHO_ASKED = 'Phone the clinician who asked for the test.'
const PHONE_WHO_ASKED_NOW = 'Phone the clinician who asked for the test now.'
/** Of a walk-in that no doctor asked for, whoever has the result is the patient; and nobody else will see the patient with a critical value. */
const NO_DOCTOR = 'No doctor asked for this test here.'

const whomToPhone = ({ doctor, adult }: Asked, released: boolean) => doctor ? PHONE_WHO_ASKED
  : doctor === null ? `${IF_A_PAPER}${released ? ` If not, ${PATIENT(adult)}` : ''}` : released ? `${NO_DOCTOR} ${first(PATIENT(adult))}` : ''

/**
 * What a critical value asks for before it is withdrawn, or null: whom to phone now, and nothing of whose sample it was while the reason isn't
 * known. It gives no value away, so it stays also while the results are hidden.
 */
export function criticalWarning(result: LabResult, asked: Asked, said = false): string | null {
  const critical = wasCriticalWords(result, said)
  const released = result.currentReleasedVersion != null
  const whom = asked.doctor ? [PHONE_WHO_ASKED_NOW] : asked.doctor === null ? [IF_A_PAPER, released && `If not, ${PATIENT_NOW(asked.adult)}`] : [released && `${NO_DOCTOR} ${first(PATIENT_NOW(asked.adult))}`]
  return critical && [critical, ...whom].filter(Boolean).join(' ')
}

/** A page left open keeps what it showed, so whoever may have one is phoned. Before the press it is still there for everyone. */
const ONCE_WITHDRAWN = 'Once you withdraw it, nobody who opens it will see it any more. A page that is already open may still show it, so phone.'
/** One never released may have been phoned all the same: laboratories phone urgent values first. */
const NOT_RELEASED = 'It was not released. If you phoned it to anyone, phone them again.'
const NO_LONGER_SHOWN = 'It is no longer shown to anyone who opens it. A page that is already open may still show it, so phone.'

/**
 * "Withdraw this result?": the test, its sample and the patient, why (nothing chosen for them), what happens, and Correct it instead
 * where only the number is wrong. Mounted while it is open, so it opens afresh each time. What a press that failed says is beside the buttons, so it is in view on a phone too.
 */
export function WithdrawWindow({ execution, sample, hidden, subject, asked, problem, busy, checking, canCorrect, marked = false, askCritical = false, wrongPerson, onCorrect, onClose, onWithdraw }: {
  readonly execution: LabExecution
  readonly sample: string
  /** The results can't be shown just now (their read failed): neither can this one's value. */
  readonly hidden: LabResultsHiddenReason | null
  readonly subject: LabSubject
  readonly asked: Asked
  readonly problem: WithdrawProblem | null
  readonly busy: boolean
  /** The result is being read again after it changed: nothing is withdrawn before it shows. */
  readonly checking: boolean
  readonly canCorrect: boolean
  /** Somebody answered of it that it needs a doctor now. */
  readonly marked?: boolean
  /** Of a walk-in, and nobody had checked it: whoever takes it back says whether it needs a doctor now. */
  readonly askCritical?: boolean
  /** Of a walk-in: the way to end the whole request, where the result belongs to another person. */
  readonly wrongPerson?: ReactNode
  readonly onCorrect: () => void
  readonly onClose: () => void
  readonly onWithdraw: (reason: WithdrawReason, critical?: boolean) => void
}) {
  const id = useId()
  const [reason, setReason] = useState<WithdrawReason | null>(null)
  const [missing, setMissing] = useState(false)
  // Said of one version: of the next nobody has said anything yet.
  const [said, setSaid] = useState<{ readonly version: number; readonly critical: boolean } | null>(null)
  const [unanswered, setUnanswered] = useState(false)
  const result = execution.result!
  const needsDoctor = said?.version === result.currentVersion ? said.critical : null
  const released = result.currentReleasedVersion != null
  const correction = correctionWaiting(result)
  const critical = criticalWarning(result, asked, marked)
  const phone = whomToPhone(asked, released)
  // Not while an answer is on its way, or was sent and not answered: the same one is sent again then, and it was given to a value that could be seen.
  const unseen = askCritical && hidden !== null && !(needsDoctor !== null && (busy || problem?.unknown))
  const waiting = busy || checking
  const ends = useEndsForWrongPerson()
  const close = () => { if (!busy) onClose() }
  function press() {
    if (waiting) return
    const noAnswer = askCritical && needsDoctor === null
    if (reason && !noAnswer) return askCritical ? onWithdraw(reason, needsDoctor!) : onWithdraw(reason)
    setMissing(!reason); setUnanswered(noAnswer)
    document.getElementById(reason ? `${id}-doctor` : `${id}-${WITHDRAW_REASONS[0]}`)?.focus()
  }
  return <Modal open onClose={close} title="Withdraw this result?" footer={<>
    {problem ? <Alert intent="error" size="sm" className="sm:basis-full">{problem.text}</Alert> : null}
    <div className="flex gap-2">
      <Button size="lg" className="flex-1 sm:flex-none" aria-disabled={busy || undefined} onClick={close}>{problem?.unknown ? 'Close' : 'Keep it'}</Button>
      <Button size="lg" className="flex-1 sm:flex-none" variant="destructive" icon={Ban} aria-busy={waiting || undefined} aria-disabled={waiting || undefined} onClick={press}>Withdraw result</Button>
    </div>
  </>}>
    {/* Close together, with the buttons side by side: on a phone every reason has to be in view, or at least begin there. */}
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <p className="m-0 text-title-3 text-ink break-words">{execution.test.name}</p>
        {sample ? <p className="m-0 text-[0.875rem] text-ink-2 tabular break-words">Sample number {sample}</p> : null}
        {hidden ? <p className="m-0 text-[0.875rem] text-ink-2">{LAB_RESULTS_HIDDEN[hidden]}</p> : <div className="flex flex-wrap items-baseline gap-x-3">
          {correction ? <p className="m-0 text-[0.875rem] text-ink-2">Released value</p> : null}
          <ResultValue result={result} version={correction ? result.currentReleasedVersion! : undefined} range={false} />
        </div>}
      </div>
      {subject.banner}
      {critical || phone ? <Alert intent={critical ? 'error' : 'warning'} size="sm" live={false} title={critical}>{critical ? null : phone}</Alert> : null}
      {/* Both above the question: on a phone what stands below it is out of view. */}
      <p className="m-0 text-[0.875rem] text-ink-2">{correction ? <><strong className="font-medium text-ink">The released result and the waiting correction both go.</strong> </> : null}
        <strong className="font-medium text-ink">This can’t be undone.</strong> If the result was right after all, the test has to be requested again.</p>
      <p className="m-0 text-[0.875rem] text-ink-2"><span>{correction ? 'Only the correction is wrong?' : 'Only the number is wrong, and the right one is this patient’s?'}</span>{' '}
        {canCorrect ? <Button variant="link" aria-disabled={waiting || undefined} onClick={() => { if (!waiting) onCorrect() }}>Correct it instead</Button> : 'Ask a colleague to correct it instead.'}</p>
      <div role="radiogroup" aria-labelledby={`${id}-why`} aria-invalid={missing || undefined} aria-describedby={missing ? `${id}-error` : undefined} className="flex flex-col">
        <p id={`${id}-why`} className="m-0 text-[0.9375rem] font-medium text-ink">Why?</p>
        {missing ? <p id={`${id}-error`} className="m-0 text-[0.8125rem] font-medium text-danger-ink">Choose why.</p> : null}
        {WITHDRAW_REASONS.map(value => <label key={value} htmlFor={`${id}-${value}`} className="flex min-h-10 cursor-pointer items-center gap-3 text-[0.9375rem] text-ink">
          <input id={`${id}-${value}`} type="radio" name={`${id}-reason`} value={value} checked={reason === value} disabled={busy} className="size-5 shrink-0 accent-brand-fill"
            onChange={() => { setReason(value); setMissing(false) }} />{REASON_WORDS[value]}
        </label>)}
      </div>
      {wrongPerson && reason === 'other_person' ? <div role="status"><Alert intent="warning" size="sm" live={false} action={ends ? wrongPerson : undefined}>{WHOLE_REQUEST} {ends ? '' : `${ASK_WHO_ENDS} `}{ONLY_THIS_ONE}</Alert></div> : null}
      {unseen ? <p id={`${id}-unseen`} className="m-0 text-[0.875rem] font-medium text-ink">{CANT_SEE_IT}</p> : null}
      {askCritical ? <NeedsDoctor id={`${id}-doctor`} about={unseen ? `${id}-unseen` : undefined} answer={needsDoctor} wrong={unanswered} busy={busy} result={null}
        onAnswer={critical => { setSaid({ version: result.currentVersion, critical }); setUnanswered(false) }} /> : null}
      <p className="m-0 text-[0.875rem] text-ink-2">{released ? ONCE_WITHDRAWN
        : `${NOT_RELEASED}${asked.doctor ? ' The doctor will see that the lab can’t give this result.' : ''}`} The lab keeps a record.</p>
    </div>
  </Modal>
}

/** A result withdrawn on this page: the answer, and the reason chosen here, which another person's earlier press may not have had. */
export interface WithdrawnHere {
  readonly execution: LabExecution
  readonly answer: LabResultWithdrawal
  readonly asked: WithdrawReason
  /** What was answered here to whether it needs a doctor now, where that was asked. */
  readonly critical?: boolean
}

/** The result as the answer has it: withdrawn, whatever a read made before, or one that fails after, says. */
export function executionWithdrawn({ execution, answer }: WithdrawnHere): LabExecution {
  return { ...execution, result: { ...execution.result!, ...answer.result, status: 'entered_in_error', withdrawal: answer.withdrawal } }
}

/** The withdrawals that another person's result, or another person's sample, may be behind. */
const MIXED_UP: ReadonlySet<WithdrawReason | null> = new Set<WithdrawReason | null>(['other_person', 'sample_mix_up'])
export const isMixUp = (withdrawal: Pick<LabWithdrawal, 'reason'> | undefined, asked?: WithdrawReason) => MIXED_UP.has(withdrawReason(withdrawal?.reason)) || MIXED_UP.has(asked ?? null)

/**
 * What to do now, one line each. The software tells the doctor nothing, so the first is always to phone. Not `newRequest`: the whole request was
 * ended, and its page says itself that the right person needs a new one and a new sample, so nothing here may read as "hand them this result".
 */
export function stepsFor(result: LabResult, reasons: ReadonlySet<WithdrawReason>, released: boolean, asked: Asked, said: boolean, newRequest = true): string[] {
  const critical = criticalSteps(result, [...reasons], asked, said)
  const mixed = [...reasons].some(reason => MIXED_UP.has(reason))
  // At a laboratory's own counter this reason is also the one for a result on the wrong request (ONLY_THIS_ONE), which may be somebody else's.
  const perhaps = asked.walkIn && reasons.has('wrong_test_or_double') && !mixed
  // The sample of another person's result is most likely that person's too.
  const again = reasons.has('sample_unusable') || reasons.has('sample_mix_up') ? ', and take a new sample.'
    : `${reasons.has('other_person') ? ', and take a new sample. Use the same sample only if you are sure that just the typing was mixed up, and that it is this patient’s and still good.'
      : '. The same sample may be used, but only if you are sure that it is this patient’s and still good.'} Then enter when it was really taken, not today’s time.`
  return [
    ...critical.steps,
    perhaps && critical.steps.length > 0 ? `${IF_ANOTHERS} ${FIND_WHOSE_NOW}` : '',
    whomToPhone(asked, released),
    released ? '' : NOT_RELEASED,
    released && asked.doctor ? 'Phone the ward or clinic too. Ask the doctor looking after this patient today to check what was done because of it.' : '',
    (mixed || perhaps) && released ? `${mixed ? '' : `${IF_ANOTHERS} `}Phone the clinical lead and the data protection officer now. Do not write any patient’s name in a message.` : '',
    mixed ? `${newRequest ? 'Make sure the right person gets their result: withdrawing this one does not give it to them. ' : ''}Check the tests ordered or handled with it.` : '',
    reasons.has('result_not_reliable') ? 'Check the other results from the same run.' : '',
    reasons.has('wrong_test_or_double') && critical.steps.length === 0 ? 'Check that the right result is there.' : '',
    critical.again || !newRequest ? '' : `If this patient still needs the test, ${asked.walkIn ? 'make' : 'ask the doctor for'} a new request${again}`,
    released ? 'Tell anyone who has a printed copy not to use it.' : '',
    released ? 'Tell the cash desk: the repeat should not be charged again.' : '',
  ].filter(Boolean)
}

/** "at 10:14" today, "on 29 Dec 2026, 10:14" later. */
function whenText(at: string): string {
  const time = formatTimeOrDateTime(at)
  return !time ? '' : time.includes(',') ? ` on ${time}` : ` at ${time}`
}

const wasReleased = (result: LabResult) => result.revisions.some(revision => revision.releaseStatus === 'released')

export const withdrawnTitleId = (resultId: string) => `lab-withdrawn-${resultId}`

/** A withdrawn result: when, by whom and why, and what to do now. Never its value. */
export function WithdrawnCard({ execution, here, routed, asked: by, needsDoctor = false }: {
  readonly execution: LabExecution
  /** Where this page withdrew it, or asked to. */
  readonly here?: WithdrawnHere
  /** On an order from another facility, which has its own steps. */
  readonly routed: boolean
  readonly asked: Asked
  /** Somebody on this page said so of it, at its check or as it was taken back. */
  readonly needsDoctor?: boolean
}) {
  const id = useId()
  const result = execution.result!
  const { withdrawal } = result
  const reason = withdrawReason(withdrawal?.reason)
  const released = here?.answer.withdrawal.wasReleased ?? wasReleased(result)
  const again = here?.answer.alreadyWithdrawn === true
  const asked = again && here.asked !== reason ? here.asked : null
  const who = withdrawal && withdrawal.byYou !== undefined ? withdrawal.byYou ? ' by you' : ' by a colleague' : ''
  return <Card>
    <CardHeader as="h2" title={<span id={withdrawnTitleId(result.id)} tabIndex={-1} className="outline-none">{WITHDRAWN}: {execution.test.name}</span>} />
    <div className="flex flex-col gap-3 p-5 text-[0.9375rem] text-ink">
      <p className="m-0"><strong className="font-medium">{again ? 'Already withdrawn' : WITHDRAWN}{who}{withdrawal ? whenText(withdrawal.at) : ''}.</strong>
        {routed ? null : released ? ` ${NO_LONGER_SHOWN}` : by.doctor ? ' The doctor will see that the lab can’t give this result.' : null}</p>
      {reason ? <p className="m-0">Reason: {REASON_WORDS[reason]}.</p> : null}
      {asked ? <p className="m-0">You chose: {REASON_WORDS[asked]}.</p> : null}
      {again && here.critical ? <p className="m-0 font-medium">Your “Yes” may not be saved, because the result was already withdrawn. Make sure that somebody calls the patient now{by.adult ? '' : ', or the adult named for a child'}.</p> : null}
      {routed ? null : <>
        <h3 id={`${id}-steps`} className="m-0 text-[0.9375rem] font-semibold text-ink">What to do now</h3>
        <ol aria-labelledby={`${id}-steps`} className="m-0 flex list-decimal flex-col gap-2 pl-5">
          {stepsFor(result, new Set([reason, asked].filter(value => value !== null)), released, by, needsDoctor).map(step => <li key={step}>{step}</li>)}
        </ol>
      </>}
    </div>
  </Card>
}

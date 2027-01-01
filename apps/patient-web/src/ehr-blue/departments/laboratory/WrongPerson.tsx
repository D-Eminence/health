import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, FlaskConical, Plus } from 'lucide-react'
import { ConfirmSheet, FormActions, FormPage, PageState } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, EmptyState, Field, Textarea } from '../../../kasuwa/ui'
import { staffApi, type LabResult } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { criticalSteps, FIND_WHOSE_NOW, isWithdrawn } from '../../../staff/labWithdrawal'
import { ageOf, type WalkInRequest, type WalkInRequestTest, type WrongPersonEnded, type WrongPersonInput } from '../../../staff/labWalkIns'
import { isLostAnswer, type CommerceResult } from '../commerce/api'
import { useAttemptKey } from '../commerce/attemptKey'
import { naira } from '../commerce/money'
import { NotSaved } from '../commerce/NotSaved'
import { reasonOf, settles } from '../commerce/stillUnsure'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { useDeptAccess } from '../parts/access'
import { useAskBeforeLeaving } from '../parts/askBeforeLeaving'
import { CALLS_PERMISSION } from './calls'
import { readRecord } from './labRecord'
import { requestBanner } from './LabRequest'
import { ResultValue } from './labSteps'
import { useStaysInView } from './listFocus'
import { WhoseSampleLink } from './MaySwapped'
import { NeedsDoctor } from './NeedsDoctor'
import { Refused } from './Refused'
import { detailsHref, requestHref } from './requestSearch'
import { wholeYears } from './stage'
import { walkInAnswer, WALK_IN_BEFORE_THE_KEY, WALK_IN_WORDS } from './walkInAnswer'
import { readWalkInRequest } from './walkInRequest'
import { stepsFor } from './WithdrawResult'
import { ASK_WHO_ENDS, useEndsForWrongPerson, WRONG_PERSON } from './WrongPersonLink'

const WORDS: Readonly<Record<string, string>> = {
  ...WALK_IN_WORDS,
  IDEMPOTENCY_CONFLICT: 'An earlier try was already saved with other answers. Look at the request before you press again.',
  WORK_ENDED: 'Nothing was saved: a test of this request was cancelled or ended already.',
  CRITICAL_ANSWER_NEEDED: 'Nothing was saved. Say first of each result above whether it needs a doctor now.',
}
/** What ends here is never more than was looked at. */
const LOOK_AGAIN = 'The request changed while this page was open, so nothing was saved. Look at it again before you press.'
const NOT_LOOKED_AT = 'Nothing was saved: the request couldn’t be looked at again first. Press the button again.'
const NOW_SHOWN = 'Nothing was saved: a result can be shown now that couldn’t be shown before. Look at it before you press.'
const REASON_MIN = 8
const REASON_MAX = 500

/** A request with the results of its tests as the laboratory has them; one that couldn't be read isn't among them. `urgent`: whose checker said that it needs a doctor now. */
interface Opened { readonly request: WalkInRequest; readonly results: ReadonlyMap<string, LabResult>; readonly urgent: ReadonlySet<string> }

async function readResults(facilityId: string, { tests }: WalkInRequest): Promise<Omit<Opened, 'request'>> {
  const results = new Map<string, LabResult>(), urgent = new Set<string>()
  await Promise.all(tests.filter(test => test.resultId && !test.ended).map(async ({ workItemId, resultId, giveOut }) => {
    if (giveOut?.file === 'CRITICAL_PAPER_ONLY') urgent.add(workItemId)
    try {
      const { accessionId, walkIn } = await staffApi.labWorkItem(facilityId, workItemId)
      if (walkIn?.call?.about === 'critical') urgent.add(workItemId)
      const { executions } = await readRecord(facilityId, accessionId!, true)
      const result = executions.find(execution => execution.result?.id === resultId)?.result
      if (result) results.set(workItemId, result)
    } catch { /* The page says that it can't be shown. */ }
  }))
  return { results, urgent }
}
async function readOpened(facilityId: string, requestId: string, signal?: AbortSignal): Promise<CommerceResult<Opened>> {
  const came = await readWalkInRequest(facilityId, requestId, signal)
  return came.ok ? { ok: true, data: { request: came.data, ...await readResults(facilityId, came.data) } } : came
}

const open = ({ tests }: WalkInRequest) => tests.filter(test => !test.ended)
const namesOf = (tests: readonly WalkInRequestTest[]) => tests.map(({ testName }) => testName).join(', ')
const standing = ({ detailsVersion, tests }: WalkInRequest) => JSON.stringify([detailsVersion, tests.map(({ workItemId, ended, sample, resultId, resultVersion }) => [workItemId, Boolean(ended), sample?.collectedAt ?? null, resultId, resultVersion ?? null])])
const version = (result: LabResult) => `${result.currentVersion} ${result.status}`
/** Whether it isn't as it was looked at: who it is for, its tests, their samples or their results. */
const moved = (was: Opened, now: Opened) => standing(was.request) !== standing(now.request)
  || [...now.results].some(([id, result]) => was.results.has(id) && version(was.results.get(id)!) !== version(result))

/** Whether the test has a result that is taken back here: not one that was before. */
const hasResult = ({ results }: Opened, test: WalkInRequestTest) => {
  const result = results.get(test.workItemId)
  return Boolean(test.resultId) && (result ? !isWithdrawn(result) : test.giveOut?.paper !== 'RESULT_WITHDRAWN')
}
/** Nobody had checked these, or the laboratory's server asks about them too (`also`). Of one that can't be read the request says at least that it, or its correction, wasn't released. */
const askedOf = (opened: Opened, also: readonly string[]) => open(opened.request).filter(test => also.includes(test.workItemId) || (hasResult(opened, test)
  && (opened.results.has(test.workItemId) ? opened.results.get(test.workItemId)!.status === 'entered_unverified' : test.giveOut?.paper === 'RESULT_NOT_RELEASED' || test.giveOut?.paper === 'CORRECTION_WAITING')))
/** What of a result says what to do about it, for one that couldn't be read: nothing but what was answered, or flagged elsewhere. */
const NOT_READ = { currentVersion: 0, revisions: [] as LabResult['revisions'] } as Pick<LabResult, 'currentVersion' | 'revisions'> as LabResult

/**
 * Wrong person (laboratory/requests/:id/wrong-person): the whole request was made for somebody else than the person who was here. All of
 * its tests are ended in one press, and the results that are there are taken back. A mistake about the same person is corrected instead.
 */
export function WrongPerson({ facilityId, requestId }: { readonly facilityId: string; readonly requestId: string }) {
  const may = useEndsForWrongPerson()
  const read = useCommerceRead<Opened>(may ? `walk-in-wrong-person:${facilityId}:${requestId}` : null, signal => readOpened(facilityId, requestId, signal))
  const back = { to: requestHref(requestId), label: 'Back to the request' }
  const title = <span id="lab-wrong-title" tabIndex={-1} className="outline-none">{WRONG_PERSON}</span>
  if (!may) return <FormPage title={title} back={back}>
    <EmptyState icon={FlaskConical} title="Your role can’t end this request" description={ASK_WHO_ENDS} />
  </FormPage>
  if (!read.data) return <FormPage wide title={title} back={back}>
    <PageState loading={read.status === 'loading'} error={read.status === 'off' ? 'This request can’t be read here.' : read.error} hasData={false} onRetry={read.reload} what="the request">{null}</PageState>
  </FormPage>
  return <End facilityId={facilityId} opened={read.data} page={children => <FormPage wide title={title} back={back} description={`Request ${read.data!.request.request.number}`}>{children}</FormPage>} />
}

function End({ facilityId, opened, page }: { readonly facilityId: string; readonly opened: Opened; readonly page: (children: ReactNode) => ReactNode }) {
  const focus = useFocusById()
  const [now, setNow] = useState(opened)
  /** Whether each needs a doctor now, by the version of the result that was looked at. */
  const [answers, setAnswers] = useState<ReadonlyMap<string, boolean>>(new Map())
  /** Those the laboratory's server asks about too. */
  const [also, setAlso] = useState<readonly string[]>([])
  const [reason, setReason] = useState('')
  const [lacks, setLacks] = useState('')
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState('')
  /** The tests whose result a colleague took back first, after a "Yes" here: nobody else may know that it can't wait. */
  const [unsaid, setUnsaid] = useState<readonly string[]>([])
  /** The answer to the last press never came: it may have been saved. Until that is known, only the same press can be sent. */
  const [unsure, setUnsure] = useState(false)
  const [ended, setEnded] = useState<WrongPersonEnded | null>(null)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  const keyFor = useAttemptKey()
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  // This page stands in another place than the one that said it was loading, and the focus went with that one.
  useLayoutEffect(() => focus('lab-wrong-title', true), [focus])
  useStaysInView(unsure && !sending)
  useAskBeforeLeaving(sending || unsure, go => setLeaving(() => go))

  const { request, results } = now, { request: { id, number } } = request, tests = open(request)
  const keyOf = ({ workItemId }: WalkInRequestTest) => `${workItemId} ${results.get(workItemId)?.currentVersion ?? ''}`
  const asked = askedOf(now, also)
  const locked = sending || unsure
  const change = (apply: () => void) => { if (locked) return; apply(); setLacks(''); setRefused('') }
  /** It isn't as it was: what it is now is shown, with why nothing was saved. */
  function show(next: Opened, why: string) {
    const gone = asked.filter(test => answers.get(keyOf(test)) && !open(next.request).some(one => one.workItemId === test.workItemId && hasResult(next, one)))
    setUnsaid(before => [...new Set([...before, ...gone.map(({ testName }) => testName)])])
    setNow(next)
    setRefused(why)
    if (open(next.request).length === 0) focus('lab-wrong-over')
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (sending) return
    const typed = reason.trim().replace(/\s+/g, ' ')
    const unanswered = asked.find(test => !answers.has(keyOf(test)))
    if (unanswered) { setLacks(unanswered.workItemId); setRefused(''); focus(`lab-wrong-${unanswered.workItemId}`); return }
    if (typed.length < REASON_MIN) { setLacks('reason'); setRefused(''); focus('lab-wrong-reason'); return }
    const input: WrongPersonInput = { reason: typed, criticalAnswers: asked.map(test => ({ workItemId: test.workItemId, critical: answers.get(keyOf(test))! })) }
    // The boxes can't be used while it is saved: the focus would be lost with the one that was typed or answered in.
    focus('lab-wrong-save')
    setSending(true); setLacks(''); setRefused('')
    if (!unsure) {
      const next = await readOpened(facilityId, id)
      if (gone.current) return
      const again = next.ok ? next.data : null, all = again && [...asked, ...askedOf(again, also)].map(test => test.workItemId)
      const why = !again ? NOT_LOOKED_AT : moved(now, again) ? LOOK_AGAIN : all!.some(test => results.has(test) && !again.results.has(test)) ? NOT_LOOKED_AT
        : all!.some(test => !results.has(test) && again.results.has(test)) ? NOW_SHOWN : ''
      if (why) {
        setSending(false); setLeaving(null)
        if (why === NOT_LOOKED_AT) setRefused(why); else show(again!, why)
        return
      }
      // What was read at either look says what to do afterwards.
      setNow({ request: again!.request, results: new Map([...results, ...again!.results]), urgent: new Set([...now.urgent, ...again!.urgent]) })
    }
    const came = await walkInAnswer(staffApi.endLabWalkInForWrongPerson(facilityId, id, input, keyFor(JSON.stringify(input))), WORDS)
    if (gone.current) return
    const doubt = isLostAnswer(came) || (unsure && !settles(came, WORDS, WALK_IN_BEFORE_THE_KEY))
    setUnsure(doubt)
    if (!doubt) setLeaving(null)
    if (came.ok) { setSending(false); setEnded(came.data); focus('lab-wrong-done'); return }
    // Refused, so nothing is kept under its key: the next press is a new one.
    if (!doubt) keyFor.next()
    const code = came.notAvailable ? undefined : came.code
    if (!came.notAvailable && code === 'CRITICAL_ANSWER_NEEDED') setAlso(before => [...new Set([...before, ...came.named ?? []])])
    if (code === 'WORK_ENDED' || code === 'CRITICAL_ANSWER_NEEDED') {
      const next = await readOpened(facilityId, id)
      if (gone.current) return
      show(next.ok ? next.data : now, reasonOf(came))
    } else if (!isLostAnswer(came)) setRefused(reasonOf(came))
    setSending(false)
  }

  if (ended) return page(<Ended answer={ended} now={now} unsaid={unsaid} urgent={test => answers.get(keyOf(test)) === true || now.urgent.has(test.workItemId)} />)
  const toRequest = <Button variant="primary" className="self-start" to={requestHref(id)}>Back to the request</Button>
  if (tests.length === 0) return page(<>
    {requestBanner(request.details)}
    <Card><div className="flex flex-col gap-4 p-5">
      <div id="lab-wrong-over" tabIndex={-1} className="flex flex-col gap-2 text-[15px] text-ink outline-none">
        <p className="m-0">{now === opened ? 'Every test of this request is cancelled or ended already.' : 'This request was ended already, by a colleague or in an earlier try. What you wrote was not saved.'}</p>
        {unsaid.map(name => <p key={name} className="m-0 font-medium [overflow-wrap:anywhere]">{mayNotBeSaved(name)}</p>)}
      </div>
      {toRequest}
    </div></Card>
  </>)
  const why = sending ? null : unsure ? <NotSaved lost unknown="We don’t know yet if this was saved">{refused} Press the same button again: it can’t be saved twice. Your answers stay as they are until we know.</NotSaved>
    : refused ? <Refused focused text={refused} /> : null
  return page(<>
    {requestBanner(request.details)}
    <Alert intent="warning" live={false} title="This ends the whole request" action={<Button size="sm" to={detailsHref(id)}>Correct the details</Button>}>
      Use it only if it was made for somebody else than the person who was here. Is it the same person, with a mistake in the name or the age? Then correct the details.</Alert>
    <Card aria-labelledby="lab-wrong-tests">
      <CardHeader as="h2" titleId="lab-wrong-tests" title={tests.length === 1 ? 'What happens to its test' : 'What happens to its tests'} />
      <ul aria-labelledby="lab-wrong-tests" className="m-0 list-none divide-y divide-line p-0">
        {tests.map(test => <li key={test.workItemId} className="px-5 py-3">
          <p className="m-0 text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{test.testName}</p>
          <p className="m-0 text-[14px] text-ink-2">{hasResult(now, test) ? 'It has a result: that is taken back, and the test ends.' : test.resultId ? 'Its result was taken back before: the test ends.' : test.sample ? 'The sample was taken: the test ends, and stays on the bill.' : 'No sample yet: the test ends, and comes off the bill.'}</p>
        </li>)}
      </ul>
    </Card>
    <Card>
      <form className="flex flex-col gap-5 p-5" noValidate onSubmit={event => void save(event)}>
        <fieldset disabled={locked} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
          {asked.map(test => { const result = results.get(test.workItemId); return <section key={test.workItemId} aria-labelledby={`lab-wrong-${test.workItemId}-test`} className="flex flex-col gap-3">
            <div id={`lab-wrong-${test.workItemId}-about`}>
              <h2 id={`lab-wrong-${test.workItemId}-test`} className="m-0 text-title-3 text-ink [overflow-wrap:anywhere]">{test.testName}</h2>
              {result ? <ResultValue result={result} /> : <p className="m-0 text-[14px] text-ink-2">The result can’t be shown just now. Open the test to see it.</p>}
            </div>
            <NeedsDoctor id={`lab-wrong-${test.workItemId}`} about={`lab-wrong-${test.workItemId}-about`} busy={locked} result={null} answer={answers.get(keyOf(test)) ?? null} wrong={lacks === test.workItemId}
              onAnswer={critical => change(() => setAnswers(before => new Map(before).set(keyOf(test), critical)))} />
          </section> })}
          <Field label="What happened?" htmlFor="lab-wrong-reason" error={lacks === 'reason' ? `Write at least ${REASON_MIN} characters.` : undefined} errorId="lab-wrong-reason-wrong">
            <Textarea id="lab-wrong-reason" rows={3} value={reason} maxLength={REASON_MAX} aria-invalid={lacks === 'reason' || undefined} aria-describedby={lacks === 'reason' ? 'lab-wrong-reason-wrong' : undefined}
              onChange={event => { const { value } = event.target; change(() => setReason(value)) }} />
          </Field>
        </fieldset>
        <p className="m-0 text-[15px] text-ink"><strong className="font-medium">This can’t be undone.</strong> The right person needs a new request and a new sample.</p>
        {unsaid.length > 0 ? <Alert intent="warning">{unsaid.map(mayNotBeSaved).join(' ')}</Alert> : null}
        {why}
        <FormActions sticky={false}><Button id="lab-wrong-save" type="submit" variant="destructive" size="lg" aria-busy={sending || undefined} aria-disabled={sending || undefined}>{sending ? 'Saving…' : 'End the whole request'}</Button></FormActions>
      </form>
    </Card>
    <ConfirmSheet open={leaving !== null} onClose={() => setLeaving(null)} title="Leave this page?" confirmLabel="Leave this page" onConfirm={() => { setLeaving(null); leaving?.() }}
      effect={`We don’t know yet if this was saved. Request ${number} shows if its tests are ended.`} />
  </>)
}

const mayNotBeSaved = (name: string) => `${name}: your “Yes” may not be saved, because the result was already taken back. ${FIND_WHOSE_NOW}`

/** It is written down: what was ended and taken back, what it leaves on the bill, and what is to be done now. */
function Ended({ answer, now: { request, results }, unsaid, urgent }: {
  readonly answer: WrongPersonEnded; readonly now: Opened; readonly unsaid: readonly string[]; /** Somebody said that its result needs a doctor now. */ readonly urgent: (test: WalkInRequestTest) => boolean
}) {
  const id = useId()
  const calls = useDeptAccess().permissions.includes(CALLS_PERMISSION)
  const { request: { id: requestId, outside }, details } = request
  const of = (ids: readonly string[]) => namesOf(request.tests.filter(test => ids.includes(test.workItemId)))
  const asked = { walkIn: true, doctor: outside !== null, adult: (wholeYears(ageOf(details), details.dateOfBirth) ?? 0) >= 18 }
  const back = request.tests.filter(test => answer.withdrawn.includes(test.workItemId))
  // As after any result that was another person's. What can't wait comes before all else, with its test; the rest once, and the new request is one for all.
  const first = unsaid.map(mayNotBeSaved), rest = new Set<string>()
  for (const test of back) {
    const result = results.get(test.workItemId)
    // Where nothing says whether it was released, it may have been: more people are to be told then.
    const released = result ? result.currentReleasedVersion != null : test.giveOut?.paper !== 'RESULT_NOT_RELEASED'
    const now = criticalSteps(result ?? NOT_READ, ['other_person'], asked, urgent(test)).steps
    first.push(...now.map(step => back.length > 1 ? `${test.testName}: ${step}` : step))
    for (const step of stepsFor(result ?? NOT_READ, new Set(['other_person']), released, asked, urgent(test), false).slice(now.length)) rest.add(step)
  }
  const withButton = (words: string, button: ReactNode) => <li><div className="flex flex-wrap items-center gap-x-3 gap-y-2"><span className="min-w-0 flex-[1_1_14rem]">{words}</span>{button}</div></li>
  const said: readonly (readonly [string, string])[] = [['Ended', of(answer.ended)], ['Taken back', namesOf(back)], ['Still on the bill', of(answer.linesStay)],
    ['Money to give back', answer.refundDueKobo > 0 ? naira(answer.refundDueKobo) : '']]
  return <Card aria-labelledby="lab-wrong-done">
    <CardHeader as="h2" title={<span id="lab-wrong-done" tabIndex={-1} className="outline-none">The request is ended</span>} />
    <div className="flex flex-col gap-4 p-5 text-[15px] text-ink">
      <div className="flex flex-col gap-1">{said.filter(([, what]) => what).map(([what, which]) => <p key={what} className="m-0 [overflow-wrap:anywhere]">{what}: {which}.</p>)}</div>
      <section aria-labelledby={`${id}-steps`} className="flex flex-col gap-3">
        <h3 id={`${id}-steps`} className="m-0 text-[15px] font-semibold text-ink">What to do now</h3>
        <ol aria-labelledby={`${id}-steps`} className="m-0 flex list-decimal flex-col gap-3 pl-5">
          {first.map((step, at) => <li key={at} className="font-medium">{step}</li>)}
          {answer.swapQuestion ? withButton('Its sample may be someone else’s, and another request may have the wrong one too.', <WhoseSampleLink requestId={requestId} variant="primary" />) : null}
          {[...rest].map(step => <li key={step}>{step}</li>)}
          {back.length > 0 && calls ? withButton('Who is still to be called about it stands on the list of calls.', <Button size="sm" to="/provider/laboratory" iconRight={ArrowRight}>Open the calls</Button>) : null}
          {withButton('The right person needs a new request and a new sample.', <Button size="sm" variant={answer.swapQuestion ? undefined : 'primary'} icon={Plus} to="/provider/laboratory/new">New request</Button>)}
        </ol>
      </section>
      <Button className="self-start" to={requestHref(requestId)}>Back to the request</Button>
    </div>
  </Card>
}

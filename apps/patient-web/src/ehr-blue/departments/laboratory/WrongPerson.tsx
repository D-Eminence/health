import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, FlaskConical, Plus } from 'lucide-react'
import { ConfirmSheet, FormActions, FormPage, PageState } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, EmptyState, Field, Textarea } from '../../../kasuwa/ui'
import { staffApi, type LabResult } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { criticalSteps, FIND_WHOSE_NOW, isCritical, isWithdrawn } from '../../../staff/labWithdrawal'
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
import { CANT_SEE_IT, NeedsDoctor } from './NeedsDoctor'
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
const NOT_SHOWN_NOW = 'Nothing was saved: a result can’t be shown any more. Look at the page again before you press.'
const CANT_BE_SHOWN = 'The result can’t be shown just now. Open the test to see it.'
/** After the first steps about one that needs a doctor now: somebody has that blood, and the person named here is the only one known. */
const IF_NOT_FOUND = (adult: boolean) => `If you can’t find out, phone the person named on this request now${adult ? '' : ', or the adult named for a child'}, without giving the result: they should go to a hospital now.`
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
/** What the page shows of a test's result: '' where it can't be shown. */
const shownOf = (opened: Opened, test: WalkInRequestTest) => { const result = opened.results.get(test.workItemId); return !hasResult(opened, test) ? 'none' : result ? `${result.currentVersion} ${result.status}` : '' }
/** Why it isn't as it stands on the page, or '': nothing is sent about what nobody looked at. */
function changeIn(was: Opened, now: Opened): string {
  if (standing(was.request) !== standing(now.request)) return LOOK_AGAIN
  const before = (id: string) => was.request.tests.find(test => test.workItemId === id)!
  const changes = open(now.request).map(test => [shownOf(was, before(test.workItemId)), shownOf(now, test)] as const).filter(([before, after]) => before !== after)
  return changes.length === 0 ? '' : changes.some(([before, after]) => (before && after) || after === 'none') ? LOOK_AGAIN : changes.some(([, after]) => !after) ? NOT_SHOWN_NOW : NOW_SHOWN
}

/** Whether the test has a result that is taken back here: not one that was before. */
const hasResult = ({ results }: Opened, test: WalkInRequestTest) => {
  const result = results.get(test.workItemId)
  return Boolean(test.resultId) && (result ? !isWithdrawn(result) : test.giveOut?.paper !== 'RESULT_WITHDRAWN')
}
/** Nobody had checked these, or the laboratory's server asks about them too (`also`). Of one that can't be read the request says at least that it, or its correction, wasn't released. */
const askedOf = (opened: Opened, also: readonly string[]) => open(opened.request).filter(test => also.includes(test.workItemId) || (test.resultId
  && (opened.results.has(test.workItemId) ? opened.results.get(test.workItemId)!.status === 'entered_unverified' : test.giveOut?.paper === 'RESULT_NOT_RELEASED' || test.giveOut?.paper === 'CORRECTION_WAITING')))
/** A result that was given out and stands on the page stays there where it can't be read again just now: nobody is asked about it. */
function withShown(next: Opened, was: Opened, also: readonly string[]): Opened {
  const asked = askedOf(next, also)
  const kept = open(next.request).flatMap(test => {
    const result = was.results.get(test.workItemId)
    return result && result.currentReleasedVersion != null && hasResult(next, test) && !asked.includes(test)
      && was.request.tests.some(one => one.resultId === test.resultId && one.resultVersion === test.resultVersion) ? [[test.workItemId, result] as const] : []
  })
  return { ...next, results: new Map([...kept, ...next.results]) }
}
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
  /** As it stands on the page. */
  const [now, setNow] = useState(opened)
  /** All that was read since the page opened: what can't be shown any more still says what to do about it. */
  const [known, setKnown] = useState<Pick<Opened, 'results' | 'urgent'>>(opened)
  /** What was said last of each, and of which version of its result: of another one it is asked again. */
  const [answers, setAnswers] = useState<ReadonlyMap<string, { readonly version: string; readonly critical: boolean }>>(new Map())
  /** Those the laboratory's server asks about too. */
  const [also, setAlso] = useState<readonly string[]>([])
  const [reason, setReason] = useState('')
  const [lacks, setLacks] = useState('')
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState('')
  /** The tests (by id) whose result a colleague took back first, after a "Yes" here: nobody else may know that it can't wait. */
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
  const versionOf = ({ workItemId, resultId, resultVersion }: WalkInRequestTest) => JSON.stringify([resultId, resultVersion, results.get(workItemId)?.currentVersion])
  const answerTo = (test: WalkInRequestTest) => { const said = answers.get(test.workItemId); return said && said.version === versionOf(test) ? said.critical : null }
  const asked = askedOf(now, also)
  const locked = sending || unsure
  const change = (apply: () => void) => { if (locked) return; apply(); setLacks(''); setRefused('') }
  function take(next: Opened) {
    setNow(next)
    setKnown(before => ({ results: new Map([...before.results, ...next.results]), urgent: new Set([...before.urgent, ...next.urgent]) }))
  }
  /** It isn't as it was: what it is now is shown, with why nothing was saved. */
  function show(next: Opened, why: string) {
    const gone = tests.filter(({ workItemId }) => answers.get(workItemId)?.critical && !open(next.request).some(test => test.workItemId === workItemId && hasResult(next, test)))
    setUnsaid(before => [...new Set([...before, ...gone.map(({ workItemId }) => workItemId)])])
    take(next)
    setRefused(why)
    if (open(next.request).length === 0) focus('lab-wrong-over')
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (sending) return
    const typed = reason.trim().replace(/\s+/g, ' ')
    const unanswered = asked.find(test => answerTo(test) === null)
    if (unanswered) { setLacks(unanswered.workItemId); setRefused(''); focus(`lab-wrong-${unanswered.workItemId}`); return }
    if (typed.length < REASON_MIN) { setLacks('reason'); setRefused(''); focus('lab-wrong-reason'); return }
    const input: WrongPersonInput = { reason: typed, criticalAnswers: asked.map(test => ({ workItemId: test.workItemId, critical: answerTo(test)! })) }
    // The boxes can't be used while it is saved: the focus would be lost with the one that was typed or answered in.
    focus('lab-wrong-save')
    setSending(true); setLacks(''); setRefused('')
    if (!unsure) {
      const read = await readOpened(facilityId, id)
      if (gone.current) return
      const next = read.ok ? withShown(read.data, now, also) : null, why = next ? changeIn(now, next) : NOT_LOOKED_AT
      if (next && !why) take(next)
      else {
        setSending(false); setLeaving(null)
        // What the laboratory's server asked about was of the request as it was.
        if (next) { setAlso([]); show(next, why) } else setRefused(why)
        return
      }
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

  if (ended) return page(<Ended answer={ended} now={now} known={known.results} unsaid={unsaid} urgent={({ workItemId }) => answers.get(workItemId)?.critical === true || known.urgent.has(workItemId)} />)
  const unsaved = mayNotBeSaved(request.tests, unsaid), notSaved = unsaved.length > 0 ? [...unsaved, IF_NOT_FOUND(isAdult(request.details))] : []
  const toRequest = <Button variant="primary" className="self-start" to={requestHref(id)}>Back to the request</Button>
  if (tests.length === 0) return page(<>
    {requestBanner(request.details)}
    <Card><div className="flex flex-col gap-4 p-5">
      <div id="lab-wrong-over" tabIndex={-1} className="flex flex-col gap-2 text-[0.9375rem] text-ink outline-none">
        <p className="m-0">{now === opened ? 'Every test of this request is cancelled or ended already.' : 'This request was ended already, by a colleague or in an earlier try. What you wrote was not saved.'}</p>
        {notSaved.map((words, at) => <p key={at} className="m-0 font-medium [overflow-wrap:anywhere]">{words}</p>)}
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
          <p className="m-0 text-[0.9375rem] font-medium text-ink [overflow-wrap:anywhere]">{test.testName}</p>
          <p className="m-0 text-[0.875rem] text-ink-2">{hasResult(now, test) ? 'It has a result: that is taken back, and the test ends.' : test.resultId ? 'Its result was taken back before: the test ends.' : test.sample ? 'The sample was taken: the test ends, and stays on the bill.' : 'No sample yet: the test ends, and comes off the bill.'}</p>
          {!hasResult(now, test) || asked.includes(test) ? null : results.has(test.workItemId) ? <ResultValue result={results.get(test.workItemId)!} /> : <p className="m-0 text-[0.875rem] text-ink-2">{CANT_BE_SHOWN}</p>}
        </li>)}
      </ul>
    </Card>
    <Card>
      <form className="flex flex-col gap-5 p-5" noValidate onSubmit={event => void save(event)}>
        <fieldset disabled={locked} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
          {asked.map(test => { const result = results.get(test.workItemId); return <section key={test.workItemId} aria-labelledby={`lab-wrong-${test.workItemId}-test`} className="flex flex-col gap-3">
            <div id={`lab-wrong-${test.workItemId}-about`}>
              <h2 id={`lab-wrong-${test.workItemId}-test`} className="m-0 text-title-3 text-ink [overflow-wrap:anywhere]">{test.testName}</h2>
              {result ? <ResultValue result={result} /> : <><p className="m-0 text-[0.875rem] text-ink-2">{CANT_BE_SHOWN}</p><p className="m-0 text-[0.875rem] font-medium text-ink">{CANT_SEE_IT}</p></>}
            </div>
            <NeedsDoctor id={`lab-wrong-${test.workItemId}`} about={`lab-wrong-${test.workItemId}-about`} busy={locked} result={null} answer={answerTo(test)} wrong={lacks === test.workItemId}
              onAnswer={critical => change(() => setAnswers(before => new Map(before).set(test.workItemId, { version: versionOf(test), critical })))} />
          </section> })}
          <Field label="What happened?" htmlFor="lab-wrong-reason" error={lacks === 'reason' ? `Write at least ${REASON_MIN} characters.` : undefined} errorId="lab-wrong-reason-wrong">
            <Textarea id="lab-wrong-reason" rows={3} value={reason} maxLength={REASON_MAX} aria-invalid={lacks === 'reason' || undefined} aria-describedby={lacks === 'reason' ? 'lab-wrong-reason-wrong' : undefined}
              onChange={event => { const { value } = event.target; change(() => setReason(value)) }} />
          </Field>
        </fieldset>
        <p className="m-0 text-[0.9375rem] text-ink"><strong className="font-medium">This can’t be undone.</strong> The right person needs a new request and a new sample.</p>
        {notSaved.length > 0 ? <Alert intent="warning">{notSaved.join(' ')}</Alert> : null}
        {why}
        <FormActions sticky={false}><Button id="lab-wrong-save" type="submit" variant="destructive" size="lg" aria-busy={sending || undefined} aria-disabled={sending || undefined}>{sending ? 'Saving…' : 'End the whole request'}</Button></FormActions>
      </form>
    </Card>
    <ConfirmSheet open={leaving !== null} onClose={() => setLeaving(null)} title="Leave this page?" confirmLabel="Leave this page" onConfirm={() => { setLeaving(null); leaving?.() }}
      effect={`We don’t know yet if this was saved. Request ${number} shows if its tests are ended.`} />
  </>)
}

/** Known to be 18 or older: else an adult may be named, who is phoned for the child. */
const isAdult = (details: WalkInRequest['details']) => (wholeYears(ageOf(details), details.dateOfBirth) ?? 0) >= 18

const mayNotBeSaved = (tests: readonly WalkInRequestTest[], unsaid: readonly string[]) => tests.filter(test => unsaid.includes(test.workItemId))
  .map(({ testName }) => `${testName}: your “Yes” may not be saved, because the result was already taken back. ${FIND_WHOSE_NOW}`)

/** It is written down: what was ended and taken back, what it leaves on the bill, and what is to be done now. */
function Ended({ answer, now: { request, results }, known, unsaid, urgent }: {
  readonly answer: WrongPersonEnded; readonly now: Opened; readonly known: Opened['results']; readonly unsaid: readonly string[]; /** Somebody said that its result needs a doctor now. */ readonly urgent: (test: WalkInRequestTest) => boolean
}) {
  const id = useId()
  const calls = useDeptAccess().permissions.includes(CALLS_PERMISSION)
  const { request: { id: requestId, outside }, details } = request
  const of = (ids: readonly string[]) => namesOf(request.tests.filter(test => ids.includes(test.workItemId)))
  const asked = { walkIn: true, doctor: outside !== null, adult: isAdult(details) }
  const back = request.tests.filter(test => answer.withdrawn.includes(test.workItemId))
  // Somebody else may have marked it, or phoned about it.
  const markedAs = (test: WalkInRequestTest) => urgent(test) || (answer.critical?.includes(test.workItemId) ? (test.resultVersion ?? 1) > 1 ? 'once' as const : true : false)
  // As after any result that was another person's. What can't wait comes before all else, with its test; the rest once, and the new request is one for all.
  const first = mayNotBeSaved(request.tests, unsaid), rest = new Set<string>()
  // Not where only an earlier version was critical, and what was corrected since is not: nobody is sent to a hospital for that.
  let toHospital = first.length > 0
  for (const test of back) {
    const result = results.get(test.workItemId), read = result ?? known.get(test.workItemId) ?? NOT_READ
    // Where nothing says whether it was released, it may have been: more people are to be told then.
    const released = result ? result.currentReleasedVersion != null : test.giveOut?.paper !== 'RESULT_NOT_RELEASED'
    const said = markedAs(test), now = criticalSteps(read, ['other_person'], asked, said).steps
    toHospital ||= said !== false || isCritical(read.revisions.find(revision => revision.version === read.currentVersion)) || isCritical(read.revisions.filter(revision => revision.releaseStatus === 'released').at(-1))
    if (!unsaid.includes(test.workItemId)) first.push(...now.map(step => back.length > 1 ? `${test.testName}: ${step}` : step))
    for (const step of stepsFor(read, new Set(['other_person']), released, asked, said !== false, false).slice(now.length)) rest.add(step)
  }
  if (toHospital) first.push(IF_NOT_FOUND(asked.adult))
  const withButton = (words: string, button: ReactNode) => <li><div className="flex flex-wrap items-center gap-x-3 gap-y-2"><span className="min-w-0 flex-[1_1_14rem]">{words}</span>{button}</div></li>
  const said: readonly (readonly [string, string])[] = [['Ended', of(answer.ended)], ['Taken back', namesOf(back)], ['Still on the bill', of(answer.linesStay)],
    ['Money to give back', answer.refundDueKobo > 0 ? naira(answer.refundDueKobo) : '']]
  return <Card aria-labelledby="lab-wrong-done">
    <CardHeader as="h2" title={<span id="lab-wrong-done" tabIndex={-1} className="outline-none">The request is ended</span>} />
    <div className="flex flex-col gap-4 p-5 text-[0.9375rem] text-ink">
      <div className="flex flex-col gap-1">{said.filter(([, what]) => what).map(([what, which]) => <p key={what} className="m-0 [overflow-wrap:anywhere]">{what}: {which}.</p>)}</div>
      <section aria-labelledby={`${id}-steps`} className="flex flex-col gap-3">
        <h3 id={`${id}-steps`} className="m-0 text-[0.9375rem] font-semibold text-ink">What to do now</h3>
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

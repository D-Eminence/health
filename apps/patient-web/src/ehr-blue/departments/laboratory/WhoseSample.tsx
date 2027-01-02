import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, FlaskConical, Search } from 'lucide-react'
import { formatDateTime } from '@hid/ui/display'
import { ConfirmSheet, FormActions, FormPage, PageState } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, EmptyState, Field, Textarea } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { WITHDRAW_PERMISSION } from '../../../staff/labWithdrawal'
import { useFocusById } from '../../../staff/focus'
import type { FoundRequest, SwapAnswerInput, WalkInRequest, WalkInRequestTest } from '../../../staff/labWalkIns'
import { isLostAnswer } from '../commerce/api'
import { useAttemptKey } from '../commerce/attemptKey'
import { NotSaved } from '../commerce/NotSaved'
import { reasonOf, settles } from '../commerce/stillUnsure'
import { useDeptAccess } from '../parts/access'
import { useAskBeforeLeaving } from '../parts/askBeforeLeaving'
import { requestBanner } from './LabRequest'
import { useStaysInView } from './listFocus'
import { ASK_WHO_SETTLES, SWAP_PERMISSION, WHOSE_SAMPLE } from './MaySwapped'
import { PickRequests } from './PickRequests'
import { Refused } from './Refused'
import { REQUESTS_HREF, requestHref, whoseSampleHref, workHref } from './requestSearch'
import { Choose } from './Tick'
import { walkInAnswer, WALK_IN_BEFORE_THE_KEY, WALK_IN_WORDS } from './walkInAnswer'
import { byTube, readWalkInRequest, useWalkInRequest } from './walkInRequest'
import { WrongPersonLink } from './WrongPersonLink'

const NOT_NOW = 'What you chose was not saved.'
const SWAP_WORDS: Readonly<Record<string, string>> = {
  ...WALK_IN_WORDS,
  IDEMPOTENCY_CONFLICT: 'An earlier try was already saved with another answer. Look at the request before you save it again.',
  NOT_ASKED: `This was answered already. ${NOT_NOW}`,
  USE_WRONG_PERSON: `${NOT_NOW} At another request somebody said that its sample may have been mixed up with this one.`,
}
/** Another sample was marked, or taken, since this page was opened: an answer is never saved for one that wasn't looked at. */
const LOOK_AGAIN = 'The samples changed while this page was open, so nothing was saved. Look at them again before you answer.'
const NOT_LOOKED_AT = 'Nothing was saved: the samples couldn’t be looked at again first. Press Save again.'
const REASON_MIN = 8
const REASON_MAX = 500
/** What marks a sample as no good, and what withdraws a result. */
const MARKS_AND_WITHDRAWS = ['lab.specimen.reject', WITHDRAW_PERMISSION]

/**
 * Whose sample is it? (laboratory/requests/:id/whose-sample): asked where a sample of a request may be someone else's. Until it is
 * answered nothing of the request is given out. With "yes" the other requests it could belong to are named, and wait too.
 */
export function WhoseSample({ facilityId, requestId }: { readonly facilityId: string; readonly requestId: string }) {
  const may = useDeptAccess().permissions.includes(SWAP_PERMISSION)
  const read = useWalkInRequest(facilityId, may ? requestId : null)
  const back = { to: requestHref(requestId), label: 'Back to the request' }
  const title = <span id="lab-whose-title" tabIndex={-1} className="outline-none">{WHOSE_SAMPLE}</span>
  if (!may) return <FormPage title={title} back={back}>
    <EmptyState icon={FlaskConical} title="Your role can’t settle this" description={ASK_WHO_SETTLES} />
  </FormPage>
  if (!read.data) return <FormPage wide title={title} back={back}>
    <PageState loading={read.status === 'loading'} error={read.status === 'off' ? 'This request can’t be read here.' : read.error} hasData={false} onRetry={read.reload} what="the request">{null}</PageState>
  </FormPage>
  return <Question facilityId={facilityId} opened={read.data} page={children => <FormPage wide title={title} back={back} description={`Request ${read.data!.request.number}`}>{children}</FormPage>} />
}

type Answer = SwapAnswerInput['answer']
type Lacks = 'answer' | 'others' | 'reason'

/** What an answer is about: whether it is asked here or came from another request, and which samples there are. */
const standing = ({ swap, tests }: WalkInRequest) => JSON.stringify([swap, tests.map(({ workItemId, takeAgain, ended, sample }) => [workItemId, takeAgain, Boolean(ended), sample?.collectedAt ?? null])])
/** Those whose sample is still in use. */
const inUse = ({ tests }: WalkInRequest) => tests.filter(test => test.sample && !test.takeAgain && !test.ended)
const namesOf = (tests: readonly WalkInRequestTest[]) => tests.map(({ testName }) => testName).join(', ')

/** The samples of a request, one for each tube that was drawn: a tube stays one tube where it is no good for only one of its tests. */
const drawnTubes = ({ tests }: WalkInRequest) => {
  const noGood = new Set(tests.filter(test => test.takeAgain).map(test => test.workItemId))
  return byTube(tests.filter(test => test.sample).map(test => ({ ...test, takeAgain: false })))
    .map(({ key, tube, tests: these }) => ({ key, tube, tests: these, bad: these.filter(test => noGood.has(test.workItemId)) }))
}

function Question({ facilityId, opened, page }: { readonly facilityId: string; readonly opened: WalkInRequest; readonly page: (children: ReactNode) => ReactNode }) {
  const focus = useFocusById()
  const { permissions } = useDeptAccess()
  const [request, setRequest] = useState(opened)
  const [answer, setAnswer] = useState<Answer | ''>('')
  const [others, setOthers] = useState<readonly FoundRequest[]>([])
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState<{ readonly at: Lacks; readonly text: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState('')
  /** The answer to the last press never came: it may have been saved. Until that is known, only the same press can be sent. */
  const [unsure, setUnsure] = useState(false)
  const [saved, setSaved] = useState<{ readonly answer: Answer; readonly others: readonly FoundRequest[]; readonly askedAgain: NonNullable<WalkInRequest['swap']> | null } | null>(null)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  const keyFor = useAttemptKey()
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  // This page stands in another place than the one that said it was loading, and the focus went with that one.
  useLayoutEffect(() => focus('lab-whose-title', true), [focus])
  useStaysInView(unsure && !sending)
  useAskBeforeLeaving(sending || unsure, go => setLeaving(() => go))

  const { request: { id, number }, details, tests } = request
  /** Another request named this one: whose sample it is was asked there, and can't be handed back. */
  const named = request.swap === 'named'
  const locked = sending || unsure
  const change = (apply: () => void) => { if (locked) return; apply(); setProblem(null); setRefused('') }
  function lacks(at: Lacks, text: string, box: string) { setProblem({ at, text }); setRefused(''); focus(box) }
  /** It isn't asked as it was: what the request says now is shown, with why nothing was saved. */
  function showNow(now: WalkInRequest) {
    setRequest(now)
    // That the sample in doubt is theirs says nothing of the samples another request asks about.
    if (now.swap !== request.swap && answer === 'no') { setAnswer(''); setReason('') }
    setRefused(now.swap === 'named' && !named ? SWAP_WORDS.USE_WRONG_PERSON! : LOOK_AGAIN)
    if (!now.swap) focus('lab-whose-settled')
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (sending) return
    const typed = reason.trim().replace(/\s+/g, ' ')
    if (!answer) return lacks('answer', 'Choose one.', 'lab-whose-no')
    if (answer === 'yes' && others.length === 0) return lacks('others', 'Find the other request, then tick it.', 'lab-pick')
    if (typed.length < REASON_MIN) return lacks('reason', `Write at least ${REASON_MIN} characters.`, 'lab-whose-reason')
    const ticked = answer === 'yes' ? others : []
    const input: SwapAnswerInput = { answer, otherRequestIds: ticked.map(other => other.id), reason: typed }
    setSending(true); setProblem(null); setRefused('')
    if (!unsure) {
      const now = await readWalkInRequest(facilityId, id)
      if (gone.current) return
      if (!now.ok || standing(now.data) !== standing(request)) {
        setSending(false); setLeaving(null)
        if (now.ok) showNow(now.data); else setRefused(NOT_LOOKED_AT)
        return
      }
    }
    const came = await walkInAnswer(staffApi.answerLabSwap(facilityId, id, input, keyFor(JSON.stringify(input))), SWAP_WORDS)
    if (gone.current) return
    const doubt = isLostAnswer(came) || (unsure && !settles(came, SWAP_WORDS, WALK_IN_BEFORE_THE_KEY))
    setUnsure(doubt)
    if (!doubt) setLeaving(null)
    if (came.ok) { setSending(false); setSaved({ answer, others: ticked, askedAgain: came.data?.swap ?? null }); focus('lab-whose-done'); return }
    const code = came.notAvailable ? undefined : came.code
    // Refused, so nothing is kept under its key: the next press is a new one.
    if (!doubt) keyFor.next()
    if (code === 'NOT_ASKED' || code === 'USE_WRONG_PERSON') {
      const now = await readWalkInRequest(facilityId, id)
      if (gone.current) return
      if (now.ok) showNow(now.data)
      else setRefused(reasonOf(came))
    } else if (!isLostAnswer(came)) setRefused(reasonOf(came))
    setSending(false)
  }

  if (saved) return page(<Settled {...saved} request={request} />)
  const toRequest = <Button variant="primary" className="self-start" to={requestHref(id)}>Back to the request</Button>
  if (!request.swap) return page(<>
    {requestBanner(details)}
    <Card><div className="flex flex-col gap-4 p-5">
      <p id="lab-whose-settled" tabIndex={-1} className="m-0 text-[15px] text-ink outline-none">{request === opened ? 'There is nothing to settle here.'
        : `This was answered already, by a colleague or in an earlier try. ${NOT_NOW} The request shows how its tests stand.`}</p>
      {request !== opened && answer === 'yes' && others.length > 0 ? <OtherRequests id="lab-whose-not-held" title="Not held by what you chose" others={others} href={requestHref} link="Open the request">
        If the sample of {others.length === 1 ? 'this one' : 'one of these'} could be someone else’s, open the request and mark the sample as no good there.</OtherRequests> : null}
      {toRequest}
    </div></Card>
  </>)
  const wrong = (at: Lacks) => problem?.at === at ? `lab-whose-${at}-wrong` : undefined
  const lacking = (at: Lacks) => problem?.at === at ? <p id={wrong(at)} className="m-0 text-[14px] font-medium text-danger-ink">{problem.text}</p> : null
  // How they know that it is theirs says nothing of what happened.
  const choose = (value: Answer, label: string) => <Choose id={`lab-whose-${value}`} name="lab-whose" on={answer === value} describedBy={wrong('answer')} onChoose={() => change(() => { setAnswer(value); setReason('') })}>{label}</Choose>
  const used = inUse(request), left = tests.filter(test => !test.ended)
  /** With "yes" the request is named as the wrong person and its samples stay held, so what is in the same tube as one that is no good is stopped first. */
  const sameTube = drawnTubes(request).filter(({ bad }) => bad.length > 0).flatMap(({ tests: these }) => these.filter(test => used.some(({ workItemId }) => workItemId === test.workItemId)))
  const todo = answer !== 'yes' ? null : named ? used.length > 0 ? used : left : sameTube.length > 0 ? sameTube : null
  const why = sending ? null : unsure ? <NotSaved lost unknown="We don’t know yet if this was saved">{refused} Press Save again: it can’t be saved twice. Your answer stays as it is until we know.</NotSaved>
    : refused ? <Refused focused text={refused} /> : null
  return page(<>
    {requestBanner(details)}
    <Alert intent="warning" live={false} title={named ? 'Another request may have been mixed up with this one' : 'The sample may be someone else’s'}>
      Nothing of this request is given out until this is settled. Not sure yet? Leave it open.</Alert>
    <Samples request={request} />
    <Card>
      <CardHeader as="h2" titleId="lab-whose-question" title={named ? 'Could a sample of this request be someone else’s?' : 'Could the sample in doubt be someone else’s?'} />
      <div className="flex flex-col gap-5 p-5">
        {named ? null : <p id="lab-whose-about" className="m-0 text-[15px] text-ink-2">The one that was marked as no good, or whose result was withdrawn. Not one that was taken since.</p>}
        <fieldset aria-labelledby="lab-whose-question" aria-describedby={named ? undefined : 'lab-whose-about'} disabled={locked} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          {lacking('answer')}
          {choose('no', 'No, it is theirs')}
          {choose('yes', 'Yes, it could be')}
        </fieldset>
        {todo ? <>
          {why}
          <section aria-label="What to do" className="flex flex-col gap-3">
            <p className="m-0 text-[15px] text-ink">{!named ? `${namesOf(sameTube)}: from the same tube. Mark that as no good first, or withdraw its result. Then answer here. The other request isn’t held until then: find it now, and mark its sample as no good too.`
              : left.length === 0 ? 'Every test of this request has ended, so there is no new sample to take.'
                : used.length === 0 ? 'Then a new sample is needed here. Take it, and nothing of the last one is used.'
                  : 'Then a new sample is needed here. Open each test, and mark its sample as no good: choose “Something else”, and write what happened. Where it has a result, withdraw that. A sample that was taken since can stay.'}</p>
            {used.length > 0 && !MARKS_AND_WITHDRAWS.every(permission => permissions.includes(permission)) ? <p className="m-0 text-[14px] text-ink-2">What you can’t do yourself, a colleague in the laboratory can.</p> : null}
            {named && left.length > 0 ? <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><p className="m-0 min-w-0 flex-[1_1_14rem] text-[15px] text-ink">Was the whole request made for somebody else? Then end it instead.</p><WrongPersonLink requestId={id} /></div> : null}
            {todo.length > 0 ? <div className="flex flex-wrap gap-2">{todo.map(test => <Button key={test.workItemId} iconRight={ArrowRight} to={workHref(test.workItemId)}>{test.testName}{named && test.sample && !test.takeAgain ? `, drawn ${formatDateTime(test.sample.collectedAt)}` : ''}</Button>)}
              {named ? null : <Button icon={Search} to={REQUESTS_HREF}>Find a request</Button>}</div> : null}
          </section>
        </> : <>
          {answer === 'yes' ? <fieldset disabled={locked} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
            {lacking('others')}
            <PickRequests facilityId={facilityId} own={id} picked={others} onPick={picked => change(() => setOthers(picked))} problem={problem?.at === 'others' ? { id: wrong('others')!, text: problem.text } : null} />
            <p className="m-0 text-[14px] text-ink-2">Nothing of a request you tick is given out either, until it is settled there too. Can’t find it? Leave this open.</p>
          </fieldset> : null}
          <form noValidate className="flex flex-col gap-5" onSubmit={event => void save(event)}>
            {answer ? <Field label={answer === 'no' ? 'How do you know?' : 'What happened?'} htmlFor="lab-whose-reason" error={problem?.at === 'reason' ? problem.text : undefined} errorId="lab-whose-reason-wrong">
              <Textarea id="lab-whose-reason" rows={3} value={reason} maxLength={REASON_MAX} readOnly={locked} aria-invalid={problem?.at === 'reason' || undefined} aria-describedby={wrong('reason')}
                onChange={event => change(() => setReason(event.target.value))} />
            </Field> : null}
            {answer === 'yes' && used.length > 0 ? <Alert intent="warning" live={false} title="These stay held">{namesOf(used)}: they stay held until each is answered. If one of them was in the same tube as the sample in doubt, or could be someone else’s too, mark it as no good first.</Alert> : null}
            {why}
            <FormActions sticky={false}>
              <Button type="submit" variant="primary" size="lg" aria-busy={sending || undefined} aria-disabled={sending || undefined}>{sending ? 'Saving…' : 'Save'}</Button>
            </FormActions>
          </form>
        </>}
      </div>
    </Card>
    <ConfirmSheet open={leaving !== null} onClose={() => setLeaving(null)} title="Leave this page?" confirmLabel="Leave this page" onConfirm={() => { setLeaving(null); leaving?.() }}
      effect={`We don’t know yet if this was saved. Request ${number} shows if it is settled.`} />
  </>)
}

/** The samples of the request: when each was drawn, by whom, and whether it is used. */
function Samples({ request }: { readonly request: WalkInRequest }) {
  const drawn = drawnTubes(request)
  return drawn.length === 0 ? null : <Card>
    <CardHeader as="h2" titleId="lab-whose-samples" title={drawn.length === 1 ? 'The sample' : 'The samples'}
      description={request.swap === 'asked' && drawn.every(({ bad }) => bad.length === 0) ? 'Where a new sample was taken since, only the new one is shown.' : undefined} />
    <ul aria-labelledby="lab-whose-samples" className="m-0 list-none divide-y divide-line p-0">
      {drawn.map(({ key, tube, tests: these, bad }) => { const { collectedAt, drawnBy } = these[0]!.sample!; return <li key={key} className="px-5 py-3">
        <p className="m-0 text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{namesOf(these)}</p>
        <p className="m-0 text-[14px] text-ink-2 [overflow-wrap:anywhere]">{[tube, `drawn ${formatDateTime(collectedAt)}${drawnBy ? ` by ${drawnBy}` : ''}`].filter(Boolean).join(' · ')}</p>
        {bad.length > 0 ? <p className="m-0 text-[14px] text-ink-2 [overflow-wrap:anywhere]">Marked as no good{bad.length < these.length ? ` for ${namesOf(bad)}` : ''}.</p> : null}
      </li> })}
    </ul>
  </Card>
}

/** The other requests that were ticked, each with the way to it. */
function OtherRequests({ id, title, others, href, link, children }: {
  readonly id: string; readonly title: string; readonly others: readonly FoundRequest[]; readonly href: (requestId: string) => string; readonly link: string; readonly children: ReactNode
}) {
  return <section aria-labelledby={id} className="flex flex-col gap-2">
    <h3 id={id} className="m-0 text-[15px] font-semibold text-ink">{title}</h3>
    <p className="m-0 text-[15px] text-ink-2">{children}</p>
    <ul className="m-0 flex list-none flex-col gap-2 p-0">{others.map(other => <li key={other.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg px-4 py-3 ring-1 ring-inset ring-line">
      <span className="min-w-0 flex-[1_1_12rem] text-[15px] text-ink [overflow-wrap:anywhere]">{other.name} <span className="text-ink-2 tabular">· {other.number}</span></span>
      <Button size="sm" iconRight={ArrowRight} to={href(other.id)}>{link}<span className="sr-only">: {other.name}, {other.number}</span></Button>
    </li>)}</ul>
  </section>
}

/** It is written down: what waits because of it, and what is left to do. `askedAgain`: what is asked of the request now all the same. */
function Settled({ answer, others, askedAgain, request }: { readonly answer: Answer; readonly others: readonly FoundRequest[]; readonly askedAgain: NonNullable<WalkInRequest['swap']> | null; readonly request: WalkInRequest }) {
  const { request: { id, number }, tests } = request
  const again = namesOf(tests.filter(test => !test.ended && test.takeAgain)), kept = namesOf(inUse(request))
  // 'named' after a yes is what this save did, not a doubt somebody else raised since.
  const elsewhere = askedAgain === 'named' && answer === 'yes' ? null : askedAgain
  return <Card aria-labelledby="lab-whose-done">
    <CardHeader as="h2" title={<span id="lab-whose-done" tabIndex={-1} className="outline-none">{answer === 'no' ? 'Saved: the sample is theirs' : 'Saved: it could be someone else’s'}</span>} />
    <div className="flex flex-col gap-4 p-5">
      {elsewhere ? <Alert intent="warning" live={false} title="It is asked again">{elsewhere === 'named' ? `At another request somebody said since that its sample may have been mixed up with ${number}.` : `Another sample of ${number} was marked since.`} Nothing of the request is given out until that is settled too.</Alert> : null}
      {answer === 'yes' ? <OtherRequests id="lab-whose-next" title={others.length === 1 ? 'Now settle the other request' : 'Now settle the other requests'} others={others} href={whoseSampleHref} link={WHOSE_SAMPLE}>
        Nothing of {others.length === 1 ? 'it' : 'them'} is given out until then.</OtherRequests> : null}
      {again ? <Alert intent="info" live={false} title={`Still to take for ${number}`}>{again}: a new sample is needed.</Alert> : null}
      {answer === 'yes' && kept && !elsewhere ? <Alert intent="warning" live={false} title={`Look at the other samples of ${number} too`}>{kept}: these stay held until each is answered. Could that sample be someone else’s as well? If so, mark it as no good, or withdraw its result.</Alert> : null}
      <Button variant={answer === 'yes' ? undefined : 'primary'} className="self-start" to={requestHref(id)}>Back to the request</Button>
    </div>
  </Card>
}

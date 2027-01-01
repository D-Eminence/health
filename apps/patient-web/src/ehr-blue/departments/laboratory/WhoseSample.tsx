import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, FlaskConical } from 'lucide-react'
import { formatDateTime } from '@hid/ui/display'
import { ConfirmSheet, FormActions, FormPage, PageState } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, EmptyState, Field, Textarea } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import type { FoundRequest, SwapAnswerInput, WalkInRequest } from '../../../staff/labWalkIns'
import { isLostAnswer } from '../commerce/api'
import { useAttemptKey } from '../commerce/attemptKey'
import { NotSaved } from '../commerce/NotSaved'
import { reasonOf, settles } from '../commerce/stillUnsure'
import { useDeptAccess } from '../parts/access'
import { useAskBeforeLeaving } from '../parts/askBeforeLeaving'
import { requestBanner } from './LabRequest'
import { useStaysInView } from './listFocus'
import { SWAP_PERMISSION, WHOSE_SAMPLE } from './MaySwapped'
import { PickRequests } from './PickRequests'
import { Refused } from './Refused'
import { requestHref, whoseSampleHref, workHref } from './requestSearch'
import { Choose } from './Tick'
import { walkInAnswer, WALK_IN_BEFORE_THE_KEY, WALK_IN_WORDS } from './walkInAnswer'
import { byTube, readWalkInRequest, useWalkInRequest } from './walkInRequest'

const SWAP_WORDS: Readonly<Record<string, string>> = {
  ...WALK_IN_WORDS,
  IDEMPOTENCY_CONFLICT: 'An earlier try was already saved with another answer. Look at the request before you save it again.',
  NOT_ASKED: 'This is answered already.',
  USE_WRONG_PERSON: 'Somebody at another request said that its sample may have been mixed up with this one.',
}
const REASON_MIN = 8
const REASON_MAX = 500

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
    <EmptyState icon={FlaskConical} title="Your role can’t settle this" description="Ask a colleague in the laboratory who can." />
  </FormPage>
  if (!read.data) return <FormPage wide title={title} back={back}>
    <PageState loading={read.status === 'loading'} error={read.status === 'off' ? 'This request can’t be read here.' : read.error} hasData={false} onRetry={read.reload} what="the request">{null}</PageState>
  </FormPage>
  return <Question facilityId={facilityId} opened={read.data} page={children => <FormPage wide title={title} back={back} description={`Request ${read.data!.request.number}`}>{children}</FormPage>} />
}

type Answer = SwapAnswerInput['answer']
type Lacks = 'answer' | 'others' | 'reason'

function Question({ facilityId, opened, page }: { readonly facilityId: string; readonly opened: WalkInRequest; readonly page: (children: ReactNode) => ReactNode }) {
  const focus = useFocusById()
  const [request, setRequest] = useState(opened)
  const [answer, setAnswer] = useState<Answer | ''>('')
  const [others, setOthers] = useState<readonly FoundRequest[]>([])
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState<{ readonly at: Lacks; readonly text: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState('')
  const [unsure, setUnsure] = useState(false)
  const [saved, setSaved] = useState<{ readonly answer: Answer; readonly others: readonly FoundRequest[] } | null>(null)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  /** The keys whose answer never came: one of them may have been saved. */
  const lost = useRef(new Set<string>())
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
  const change = (apply: () => void) => { if (sending) return; apply(); setProblem(null); setRefused('') }
  function lacks(at: Lacks, text: string, box: string) { setProblem({ at, text }); setRefused(''); focus(box) }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (sending) return
    const typed = reason.trim().replace(/\s+/g, ' ')
    if (!answer) return lacks('answer', 'Choose one.', 'lab-whose-no')
    if (answer === 'yes' && others.length === 0) return lacks('others', 'Find the other request, then tick it.', 'lab-pick')
    if (typed.length < REASON_MIN) return lacks('reason', `Write at least ${REASON_MIN} characters.`, 'lab-whose-reason')
    const named = answer === 'yes' ? others : []
    const input: SwapAnswerInput = { answer, otherRequestIds: named.map(other => other.id), reason: typed }
    const key = keyFor(JSON.stringify(input))
    setSending(true); setProblem(null); setRefused('')
    const came = await walkInAnswer(staffApi.answerLabSwap(facilityId, id, input, key), SWAP_WORDS)
    if (gone.current) return
    if (isLostAnswer(came)) lost.current.add(key)
    else if (came.ok) lost.current.clear()
    else if (settles(came, SWAP_WORDS, WALK_IN_BEFORE_THE_KEY)) lost.current.delete(key)
    const doubt = lost.current.size > 0
    setUnsure(doubt)
    if (!doubt) setLeaving(null)
    if (came.ok) { setSending(false); setSaved({ answer, others: named }); focus('lab-whose-done'); return }
    const code = came.notAvailable ? undefined : came.code
    if (code === 'IDEMPOTENCY_CONFLICT') keyFor.next()
    if (code === 'NOT_ASKED' || code === 'USE_WRONG_PERSON') {
      // It isn't asked as it was when this page was opened: what the request says now is shown instead.
      const now = await readWalkInRequest(facilityId, id)
      if (gone.current) return
      if (now.ok) { lost.current.clear(); setUnsure(false); setLeaving(null); setRequest(now.data) }
      setRefused(now.ok && !now.data.swap ? '' : reasonOf(came))
      if (now.ok && !now.data.swap) focus('lab-whose-settled')
    } else if (!isLostAnswer(came)) setRefused(reasonOf(came))
    setSending(false)
  }

  if (saved) return page(<Settled {...saved} request={request} />)
  const toRequest = <Button variant="primary" className="self-start" to={requestHref(id)}>Back to the request</Button>
  if (!request.swap) return page(<>
    {requestBanner(details)}
    <Card><div className="flex flex-col gap-4 p-5">
      <p id="lab-whose-settled" tabIndex={-1} className="m-0 text-[15px] text-ink outline-none">{request === opened ? 'Nobody asks whose sample this is.' : 'This is answered already: by an earlier try here, or by a colleague. The request shows how its tests stand.'}</p>
      {toRequest}
    </div></Card>
  </>)
  const wrong = (at: Lacks) => problem?.at === at ? `lab-whose-${at}-wrong` : undefined
  const lacking = (at: Lacks) => problem?.at === at ? <p id={wrong(at)} className="m-0 text-[14px] font-medium text-danger-ink">{problem.text}</p> : null
  const choose = (value: Answer, label: string) => <Choose id={`lab-whose-${value}`} name="lab-whose" on={answer === value} describedBy={wrong('answer')} onChoose={() => change(() => setAnswer(value))}>{label}</Choose>
  /** Those whose sample is still in use. */
  const inUse = tests.filter(test => test.sample && !test.takeAgain && !test.ended)
  return page(<>
    {requestBanner(details)}
    <Alert intent="warning" live={false} title={named ? 'Another request may have been mixed up with this one' : 'The sample may be someone else’s'}>
      Nothing of this request is given out until this is settled. Not sure yet? Leave it open: it stays on the work list.</Alert>
    <Samples request={request} />
    <Card>
      <CardHeader as="h2" titleId="lab-whose-question" title="Could this sample be someone else’s?" />
      <div className="flex flex-col gap-5 p-5">
        <fieldset aria-labelledby="lab-whose-question" disabled={sending} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          {lacking('answer')}
          {choose('no', 'No, it is theirs')}
          {choose('yes', 'Yes, it could be')}
        </fieldset>
        {answer === 'yes' && named ? <section aria-label="What to do" className="flex flex-col gap-3">
          <p className="m-0 text-[15px] text-ink">Then a new sample is needed here. {inUse.length > 0 ? 'Open each test, and mark its sample as no good. Where it has a result, withdraw that.' : 'Take it, and nothing of the last one is used.'}</p>
          <div className="flex flex-wrap gap-2">{(inUse.length > 0 ? inUse : tests.filter(test => !test.ended)).map(test =>
            <Button key={test.workItemId} iconRight={ArrowRight} to={workHref(test.workItemId)}>{test.testName}</Button>)}</div>
        </section> : null}
        {answer === 'yes' && !named ? <fieldset disabled={sending} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          {lacking('others')}
          <PickRequests facilityId={facilityId} own={id} picked={others} onPick={picked => change(() => setOthers(picked))} problem={problem?.at === 'others' ? { id: wrong('others')!, text: problem.text } : null} />
          <p className="m-0 text-[14px] text-ink-2">Nothing of a request you tick is given out either, until it is settled there too. Can’t find it? Leave this open.</p>
        </fieldset> : null}
        {answer === 'yes' && named ? null : <form noValidate className="flex flex-col gap-5" onSubmit={event => void save(event)}>
          {answer ? <Field label={answer === 'no' ? 'How do you know?' : 'What happened?'} htmlFor="lab-whose-reason" error={problem?.at === 'reason' ? problem.text : undefined} errorId="lab-whose-reason-wrong">
            <Textarea id="lab-whose-reason" rows={3} value={reason} maxLength={REASON_MAX} readOnly={sending} aria-invalid={problem?.at === 'reason' || undefined} aria-describedby={wrong('reason')}
              onChange={event => change(() => setReason(event.target.value))} />
          </Field> : null}
          {sending ? null : unsure ? <NotSaved lost unknown="We don’t know yet if this was saved">{refused} Press Save again: it can’t be saved twice.</NotSaved> : refused ? <Refused focused text={refused} /> : null}
          <FormActions sticky={false}>
            <Button type="submit" variant="primary" size="lg" aria-busy={sending || undefined} aria-disabled={sending || undefined}>{sending ? 'Saving…' : 'Save'}</Button>
          </FormActions>
        </form>}
      </div>
    </Card>
    <ConfirmSheet open={leaving !== null} onClose={() => setLeaving(null)} title="Leave this page?" confirmLabel="Leave this page" onConfirm={() => { setLeaving(null); leaving?.() }}
      effect={`We don’t know yet if this was saved. Request ${number} shows if it is settled.`} />
  </>)
}

/** The samples of the request, one for each tube that was drawn: when, by whom, and whether it is used. */
function Samples({ request: { tests } }: { readonly request: WalkInRequest }) {
  const noGood = new Set(tests.filter(test => test.takeAgain).map(test => test.workItemId))
  // A tube stays one tube where it is no good for only one of its tests.
  const drawn = byTube(tests.filter(test => test.sample).map(test => ({ ...test, takeAgain: false })))
  return drawn.length === 0 ? null : <Card>
    <CardHeader as="h2" titleId="lab-whose-samples" title={drawn.length === 1 ? 'The sample' : 'The samples'} />
    <ul aria-labelledby="lab-whose-samples" className="m-0 list-none divide-y divide-line p-0">
      {drawn.map(({ key, tube, tests: these }) => { const { collectedAt, drawnBy } = these[0]!.sample!, bad = these.filter(test => noGood.has(test.workItemId)); return <li key={key} className="px-5 py-3">
        <p className="m-0 text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{these.map(test => test.testName).join(', ')}</p>
        <p className="m-0 text-[14px] text-ink-2 [overflow-wrap:anywhere]">{[tube, `drawn ${formatDateTime(collectedAt)}${drawnBy ? ` by ${drawnBy}` : ''}`].filter(Boolean).join(' · ')}</p>
        {bad.length > 0 ? <p className="m-0 text-[14px] text-ink-2 [overflow-wrap:anywhere]">Marked as no good{bad.length < these.length ? ` for ${bad.map(test => test.testName).join(', ')}` : ''}.</p> : null}
      </li> })}
    </ul>
  </Card>
}

/** It is written down: what waits because of it, and what is left to do. */
function Settled({ answer, others, request: { request, tests } }: { readonly answer: Answer; readonly others: readonly FoundRequest[]; readonly request: WalkInRequest }) {
  const named = (of: (test: WalkInRequest['tests'][number]) => boolean) => tests.filter(test => !test.ended && of(test)).map(test => test.testName).join(', ')
  const again = named(test => test.takeAgain), kept = named(test => test.sample !== null && !test.takeAgain)
  return <Card aria-labelledby="lab-whose-done">
    <CardHeader as="h2" title={<span id="lab-whose-done" tabIndex={-1} className="outline-none">{answer === 'no' ? 'Saved: the sample is theirs' : 'Saved: it could be someone else’s'}</span>} />
    <div className="flex flex-col gap-4 p-5">
      {answer === 'yes' ? <section aria-labelledby="lab-whose-next" className="flex flex-col gap-2">
        <h3 id="lab-whose-next" className="m-0 text-[15px] font-semibold text-ink">{others.length === 1 ? 'Now settle the other request' : 'Now settle the other requests'}</h3>
        <p className="m-0 text-[15px] text-ink-2">Nothing of {others.length === 1 ? 'it' : 'them'} is given out until then.</p>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">{others.map(other => <li key={other.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg px-4 py-3 ring-1 ring-inset ring-line">
          <span className="min-w-0 flex-[1_1_12rem] text-[15px] text-ink [overflow-wrap:anywhere]">{other.name} <span className="text-ink-2 tabular">· {other.number}</span></span>
          <Button size="sm" iconRight={ArrowRight} to={whoseSampleHref(other.id)}>{WHOSE_SAMPLE}<span className="sr-only">: {other.name}, {other.number}</span></Button>
        </li>)}</ul>
      </section> : null}
      {again ? <Alert intent="info" live={false} title={`Still to take for ${request.number}`}>{again}: a new sample is needed.</Alert> : null}
      {answer === 'yes' && kept ? <Alert intent="warning" live={false} title={`Look at the other samples of ${request.number} too`}>{kept}: could that sample be someone else’s as well? If so, mark it as no good, or withdraw its result.</Alert> : null}
      <Button variant={answer === 'yes' ? undefined : 'primary'} className="self-start" to={requestHref(request.id)}>Back to the request</Button>
    </div>
  </Card>
}

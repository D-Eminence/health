import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, FlaskConical, Printer } from 'lucide-react'
import { formatDate, formatDateTime } from '@hid/ui/display'
import { ConfirmSheet, FormActions, FormPage, PageState } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader, EmptyState, Field, Input } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { ageText, type DetailsCorrected, type WalkInRequest } from '../../../staff/labWalkIns'
import { refusedWorkText } from '../../../staff/refusedWork'
import { isLostAnswer } from '../commerce/api'
import { useAttemptKey } from '../commerce/attemptKey'
import { NotSaved } from '../commerce/NotSaved'
import { reasonOf, settles } from '../commerce/stillUnsure'
import { useDeptAccess } from '../parts/access'
import { useAskBeforeLeaving } from '../parts/askBeforeLeaving'
import { wholeYears } from './stage'
import { StepCard } from '../pharmacy/walkIn'
import { changesOf, correctionOf, DETAIL_BOXES, detailsProblems, DETAILS_WORDS, draftOf, newPhone, olderNow, onPage, onto, saysSo, signsAgain, type Change } from './correctDetails'
import { usePrint } from './labPrint'
import { requestBanner } from './LabRequest'
import { useStaysInView } from './listFocus'
import { LAB_REQUESTS } from './NewRequest'
import { half, idOf, PatientFields, Questions, TextField, type Form } from './personFields'
import { Refused } from './Refused'
import { requestHref } from './requestSearch'
import { Choose, Tick } from './Tick'
import { walkInAnswer, WALK_IN_BEFORE_THE_KEY } from './walkInAnswer'
import { boxOf, isChild, requestOf, type Draft, type Problems } from './walkInForm'
import { readWalkInRequest, useWalkInRequest } from './walkInRequest'
import { RequestSlip } from './walkInSlip'
import { WrongPersonLink } from './WrongPersonLink'

const REASONS = ['It was typed wrongly', 'They gave a new phone number', 'They changed what they agreed to'] as const
const OTHER = 'other'
const REASON_MIN = 3
const REASON_MAX = 500
const LOOK = 'Look at what changes now, then save again.'

/**
 * Correct the details of a request (laboratory/requests/:id/details): for a mistake about the same person, or when they change what they
 * agreed to. First what is right, in the boxes it was typed in; then what changes, side by side, whether they signed for it, and why.
 */
export function CorrectDetails({ facilityId, requestId }: { readonly facilityId: string; readonly requestId: string }) {
  const { permissions, facility } = useDeptAccess()
  const may = permissions.includes('lab.walk-in.create')
  const read = useWalkInRequest(facilityId, may ? requestId : null)
  const back = { to: requestHref(requestId), label: 'Back to the request' }
  const title = <span id="lab-details-title" tabIndex={-1} className="outline-none">Correct the details</span>
  if (!may) return <FormPage title={title} back={back}>
    <EmptyState icon={FlaskConical} title="You can’t correct requests here" description={refusedWorkText(facility, permissions, LAB_REQUESTS)} />
  </FormPage>
  if (!read.data) return <FormPage wide title={title} back={back}>
    <PageState loading={read.status === 'loading'} error={read.status === 'off' ? 'This request can’t be read here.' : read.error} hasData={false} onRetry={read.reload} what="the request">{null}</PageState>
  </FormPage>
  return <DetailsForm facilityId={facilityId} facilityName={facility?.name ?? ''} opened={read.data}
    page={(children, description) => <FormPage wide title={title} back={back} description={description}>{children}</FormPage>} />
}

/**
 * What became of it: the server's answer, or null where the details say so already. `signed`: whether they signed for a new number; null
 * where that isn't known, and undefined where there is none. `since`: it was corrected once more before the answer came.
 */
interface Done { readonly answer: DetailsCorrected | null; readonly draft: Draft; readonly signed?: boolean | null; readonly since?: boolean }
type Asked = 'slip' | 'reason' | 'other'

function DetailsForm({ facilityId, facilityName, opened, page }: {
  readonly facilityId: string; readonly facilityName: string; readonly opened: WalkInRequest; readonly page: (children: ReactNode, description?: string) => ReactNode
}) {
  const focus = useFocusById()
  /** The request as it was last read here: what "Now" says, and the version that is corrected. */
  const [base, setBase] = useState(opened)
  const before = useMemo(() => draftOf(base), [base])
  const [draft, setDraft] = useState(before)
  const [step, setStep] = useState<1 | 2>(1)
  const [missing, setMissing] = useState<Problems>({})
  const [same, setSame] = useState(false)
  const [reason, setReason] = useState('')
  const [other, setOther] = useState('')
  const [signed, setSigned] = useState(false)
  /** The server asked for the slip where this page didn't. */
  const [slipAsked, setSlipAsked] = useState(false)
  const [problem, setProblem] = useState<{ readonly at: Asked; readonly text: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState('')
  const [unsure, setUnsure] = useState(false)
  const [done, setDone] = useState<Done | null>(null)
  const [leaving, setLeaving] = useState<(() => void) | null>(null)
  /** The keys whose answer never came: one of them may have been saved. */
  const lost = useRef(new Set<string>())
  /** What was sent without an answer, until the request is read again. */
  const tried = useRef<Draft[]>([])
  const keyFor = useAttemptKey()
  const { print, notPrinted, area } = usePrint()
  const gone = useRef(false)
  useEffect(() => { gone.current = false; return () => { gone.current = true } }, [])
  // This page stands in another place than the one that said it was loading, and the focus went with that one.
  useLayoutEffect(() => focus('lab-details-title', true), [focus])
  useStaysInView(unsure && !sending)
  useAskBeforeLeaving(sending || unsure, go => setLeaving(() => go))

  const { request } = base
  const changes = changesOf(before, draft, base.firstTyped)
  const mustSign = slipAsked || signsAgain(before, draft), maySign = mustSign || newPhone(before, draft)
  const child = isChild(draft)
  const form: Form = {
    draft, missing,
    set: patch => {
      // What is being saved stays as it was sent.
      if (sending) return
      setDraft(current => ({ ...current, ...patch }))
      setMissing(current => Object.fromEntries(Object.entries(current).filter(([box]) => !Object.hasOwn(patch, box))))
      // They signed for what it said then.
      setSame(false); setSigned(false); setSlipAsked(false)
    },
  }
  /** Shows what is missing and goes to the first of it; true when nothing is. */
  function complete(found: Problems): boolean {
    setMissing(found)
    const first = DETAIL_BOXES.find(box => found[box])
    if (first) { setStep(1); focus(idOf(first)) }
    return !first
  }
  function check(event: FormEvent) {
    event.preventDefault()
    if (sending || !complete(detailsProblems(draft, half))) return
    if (changes.length === 0) {
      // All is put back, but a try without an answer may have been saved: the request says so.
      if (unsure) { setSending(true); setRefused(''); void readAgain() } else setSame(true)
      return
    }
    setStep(2); setProblem(null); setRefused(''); focus('lab-details-changes')
  }
  function lacks(at: Asked, text: string, box: string) { setProblem({ at, text }); setRefused(''); focus(box) }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (sending || !complete(detailsProblems(draft))) return
    // At midnight a child may have turned 18, and the adult goes: that is seen before it is saved.
    if (JSON.stringify(changesOf(before, draft, base.firstTyped)) !== JSON.stringify(changes)) {
      setSigned(false); setRefused(`It is a new day, and their age with it. ${LOOK}`); return
    }
    const typed = other.trim().replace(/\s+/g, ' ')
    if (mustSign && !signed) return lacks('slip', DETAILS_WORDS.SLIP_NEEDED!, 'lab-details-signed')
    if (!reason) return lacks('reason', 'Choose why.', 'lab-details-why-0')
    if (reason === OTHER && typed.length < REASON_MIN) return lacks('other', 'Write why.', 'lab-details-other')
    const input = correctionOf(draft, base.detailsVersion, maySign && signed, reason === OTHER ? typed : reason)
    const key = keyFor(JSON.stringify(input))
    setSending(true); setProblem(null); setRefused('')
    const came = await walkInAnswer(staffApi.correctLabWalkIn(facilityId, request.id, input, key), DETAILS_WORDS)
    if (gone.current) return
    const code = came.ok || came.notAvailable ? undefined : came.code
    if (isLostAnswer(came)) { lost.current.add(key); tried.current.push(draft) }
    // Saved on the version that is corrected here: no earlier try was.
    else if (came.ok) lost.current.clear()
    // Refused as it isn't that version any more: an earlier try may be why, and the request is read again to see.
    else if (code !== 'VERSION_CONFLICT' && settles(came, DETAILS_WORDS, WALK_IN_BEFORE_THE_KEY)) lost.current.delete(key)
    setUnsure(lost.current.size > 0)
    if (lost.current.size === 0) setLeaving(null)
    if (came.ok) {
      setSending(false); setDone({ answer: came.data, draft, since: came.data.version > base.detailsVersion + 1, ...(maySign ? { signed } : {}) }); focus('lab-details-done')
      return
    }
    if (code === 'VERSION_CONFLICT') return readAgain()
    setSending(false)
    if (code === 'IDEMPOTENCY_CONFLICT') keyFor.next()
    if (isLostAnswer(came)) return
    if (code === 'SLIP_NEEDED') { setSlipAsked(true); return lacks('slip', DETAILS_WORDS.SLIP_NEEDED!, 'lab-details-signed') }
    const boxes = (code === 'GUARDIAN_NEEDED' ? ['adult' as const] : code === 'VALIDATION_FAILED' && !came.notAvailable ? (came.named ?? []).map(boxOf).filter(box => box !== null) : [])
      .filter(box => onPage(box, draft))
    if (boxes.length > 0) complete(Object.fromEntries(boxes.map(box => [box, code === 'GUARDIAN_NEEDED' ? DETAILS_WORDS.GUARDIAN_NEEDED! : 'This wasn’t accepted. Check it.'])))
    else setRefused(code === 'GUARDIAN_NEEDED' ? 'They are under 18 today, so an adult is needed. Check the date of birth, and the date on this device.' : reasonOf(came))
  }
  /**
   * Reads what the request says now: somebody saved other details since these were read, or an earlier try here did. What was changed here
   * is put on that. Where nothing of it is left to save, it is called corrected only if something was changed here.
   */
  async function readAgain() {
    const now = await readWalkInRequest(facilityId, request.id), mine = changes.length > 0
    if (gone.current) return
    setSending(false)
    if (!now.ok) {
      setRefused(mine ? `${DETAILS_WORDS.VERSION_CONFLICT} They couldn’t be loaded again.${unsure ? '' : ' Press Save to try once more.'}` : 'The request couldn’t be loaded again.')
      return
    }
    const next = draftOf(now.data), kept = onto(next, before, draft, tried.current), moved = now.data.detailsVersion !== base.detailsVersion
    // Where it says what it said before, a try that is still on its way may be saved yet.
    if (moved) { lost.current.clear(); setUnsure(false); setLeaving(null); tried.current = [] }
    setBase(now.data); setDraft(kept); setSigned(false)
    if (changesOf(next, kept).length > 0) { setStep(2); setProblem(null); setRefused(`${DETAILS_WORDS.VERSION_CONFLICT} ${LOOK}`) }
    else if (mine && saysSo(next, before, draft)) { setDone({ answer: null, draft: kept, ...(newPhone(before, draft) ? { signed: null } : {}) }); focus('lab-details-done') }
    else if (moved) { setStep(1); setRefused(`${DETAILS_WORDS.VERSION_CONFLICT} Look at them again.`) }
    else setRefused('The request still says what it said before.')
  }

  if (done) return page(<Corrected done={done} request={base} />)
  const older = olderNow(base, draft)
  const printSlip = () => {
    const { patient, guardian, noAdultReason, agreed } = requestOf(draft)
    // Who was a child then and is 18 by now signs for themselves.
    const grown = older !== null && (wholeYears(older.now, null) ?? 0) >= 18
    print('request', <RequestSlip corrected facility={facilityName} request={{ patient: older ? { ...patient, age: older.now } : patient, guardian: grown ? null : guardian, noAdultReason, agreed, outside: request.outside }}
      made={{ request, bill: base.bill?.number ? { number: base.bill.number } : null, slip: { tests: base.tests.filter(test => !test.ended).map(test => test.testName), tellDoctor: agreed.tellDoctor, collector: agreed.collector } }} />)
  }
  const wrong = (at: Asked) => problem?.at === at ? `lab-details-${at}-wrong` : undefined
  const lacking = (at: Asked) => problem?.at === at ? <p id={wrong(at)} className="m-0 text-[0.875rem] font-medium text-danger-ink">{problem.text}</p> : null
  const failed = sending ? null : unsure ? <NotSaved lost unknown="We don’t know yet if this was saved">{refused} {step === 2 ? 'Press Save again: it can’t be saved twice.' : changes.length > 0 ? 'Press Continue: it can’t be saved twice.' : 'Press Continue to look at the request again.'}</NotSaved>
    : refused ? <><Refused focused text={refused} />{refused === DETAILS_WORDS.USE_WRONG_PERSON ? <div><WrongPersonLink requestId={request.id} /></div> : null}</> : null
  /** What is to be looked at is said above it. */
  const above = step === 2 && !unsure && refused.endsWith(LOOK)
  return page(<>
    {requestBanner(base.details)}
    <StepCard anchor="lab-details-step-1" n={1} title="What is right?" hint="Change only what is wrong." current={step === 1} done={false}>
      <form className="flex flex-col gap-5" noValidate onSubmit={check}>
        <Alert intent="info" live={false} action={<WrongPersonLink requestId={request.id} />}>Only for the same person. If the request was made for somebody else, don’t change the name here.</Alert>
        <PatientFields form={form} child={child} ageHint={older ? `As said${older.said.saidOn ? ` on ${formatDate(older.said.saidOn)}` : ' then'}. Today: ${ageText(older.now)}.` : undefined} />
        {draft.paper === 'yes' ? <TextField form={form} box="doctorPhone" label={`Phone of ${draft.doctor}`} optional type="tel" inputMode="tel" maxLength={32} /> : null}
        <Questions form={form} child={child} corrected />
        {failed}
        <p role="status" className="m-0 text-[0.9375rem] font-medium text-ink empty:hidden">{same ? 'Nothing is changed yet.' : ''}</p>
        <FormActions sticky={false}><Button type="submit" variant="primary" size="lg" iconRight={ArrowRight} aria-busy={sending || undefined} aria-disabled={sending || undefined}>Continue</Button></FormActions>
      </form>
    </StepCard>
    <StepCard anchor="lab-details-step-2" n={2} title="Check and save" current={step === 2} done={false}>
      <form className="flex flex-col gap-5" noValidate onSubmit={event => void save(event)}>
        {above ? failed : null}
        <Changes changes={changes} />
        {maySign ? <section aria-labelledby="lab-details-slip" className="flex flex-col gap-3">
          <h4 id="lab-details-slip" className="m-0 text-[0.9375rem] font-semibold text-ink">A new slip</h4>
          <p className="m-0 text-[0.875rem] text-ink-2">{mustSign ? 'Print it and let them sign it. Keep it with the first one.'
            : 'Print it and let them sign for the new number. Until they do, a result goes there as a file only while they are at the laboratory.'}</p>
          <Button icon={Printer} className="self-start" onClick={printSlip}>Print the new slip</Button>
          {notPrinted}
          {lacking('slip')}
          <Tick id="lab-details-signed" on={signed} describedBy={wrong('slip')} onTick={on => { if (!sending) { setSigned(on); setProblem(null) } }}>They signed the new slip</Tick>
        </section> : null}
        <fieldset disabled={sending} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="mb-2 p-0 text-[0.9375rem] font-semibold text-ink">Why?</legend>
          {lacking('reason')}
          {[...REASONS, OTHER].map((why, at) => <Choose key={why} id={`lab-details-why-${at}`} name="lab-details-why" on={reason === why} describedBy={wrong('reason')}
            onChoose={() => { setReason(why); setProblem(null) }}>{why === OTHER ? 'Another reason' : why}</Choose>)}
          {reason === OTHER ? <Field label="What is the reason?" htmlFor="lab-details-other" error={problem?.at === 'other' ? problem.text : undefined} errorId="lab-details-other-wrong">
            <Input id="lab-details-other" value={other} maxLength={REASON_MAX} autoComplete="off" className="h-12 text-base" aria-invalid={problem?.at === 'other' || undefined} aria-describedby={wrong('other')}
              onChange={event => { setOther(event.target.value); setProblem(null) }} />
          </Field> : null}
        </fieldset>
        {above ? null : failed}
        <FormActions sticky={false}>
          <Button onClick={() => { setStep(1); setRefused(''); focus(idOf('name')) }} disabled={sending}>Back</Button>
          <Button type="submit" variant="primary" size="lg" aria-busy={sending || undefined} aria-disabled={sending || undefined}>{sending ? 'Saving…' : 'Save'}</Button>
        </FormActions>
      </form>
    </StepCard>
    {area}
    <ConfirmSheet open={leaving !== null} onClose={() => setLeaving(null)} title="Leave this page?" confirmLabel="Leave this page" onConfirm={() => { setLeaving(null); leaving?.() }}
      effect="We don’t know yet if this was saved. The request shows what its details say now." />
  </>, `Request ${request.number}. Step ${step} of 2`)
}

/** What changes, each with what it said first, says now, and will say. */
function Changes({ changes }: { readonly changes: readonly Change[] }) {
  const column = (label: string, says: string, strong = false) => <div className="min-w-0 flex-[1_1_9rem]">
    <dt className="text-caption text-ink-3">{label}</dt>
    <dd className={strong ? 'm-0 text-[0.9375rem] font-semibold text-ink [overflow-wrap:anywhere]' : 'm-0 text-[0.9375rem] text-ink-2 [overflow-wrap:anywhere]'}>{says}</dd>
  </div>
  return <section aria-labelledby="lab-details-changes" className="flex flex-col gap-2">
    <h4 id="lab-details-changes" tabIndex={-1} className="m-0 text-[0.9375rem] font-semibold text-ink outline-none">What changes</h4>
    <ul aria-labelledby="lab-details-changes" className="m-0 list-none divide-y divide-line rounded-lg p-0 ring-1 ring-inset ring-line">
      {changes.map(({ what, first, now, next }) => <li key={what} className="flex flex-col gap-1.5 px-4 py-3">
        <p className="m-0 text-[0.875rem] font-medium text-ink">{what}</p>
        <dl className="m-0 flex flex-wrap gap-x-4 gap-y-1.5">{first ? column('First typed', first) : null}{column('Now', now)}{column('New', next, true)}</dl>
      </li>)}
    </ul>
  </section>
}

/** It is saved: what is to be done next because of it, and back to the request. */
function Corrected({ done: { answer, draft, signed, since }, request: read }: { readonly done: Done; readonly request: WalkInRequest }) {
  const { request, tests, handOvers = [] } = read, { patient } = requestOf(draft)
  type Test = WalkInRequest['tests'][number]
  const checks = (test: Test) => answer ? answer.checkAgain.includes(test.workItemId) : test.checkAgain
  const young = (test: Test) => answer ? answer.notForAge.includes(test.workItemId) : test.notForAge
  /** What is checked again has a result, also where it was entered after this page was opened. */
  const hasResult = (test: Test) => Boolean(test.resultId) || checks(test)
  const named = (of: (test: Test) => boolean) => tests.filter(test => !test.ended && of(test)).map(test => test.testName).join(', ')
  const again = named(test => checks(test) && !young(test)), untested = named(test => young(test) && !hasResult(test)), tested = named(test => young(test) && hasResult(test))
  const files = signed === null && handOvers.some(of => of.form === 'file' && !of.wrongAddress)
  return <Card aria-labelledby="lab-details-done">
    <CardHeader title={<span id="lab-details-done" tabIndex={-1} className="outline-none">The details of {request.number} are corrected</span>}
      description={answer ? undefined : 'They say so already: an earlier try was saved, or somebody else corrected them.'} />
    <div className="flex flex-col gap-4 p-4 sm:p-5">
      {since ? <Alert intent="info" live={false}>They were corrected once more since then. The request shows what they say now.</Alert> : requestBanner({ ...patient, ageNow: olderNow(read, draft)?.now ?? null, guardian: null }, true)}
      {tested ? <Alert intent="error" live={false} title={`Not for this age: ${tested}`}>Don’t tell anybody the result. Ask the clinical lead.</Alert> : null}
      {untested ? <Alert intent="warning" live={false} title={`Not for this age: ${untested}`}>Cancel it on the request.</Alert> : null}
      {again ? <Alert intent="warning" live={false} title={`Check again: ${again}`}>Sex or age changed. Save and check these results again before you hand them over.</Alert> : null}
      {answer?.fileSentAt ? <Alert intent="warning" live={false} title="Did a file go to a wrong number?">A result was shared as a file on {formatDateTime(answer.fileSentAt)}, before the phone number was changed. If it went to a wrong number, write that down on the request, at “Handed over”.</Alert>
        : files ? <Alert intent="warning" live={false} title="Did a file go to a wrong number?">A result was shared as a file. If that was before the phone number was changed, and it went to a wrong number, write that down on the request, at “Handed over”.</Alert> : null}
      {!answer || answer.reprintNeeded ? <Alert intent="info" live={false} title="Print it again">What was printed before {answer ? 'still shows' : 'may still show'} the old details, also the labels on the tubes.</Alert> : null}
      {signed === false || signed === null ? <p className="m-0 text-[0.875rem] text-ink-2">{signed === false ? 'They haven’t signed for the new number yet.' : 'This page can’t see whether they signed for the new number.'} Until they do, a result goes there as a file only while they are at the laboratory.</p> : null}
      <Button variant="primary" className="self-start" to={requestHref(request.id)}>Back to the request</Button>
    </div>
  </Card>
}

import { formatDate, formatPhone } from '@hid/ui/display'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Check, CircleCheck, FlaskConical, Plus, Printer, Search, Trash2 } from 'lucide-react'
import { Segmented } from '../../../kasuwa/interactive'
import { ConfirmSheet, FormActions, FormPage, PatientBanner } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Textarea, cx } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { ageText, type AgeUnit, type WalkInMade, type WalkInRequestInput, type WalkInTest, type WalkInTests } from '../../../staff/labWalkIns'
import { LAB_WORK, refusedWorkText, type RefusedWork } from '../../../staff/refusedWork'
import { ITEM_SEARCH_REFUSED, searchTextRefused, type WorkItemBill } from '../commerce/api'
import { useAttemptKey } from '../commerce/attemptKey'
import { waitingForCheckKobo } from '../commerce/billState'
import { naira } from '../commerce/money'
import { NotSaved } from '../commerce/NotSaved'
import { reasonOf, useStillUnsure } from '../commerce/stillUnsure'
import { useStillLookedFor } from '../commerce/unanswered'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { useDeptAccess } from '../parts/access'
import { useAskBeforeLeaving } from '../parts/askBeforeLeaving'
import { billHoldsWork, summaryOf } from '../pharmacy/pocFields'
import { PaidLine, PaymentStep, usePaymentSettings } from '../pharmacy/pointOfCare'
import { StepCard, StepSummary } from '../pharmacy/walkIn'
import { usePrint } from './labPrint'
import { walkInAnswer, WALK_IN_BEFORE_THE_KEY, WALK_IN_WORDS } from './walkInAnswer'
import {
  babysAge, boxOf, changed, EMPTY_DRAFT, isAlone, isChild, patientProblems, requestOf, testsProblems, tooYoung, tooYoungFor, type Box, type Draft, type Problems, type YesNo,
} from './walkInForm'
import { RequestSlip } from './walkInSlip'

const WORK = '/provider/laboratory/work'
/** Taking a lab request at the counter, as the refusal names it: the lab's work, in plain words (staff/refusedWork.ts). */
const LAB_REQUESTS: RefusedWork = { ...LAB_WORK, work: 'taking lab requests' }
const SEARCH_ID = 'lab-new-tests'
const idOf = (box: Box) => `lab-new-${box}`
/** The boxes in the order they stand on the page: the first one with something missing gets the focus. */
const ORDER: readonly Box[] = ['tests', 'testedHere', 'paper', 'doctor', 'doctorAt', 'doctorPhone', 'writtenOn', 'reference', 'notTaken',
  'name', 'sex', 'born', 'age', 'adult', 'adultIs', 'noAdultReason', 'phone', 'noPhoneReason', 'second', 'secondPhone',
  'agreed', 'tellDoctor', 'collect', 'collector', 'collectorIs']
const FIRST_STEP: readonly Box[] = ORDER.slice(0, ORDER.indexOf('name'))
/** The box that answers a refusal which names none. */
const BOX_FOR: Readonly<Record<string, Box>> = { TESTED_ELSEWHERE: 'testedHere', GUARDIAN_NEEDED: 'adult', CONSENT_NEEDED: 'agreed' }
/** A date typed by half reads as none: only the box itself knows. */
const half = (box: Box) => document.querySelector<HTMLInputElement>(`input#${idOf(box)}`)?.validity?.badInput === true
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] as const

/**
 * New request at the laboratory, for somebody who walks in, with or without a doctor's paper (docs/POINT_OF_CARE_SPEC.md
 * §4): the tests, then the person and what they agree to, in two steps and one save. Then the slip they sign, and the
 * payment, now or later: an unpaid bill never holds the sample or a result. No Health ID is asked for. Where the laboratory's
 * walk-ins aren't open the page says so before anything is typed.
 */
export function NewRequest() {
  const { facilityId, permissions, facility } = useDeptAccess()
  if (!facilityId || !permissions.includes('lab.walk-in.create')) return <FormPage title="New request" back={{ to: WORK, label: 'Back to the work list' }}>
    <EmptyState icon={FlaskConical} title="You can’t make lab requests here" description={refusedWorkText(facility, permissions, LAB_REQUESTS)} />
  </FormPage>
  return <RequestForm key={facilityId} facilityId={facilityId} facilityName={facility?.name ?? ''} permissions={permissions} />
}

/** A request as it was sent, with the answer: what the page and the slip say of it, whatever is typed meanwhile. */
interface Saved { readonly answer: WalkInMade; readonly request: WalkInRequestInput; /** An earlier one may have been made too. */ readonly twice: boolean }
interface Form { readonly draft: Draft; readonly missing: Problems; readonly set: (patch: Partial<Draft>) => void }

function RequestForm({ facilityId, facilityName, permissions }: { readonly facilityId: string; readonly facilityName: string; readonly permissions: readonly string[] }) {
  const focus = useFocusById()
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [step, setStep] = useState<1 | 2>(1)
  const [missing, setMissing] = useState<Problems>({})
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState<{ readonly text: string; readonly lost: boolean; readonly code?: string } | null>(null)
  /** The keys of the requests whose answer was lost: each may have been made, until an answer to the same key says. */
  const [unsure, setUnsure] = useState<readonly string[]>([])
  const [made, setMade] = useState<Saved | null>(null)
  const [asking, setAsking] = useState<{ readonly leave: boolean; readonly go: () => void } | null>(null)
  const keyFor = useAttemptKey()
  const stillUnsure = useStillUnsure(WALK_IN_WORDS, WALK_IN_BEFORE_THE_KEY)

  const [query, setQuery] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const timer = setTimeout(() => setQ(query.trim()), 200); return () => clearTimeout(timer) }, [query])
  // A Health ID or a NIN typed here by mistake never goes into an address.
  const notAName = searchTextRefused(query)
  const read = useCommerceRead<WalkInTests>(searchTextRefused(q) ? null : `walk-in-tests:${facilityId}:${q}`, signal => walkInAnswer(staffApi.labWalkInTests(facilityId, q, signal)))

  const total = draft.tests.reduce((sum, test) => sum + test.cashKobo, 0)
  const form: Form = {
    draft, missing,
    set: patch => {
      // What is being saved stays as it was sent.
      if (sending) return
      setDraft(current => changed(current, patch))
      setMissing(current => Object.fromEntries(Object.entries(current).filter(([box]) => !Object.hasOwn(patch, box))))
    },
  }
  /** Shows what is missing and goes to the first of it; true when nothing is. */
  function complete(found: Problems): boolean {
    setMissing(found)
    const first = ORDER.find(box => found[box])
    if (first) focus(idOf(first))
    return !first
  }
  function go(next: 1 | 2) { setStep(next); setRefused(null); focus(next === 1 ? SEARCH_ID : idOf('name')) }

  function save(event: FormEvent) {
    event.preventDefault()
    if (sending || made || !complete(patientProblems(draft, half))) return
    const request = requestOf(draft), key = keyFor(JSON.stringify([facilityId, request]))
    // One that was sent before is made once, however often; a new one beside one that may be there is a second.
    if (unsure.length > 0 && !unsure.includes(key)) setAsking({ leave: false, go: () => void send(request, key) })
    else void send(request, key)
  }
  async function send(request: WalkInRequestInput, key: string) {
    setSending(true); setRefused(null)
    const result = await walkInAnswer(staffApi.takeLabWalkIn(facilityId, request, key))
    setSending(false)
    const others = unsure.filter(other => other !== key), lost = stillUnsure(key, result)
    setUnsure(lost ? [...others, key] : others)
    // What "Leave this page?" asked about is known now.
    if (!lost) setAsking(null)
    if (result.ok) { setMade({ answer: result.data, request, twice: others.length > 0 }); focus('lab-new-made'); return }
    const code = result.notAvailable ? undefined : result.code, named = result.notAvailable ? [] : result.named ?? []
    if (code === 'IDEMPOTENCY_CONFLICT') keyFor.next()
    const about = draft.tests.filter(test => named.includes(test.catalogueItemId))
    setRefused({ lost, code, text: [about.map(test => test.name).join(', '), reasonOf(result)].filter(Boolean).join(': ') })
    if (lost || !code) return
    // What is wrong is said at its box too, in whichever step it stands.
    const boxes = Object.hasOwn(BOX_FOR, code) ? [BOX_FOR[code]!] : code === 'VALIDATION_FAILED' ? named.map(boxOf).filter(box => box !== null) : []
    const first = ORDER.find(box => boxes.includes(box))
    if (!first) return
    setMissing(Object.fromEntries(boxes.map(box => [box, code === 'VALIDATION_FAILED' ? 'This wasn’t accepted. Check it.' : WALK_IN_WORDS[code]!])))
    if (FIRST_STEP.includes(first)) setStep(1)
    focus(idOf(first))
  }
  function again() {
    keyFor.next()
    setDraft(EMPTY_DRAFT); setStep(1); setMissing({}); setRefused(null); setUnsure([]); setMade(null); setQuery('')
    focus(SEARCH_ID)
  }
  useAskBeforeLeaving((sending || unsure.length > 0) && !made, go => setAsking({ leave: true, go }))

  const page = (children: ReactNode, description?: string) =>
    <FormPage title="New request" back={{ to: WORK, label: 'Back to the work list' }} wide description={description}>{children}</FormPage>
  if (made) return page(<Made facilityId={facilityId} facilityName={facilityName} permissions={permissions} made={made} onAgain={again} />)
  // Not while a request may have been made: that is still said, and asked before the page is left.
  if (read.status === 'off' && !sending && unsure.length === 0) return page(<EmptyState icon={FlaskConical} title="New requests aren’t open here yet"
    description="This laboratory can’t take people who walk in on Health ID yet. Requests from doctors are in the work list."
    action={<Button to={WORK}>Open the work list</Button>} />)

  const child = isChild(draft)
  // A lost answer is said in both steps until it is known what became of it, and never beside "Nothing was saved".
  const failed = sending ? null : refused && !refused.lost ? <NotSaved lost={false} title="The request wasn’t made">{refused.text} {unsure.length > 0
    ? 'We don’t know yet if the one before it was made: look in the work list.' : refused.code === 'IDEMPOTENCY_CONFLICT' ? '' : 'Nothing was saved.'}</NotSaved>
    : unsure.length > 0 ? <NotSaved lost unknown="We don’t know yet if the request was made">{refused?.text} Save it again as it is: the same request won’t be made twice. If you change something first, look in the work list whether it was made.</NotSaved> : null
  return page(<>
    <StepCard anchor="lab-new-step-1" n={1} title="Tests" hint="Search, then tap to add or remove." current={step === 1} done={step === 2}
      summary={<StepSummary label="Change: Tests" onChange={sending ? undefined : () => go(1)}>{draft.tests.map(test => test.name).join(', ')} · {draft.priority === 'urgent' ? 'Urgent' : 'Routine'} · {draft.paper === 'yes' ? `Paper from ${draft.doctor.trim()}` : 'No doctor’s paper'} · <strong className="tabular">{naira(total)}</strong></StepSummary>}>
      <form className="flex flex-col gap-4" noValidate onSubmit={event => { event.preventDefault(); if (complete(testsProblems(draft, half))) go(2) }}>
        <TestPicker query={query} onQuery={setQuery} read={read} searching={q !== query.trim()} notAName={notAName} form={form} />
        <ChosenTests form={form} total={total} onRemoved={() => focus(SEARCH_ID)} />
        <PaperFields form={form} />
        {failed}
        <FormActions sticky={false}><Button type="submit" variant="primary" size="lg" iconRight={ArrowRight}>Continue</Button></FormActions>
      </form>
    </StepCard>
    <StepCard anchor="lab-new-step-2" n={2} title="Patient" current={step === 2} done={false}>
      <form className="flex flex-col gap-5" noValidate onSubmit={save}>
        <PatientFields form={form} child={child} />
        <Questions form={form} child={child} />
        {failed}
        <FormActions sticky={false}>
          <Button onClick={() => go(1)} disabled={sending}>Back</Button>
          <Button type="submit" variant="primary" size="lg" aria-busy={sending || undefined} aria-disabled={sending || undefined}>{sending ? 'Saving…' : 'Save and take payment'}</Button>
        </FormActions>
      </form>
    </StepCard>
    <ConfirmSheet open={asking !== null} onClose={() => setAsking(null)} title={asking?.leave === false ? 'Make a second request?' : 'Leave this page?'}
      confirmLabel={asking?.leave === false ? 'Make a second request' : 'Leave this page'} onConfirm={() => { setAsking(null); asking?.go() }}
      effect={asking?.leave === false ? 'You changed it after its answer was lost, so the first one may be there too. Look in the work list first.'
        : 'We don’t know yet if the request was made, and what you typed goes with the page. The work list shows whether it was made.'} />
  </>, `Step ${step} of 2`)
}

// ----------------------------------------------------------------- tests --
/** Why a test can't be added, or what to know before it is. */
function noteOf(test: WalkInTest): string | null {
  if (!test.counterAllowed) return 'Not taken at the counter.'
  return [test.needsRequest ? 'Needs a doctor’s paper.' : '', test.private ? 'Result on paper only, in private.' : ''].filter(Boolean).join(' ') || null
}

function TestPicker({ query, onQuery, read, searching: typing, notAName, form: { draft, missing, set } }: {
  readonly query: string; readonly onQuery: (query: string) => void; readonly searching: boolean; readonly notAName: boolean
  readonly read: ReturnType<typeof useCommerceRead<WalkInTests>>; readonly form: Form
}) {
  const list = notAName ? [] : read.data?.items ?? []
  const searching = !notAName && (typing || read.status === 'loading')
  return <div className="flex flex-col gap-3">
    <label htmlFor={SEARCH_ID} className="sr-only">Search lab tests</label>
    <div className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-ink-3" aria-hidden />
      <Input id={SEARCH_ID} type="search" value={query} maxLength={60} autoComplete="off" placeholder="Search tests by name" className="h-12 text-base" style={{ paddingLeft: '2.75rem' }}
        aria-invalid={missing.tests ? true : undefined} aria-describedby={missing.tests ? `${SEARCH_ID}-error` : undefined}
        onChange={event => onQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} />
    </div>
    {missing.tests ? <p id={`${SEARCH_ID}-error`} className="m-0 text-xs font-medium text-danger-ink">{missing.tests}</p> : null}
    <div role="status" className="sr-only">{notAName ? ITEM_SEARCH_REFUSED : searching ? 'Searching' : `${list.length} found`}</div>
    {notAName ? <p className="m-0 text-[14px] text-ink-2">{ITEM_SEARCH_REFUSED}</p> : null}
    {read.status === 'error' && !notAName ? <Alert intent="error" title="Couldn’t load the tests" action={<Button size="sm" onClick={read.reload}>Try again</Button>}>{read.error}</Alert> : null}
    {searching && list.length === 0 ? <p className="m-0 text-[14px] text-ink-3">Loading the tests…</p> : null}
    {read.status === 'ready' && !searching && list.length === 0
      ? <p className="m-0 text-[14px] text-ink-2">{query.trim() ? `No tests match “${query.trim()}”. Check the spelling.` : 'No tests on the price list yet. Add them under Tests & prices.'}</p> : null}
    {list.length > 0 ? <ul aria-label="Lab tests" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3 p-0">
      {list.map(test => {
        const added = draft.tests.some(chosen => chosen.catalogueItemId === test.catalogueItemId)
        const note = noteOf(test)
        return <li key={test.catalogueItemId} className="min-w-0">
          <button type="button" aria-pressed={added} disabled={!test.counterAllowed && !added}
            onClick={() => set({ tests: added ? draft.tests.filter(chosen => chosen.catalogueItemId !== test.catalogueItemId) : [...draft.tests, test] })}
            aria-label={`${added ? 'Remove' : 'Add'}: ${test.name}, ${naira(test.cashKobo)}${note ? `. ${note}` : ''}`}
            className={cx('flex min-h-16 w-full flex-wrap items-start gap-3 rounded-2xl border-0 bg-surface p-3 text-left ring-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              added ? 'cursor-pointer ring-2 ring-brand' : test.counterAllowed ? 'cursor-pointer ring-line hover:bg-subtle' : 'cursor-not-allowed bg-subtle ring-line')}>
            <span className="flex min-w-0 flex-[1_1_8rem] flex-col gap-0.5">
              <span className={cx('text-[16px] font-semibold leading-snug break-words', test.counterAllowed ? 'text-ink' : 'text-ink-2')}>{test.name}</span>
              <span className="text-[15px] text-ink-2 tabular">{naira(test.cashKobo)}</span>
              {note ? <span className="text-[13px] text-ink-2">{note}</span> : null}
            </span>
            {added ? <Badge size="sm" tone="brand" icon={Check}>Added</Badge> : test.counterAllowed ? <Plus className="mt-1 size-5 shrink-0 text-ink-3" aria-hidden /> : null}
          </button>
        </li>
      })}
    </ul> : null}
    {read.data?.nextPage && !notAName ? <p className="m-0 text-[14px] text-ink-2">There are more tests. Type part of the name to find them.</p> : null}
  </div>
}

function ChosenTests({ form: { draft, missing, set }, total, onRemoved }: { readonly form: Form; readonly total: number; readonly onRemoved: () => void }) {
  return <>
    {draft.tests.length > 0 ? <ul aria-label="Tests asked for" className="m-0 flex list-none flex-col divide-y divide-line p-0">
      {draft.tests.map(test => <li key={test.catalogueItemId} className="flex items-center justify-between gap-3 py-2">
        <span className="min-w-0"><span className="text-[15px] font-medium text-ink">{test.name}</span>
          {test.fastingMatters ? <span className="block text-[13px] text-ink-2">Ask if they have eaten.</span> : null}</span>
        <span className="flex items-center gap-1">
          <span className="text-[15px] text-ink tabular">{naira(test.cashKobo)}</span>
          <Button variant="danger" icon={Trash2} aria-label={`Remove ${test.name}`} className="!px-0 w-11"
            onClick={() => { set({ tests: draft.tests.filter(chosen => chosen.catalogueItemId !== test.catalogueItemId) }); onRemoved() }} />
        </span>
      </li>)}
    </ul> : null}
    <div className="flex items-baseline justify-between gap-3 border-t border-line pt-3">
      <span className="text-[15px] text-ink-2">Total</span>
      <span className="text-[24px] font-semibold text-ink tabular" aria-live="polite">{naira(total)}</span>
    </div>
    {draft.tests.length > 0 ? <div>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] text-ink">
        <input id={idOf('testedHere')} type="checkbox" checked={draft.testedHere} className="size-5 shrink-0 accent-[var(--color-brand)]"
          aria-invalid={missing.testedHere ? true : undefined} aria-describedby={missing.testedHere ? `${idOf('testedHere')}-error` : undefined}
          onChange={event => set({ testedHere: event.target.checked })} />
        <span>{draft.tests.length === 1 ? 'This test is done here, at this laboratory' : 'All these tests are done here, at this laboratory'}</span>
      </label>
      {missing.testedHere ? <p id={`${idOf('testedHere')}-error`} className="m-0 text-xs font-medium text-danger-ink">{missing.testedHere}</p> : null}
    </div> : null}
    <div className="flex flex-col gap-1.5">
      <span className="text-[13px] font-medium text-ink-2">Priority</span>
      <Segmented ariaLabel="Priority" value={draft.priority} onChange={priority => set({ priority })} className="self-start"
        options={[{ value: 'routine', label: 'Routine' }, { value: 'urgent', label: 'Urgent' }]} />
    </div>
  </>
}

// ------------------------------------------------------------ form parts --
type TextBox = { [K in Box]: Draft[K] extends string ? K : never }[Box]

function TextField({ form: { draft, missing, set }, box, label, hint, optional, problem, className, ...rest }: {
  readonly form: Form; readonly box: TextBox; readonly label: string; readonly hint?: string; readonly optional?: boolean
  /** What is wrong with it as soon as it is typed, before the step is checked. */
  readonly problem?: string
} & Omit<React.ComponentProps<'input'>, 'form' | 'value' | 'onChange' | 'id'>) {
  const id = idOf(box), error = missing[box] ?? problem
  return <Field label={label} htmlFor={id} optional={optional} error={error} errorId={`${id}-error`} hint={hint} hintId={`${id}-hint`} className={className}>
    <Input maxLength={200} autoComplete="off" className="h-12 text-base" {...rest} id={id} value={draft[box]} aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined} onChange={event => set({ [box]: event.target.value })} />
  </Field>
}

/** One question with its answers beside it, none chosen beforehand. */
function Choice<T extends string>({ form: { missing }, box, label, value, options, onChange }: {
  readonly form: Form; readonly box: Box; readonly label: string; readonly value: T; readonly onChange: (value: T) => void
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>
}) {
  const id = idOf(box), error = missing[box]
  return <div className="flex flex-col gap-1.5">
    <span className="text-[14px] font-medium text-ink">{label}</span>
    <Segmented<T> id={id} errorId={error ? `${id}-error` : undefined} ariaLabel={label} value={value} onChange={onChange} options={options} className="self-start" />
    {error ? <p id={`${id}-error`} className="m-0 text-xs font-medium text-danger-ink">{error}</p> : null}
  </div>
}

function PaperFields({ form }: { readonly form: Form }) {
  const { draft, set } = form
  return <div className="flex flex-col gap-4 border-t border-line pt-4">
    <Choice<YesNo> form={form} box="paper" label="Is there a doctor’s paper?" value={draft.paper} options={YES_NO} onChange={paper => set({ paper })} />
    {draft.paper === 'yes' ? <>
      <div className="grid gap-4 @md:grid-cols-2">
        <TextField form={form} box="doctor" label="Doctor’s name" placeholder="Dr Funmi Adeyemi" />
        <TextField form={form} box="doctorAt" label="Hospital or clinic" optional />
        <TextField form={form} box="doctorPhone" label="Doctor’s phone" optional type="tel" inputMode="tel" maxLength={32} />
        <TextField form={form} box="writtenOn" label="Date on the paper" optional type="date" />
        <TextField form={form} box="reference" label="Number on the paper" optional maxLength={60} />
        <TextField form={form} box="notTaken" label="Tests on it you don’t take" optional inputMode="numeric" maxLength={3} hint="How many, if any." />
      </div>
    </> : null}
    <Field label="Clinical note" htmlFor="lab-new-note" optional hint="What the patient or the paper says: symptoms, what to rule out." hintId="lab-new-note-hint">
      <Textarea id="lab-new-note" aria-describedby="lab-new-note-hint" rows={2} maxLength={1000} value={draft.note} onChange={event => set({ note: event.target.value })} />
    </Field>
  </div>
}

// --------------------------------------------------------------- patient --
const UNITS = [{ value: 'years', label: 'Years' }, { value: 'months', label: 'Months' }, { value: 'days', label: 'Days' }] as const

function PatientFields({ form, child }: { readonly form: Form; readonly child: boolean }) {
  const { draft, set } = form
  // Said before the questions are asked, not after them.
  const young = tooYoung(draft), notAtThisAge = young.length > 0 ? tooYoungFor(young) : undefined
  const phone = { type: 'tel', inputMode: 'tel', maxLength: 32, placeholder: '0803 123 4567' } as const
  return <div className="flex flex-col gap-4">
    <TextField form={form} box="name" label="Full name" />
    <Choice<Draft['sex']> form={form} box="sex" label="Sex" value={draft.sex} onChange={sex => set({ sex })}
      options={[{ value: 'female', label: 'Female' }, { value: 'male', label: 'Male' }]} />
    <div className="flex flex-col gap-3">
      <Segmented<Draft['by']> ariaLabel="Date of birth or age" value={draft.by} onChange={by => set({ by })} className="self-start"
        options={[{ value: 'birth', label: 'Date of birth' }, { value: 'age', label: 'Age' }]} />
      {draft.by === 'birth' ? <TextField form={form} box="born" label="Date of birth" type="date" problem={notAtThisAge} className="max-w-xs" />
        : <div className="flex flex-wrap items-end gap-3">
          <TextField form={form} box="age" label={`Age in ${draft.unit}`} inputMode="numeric" maxLength={4} problem={notAtThisAge} className={notAtThisAge ? 'w-full max-w-xs' : 'w-36'} />
          <Segmented<AgeUnit> ariaLabel="Years, months or days" value={draft.unit} onChange={unit => set({ unit, age: draft.age })} options={UNITS} />
        </div>}
    </div>
    {child ? <div className="flex flex-col gap-4 rounded-lg p-4 ring-1 ring-inset ring-line">
      <p className="m-0 text-[15px] font-medium text-ink">Under 18: who is the adult?</p>
      {isAlone(draft)
        ? <TextField form={form} box="noAdultReason" label="Why is there no adult?" hint="They come with a doctor’s paper, and alone." />
        : <div className="grid gap-4 @md:grid-cols-2">
          <TextField form={form} box="adult" label="Adult’s name" />
          <TextField form={form} box="adultIs" label="Who they are to the child" placeholder="Mother" maxLength={60} />
        </div>}
      {draft.paper === 'yes' ? <Button variant="link" className="self-start" onClick={() => set({ noAdult: !draft.noAdult })}>{draft.noAdult ? 'An adult is here' : 'No adult is here'}</Button>
        : <p className="m-0 text-[13px] text-ink-2">Without an adult, a doctor’s paper is needed.</p>}
    </div> : null}
    <div className="flex flex-col gap-3">
      {draft.noPhone ? <>
        <TextField form={form} box="noPhoneReason" label="Why is there no phone?" />
        <p className="m-0 text-[14px] text-ink-2">Who can the laboratory call instead? They are told only to ask the patient to come.</p>
      </> : <TextField form={form} box="phone" label={child ? 'Phone of the adult or the child' : 'Phone'} hint="The laboratory calls this number about the result." {...phone} />}
      <div className="grid gap-4 @md:grid-cols-2">
        <TextField form={form} box="second" label={draft.noPhone ? 'Name' : 'Somebody else to call'} optional={!draft.noPhone} />
        <TextField form={form} box="secondPhone" label={draft.noPhone ? 'Their phone' : 'Phone of somebody else'} optional={!draft.noPhone} {...phone} />
      </div>
      <Button variant="link" className="self-start" onClick={() => set({ noPhone: !draft.noPhone })}>{draft.noPhone ? 'They have a phone' : 'They have no phone'}</Button>
    </div>
  </div>
}

/** The three questions to the patient, or to a child's adult: each is asked aloud and answered with one tap. */
function Questions({ form, child }: { readonly form: Form; readonly child: boolean }) {
  const { draft, set } = form
  const who = child && !isAlone(draft) ? 'the adult' : 'the patient'
  return <section aria-labelledby="lab-new-ask" className="flex flex-col gap-4 rounded-lg bg-subtle p-4 ring-1 ring-inset ring-line">
    <h4 id="lab-new-ask" className="m-0 text-[15px] font-semibold text-ink">Ask {who}</h4>
    <Choice<YesNo> form={form} box="agreed" label="Do you agree to these tests?" value={draft.agreed} options={YES_NO} onChange={agreed => set({ agreed })} />
    {draft.paper === 'yes' ? <Choice<YesNo> form={form} box="tellDoctor" label={`May we tell ${draft.doctor.trim() || 'the doctor on the paper'} about the result?`}
      value={draft.tellDoctor} options={YES_NO} onChange={tellDoctor => set({ tellDoctor })} /> : null}
    <Choice<YesNo> form={form} box="collect" label="May somebody else collect the result on paper?" value={draft.collect} options={YES_NO} onChange={collect => set({ collect })} />
    {draft.collect === 'yes' ? <div className="grid gap-4 @md:grid-cols-2">
      <TextField form={form} box="collector" label="Who may collect it" />
      <TextField form={form} box="collectorIs" label="Who they are to the patient" placeholder="Sister" maxLength={60} />
    </div> : null}
  </section>
}

// ------------------------------------------------------------------ made --
/** What is still to pay once the payment step is left, as the bill was last read: said beside the request, for whoever takes the sample. */
function owed(bill: NonNullable<WorkItemBill>): string {
  const waiting = waitingForCheckKobo(bill)
  const due = bill.dueKobo > 0 ? bill.status === 'part_paid' ? `Part paid, ${naira(bill.dueKobo)} left.` : `Unpaid: ${naira(bill.dueKobo)}.` : ''
  return [due, waiting > 0 ? `${naira(waiting)} by transfer isn’t confirmed yet.` : ''].filter(Boolean).join(' ')
}

/** The request as saved: the slip to sign, the payment (now or later, never in the way of the sample), and what comes next. */
function Made({ facilityId, facilityName, permissions, made: { answer, request: sent, twice }, onAgain }: {
  readonly facilityId: string; readonly facilityName: string; readonly permissions: readonly string[]; readonly made: Saved; readonly onAgain: () => void
}) {
  const focus = useFocusById()
  const settings = usePaymentSettings(facilityId)
  const { request } = answer
  /** Any of its tests opens the one page for all of them. */
  const first = permissions.includes('lab.specimen.collect') ? answer.workItems[0]?.id : undefined
  // The bill as the payment step last left it: a part may be paid, or a transfer wait for its check.
  const [bill, setBill] = useState<NonNullable<WorkItemBill>>({ billId: answer.bill.id, status: answer.bill.status, dueKobo: answer.bill.dueKobo })
  const [cleared, setCleared] = useState<NonNullable<WorkItemBill> | null>(billHoldsWork(bill) ? null : bill)
  const [payLater, setPayLater] = useState(false)
  const lookedFor = useStillLookedFor(facilityId, bill.billId)
  const { print, notPrinted, area } = usePrint()
  const { dateOfBirth, age } = sent.patient
  const baby = babysAge(dateOfBirth)
  const old = age ? ageText(age) : baby ? `born ${formatDate(dateOfBirth!)} (${baby})` : ''
  const banner = <PatientBanner compact name={sent.patient.name} hid={[request.number, old].filter(Boolean).join(' · ')} dateOfBirth={baby ? null : dateOfBirth} sex={sent.patient.sex} />
  const paying = !cleared && !payLater && settings.status !== 'off'
  const later = () => { setPayLater(true); focus('lab-new-next') }
  return <>
    <Card>
      <CardHeader title={<span id="lab-new-made" tabIndex={-1} className="outline-none">Request {request.number} is made</span>} description="Print the slip and let them sign it." />
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        {banner}
        {twice ? <Alert intent="warning" title="There may be two requests">The answer to an earlier try was lost. Look in the work list whether it was made too.</Alert> : null}
        <Button variant={paying ? 'soft' : 'primary'} icon={Printer} className="self-start"
          onClick={() => print('request', <RequestSlip facility={facilityName} made={answer} request={sent} />)}>Print the slip</Button>
        {notPrinted}
        <p className="m-0 text-[14px] text-ink-2">They sign the laboratory’s part, which stays here, and take the other part home. No printer? Write <span className="whitespace-nowrap">{request.number}</span> on a paper slip and let them sign that.</p>
        {sent.patient.phone ? <p className="m-0 text-[14px] text-ink-2">The laboratory calls {formatPhone(sent.patient.phone)} about the result.</p> : null}
      </div>
    </Card>
    {!paying ? null : settings.data ? <PaymentStep facilityId={facilityId} summary={bill} settings={settings.data} permissions={permissions} subject={banner} verb="take the sample"
      headingId="lab-new-pay" onBill={next => setBill(summaryOf(next))} onCleared={summary => { setCleared(summary); focus('lab-new-next') }} onLater={later} />
      : settings.status === 'error' ? <Alert intent="error" title="Couldn’t load the payment setup" action={<div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={settings.reload}>Try again</Button><Button size="sm" onClick={later}>Pay later</Button></div>}>{settings.error}</Alert>
        : <p role="status" className="m-0 text-[14px] text-ink-3">Loading the payment…</p>}
    {cleared ? <PaidLine summary={cleared} /> : null}
    {!paying ? <Card>
      <div className="flex flex-col items-center gap-3 px-5 py-8 text-center">
        <span className="inline-flex size-14 items-center justify-center rounded-full bg-success-soft text-success-ink"><CircleCheck className="size-7" aria-hidden /></span>
        <h2 id="lab-new-next" tabIndex={-1} className="m-0 text-title-1 text-ink outline-none">Next: take the sample</h2>
        <p className="m-0 text-body text-ink-2"><span className="whitespace-nowrap">{request.number}</span> is in the work list, waiting for the sample.{cleared ? '' : ` ${owed(bill)} This doesn’t hold the sample or the result.`}</p>
        {!cleared && lookedFor ? <p className="m-0 text-[14px] font-medium text-warn-ink">We don’t know yet if the last payment was saved. Don’t take the money again before the bill is checked.</p> : null}
        <div className="mt-2 flex w-full max-w-sm flex-col gap-2">
          <Button block icon={Plus} onClick={onAgain}>New request</Button>
          <Button variant={first ? 'secondary' : 'primary'} size={first ? 'md' : 'lg'} block iconRight={first ? undefined : ArrowRight} to={`${WORK}?stage=collect`}>Open work list</Button>
          {first ? <Button variant="primary" size="lg" block iconRight={ArrowRight} to={`${WORK}/${encodeURIComponent(first)}`}>Take the sample now</Button> : null}
        </div>
      </div>
    </Card> : null}
    {area}
  </>
}

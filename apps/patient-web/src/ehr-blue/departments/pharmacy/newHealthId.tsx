import { lagosDay } from '@hid/ui/display'
import { useEffect, useState, type FormEvent } from 'react'
import { CircleCheck, Printer, UserPlus } from 'lucide-react'
import { FormActions } from '../../../kasuwa/parts'
import { Alert, Button, Field, Input, Select } from '../../../kasuwa/ui'
import { staffApi, type RegistrationCapabilities, type RegistrationCase, type ResolveNinInput } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { afterRefusedDecision, REGISTRATION_COMPLETED, REGISTRATION_GENDERS, registrationErrorText, useCommandKey } from '../../../staff/registrationFlow'
import { useDeptAccess } from '../parts/access'
import { birthDateText } from '../parts/format'
import { PrintHeader } from '../../frame/PrintHeader'
import { DESK_FIELDS, DESK_HINTS, DESK_LABELS, deskFieldShown, deskProblems, deskValues, emptyDeskForm, type DeskForm } from '../../collected/deskFields'
import { NIGERIA_STATES } from '../../collected/places'
import type { MadeHealthId } from './walkIn'
import '../commerce/commerce.css'
import { printReceipt } from '../../../print/printPaper'

/*
 * A walk-in with no Health ID gets a real one (POINT_OF_CARE_SPEC §4), made through the facility registration the
 * Registration page uses: the NIN check (`nin/resolve`) opens a case; no match → approve a new Health ID; a possible
 * match → staff say "This is them" (link); then `enroll` sends it to their email. That it is someone new is for an approver
 * who did not start the case to say (hid-system 0177): they open it here by its Registration ID, as a pharmacy or a lab of
 * its own has no other page for it. Opening a case can itself find a possible match (0177), and so can deciding it: then it
 * is read again and they are shown first. An Identity before 0177 doesn't say who started it, and keeps "Someone new" as it was.
 * Each step carries its own Idempotency-Key, reused for an unchanged retry, so nothing is made twice. Nothing is kept
 * outside this screen's memory.
 */

/** The NIN check's fields, and the desk's contact and stated Health ID it now requires (hid-system 0114, DeskForm). */
interface Draft extends DeskForm {
  firstName: string; lastName: string; dateOfBirth: string; gender: '' | NonNullable<ResolveNinInput['gender']>
  nin: string; email: string; consent: boolean
}
const EMPTY: Draft = { firstName: '', lastName: '', dateOfBirth: '', gender: '', nin: '', email: '', consent: false, ...emptyDeskForm() }
type DraftErrors = Partial<Record<keyof Draft, string>>
const ORDER: readonly (keyof Draft)[] = ['firstName', 'lastName', 'dateOfBirth', 'nin', 'email', ...DESK_FIELDS, 'consent']
const FIELD_ID: Readonly<Record<keyof Draft, string>> = {
  firstName: 'first', lastName: 'last', dateOfBirth: 'dob', gender: 'sex', nin: 'nin', email: 'email', consent: 'consent',
  phone: 'phone', addressLine: 'address', city: 'city', stateCode: 'state', lga: 'lga', hasExistingHealthId: 'has-hid',
  existingHealthId: 'hid',
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The reason Identity records with each step: what happened, in the staff member's place of work. */
const REASON = {
  pharmacy: 'Walk-in at the pharmacy: the customer asked for a Health ID and agreed to get one.',
  lab: 'Walk-in at the lab: the patient asked for a Health ID and agreed to get one.',
} as const

/** The same, for the approver who opened a case someone else started: what they decided. */
const DECIDED = {
  pharmacy: { new: 'At the pharmacy: checked the possible matches, and none is this person.', link: 'At the pharmacy: checked the possible matches, and this is the same person.' },
  lab: { new: 'At the lab: checked the possible matches, and none is this person.', link: 'At the lab: checked the possible matches, and this is the same person.' },
} as const
const CASE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/** Whose case it is, and where their Health ID goes; '' where a case opened by its ID doesn't say. */
interface Who { readonly name: string; readonly email: string }
interface Case { readonly registration: RegistrationCase; readonly who: Who }
type Phase =
  | { kind: 'form' }
  /** Opening a case by its Registration ID. */
  | { kind: 'find' }
  | { kind: 'match' } & Case
  /** Their Health ID is made, or can be: where to send it isn't known. */
  | { kind: 'finish' } & Case
  | { kind: 'send' } & Case

function check(draft: Draft, ninNeeded: boolean, ninAsked: boolean, today: string): DraftErrors {
  const errors: DraftErrors = {}
  if (!draft.firstName.trim()) errors.firstName = 'Type their first name as on their ID.'
  if (!draft.lastName.trim()) errors.lastName = 'Type their last name as on their ID.'
  if (!draft.dateOfBirth) errors.dateOfBirth = 'Type their date of birth.'
  else if (draft.dateOfBirth > today) errors.dateOfBirth = 'The date of birth can’t be after today.'
  const nin = draft.nin.replace(/\s/g, '')
  if (ninAsked && (ninNeeded || nin) && !/^\d{11}$/.test(nin)) errors.nin = 'Type the 11 digit NIN.'
  if (!EMAIL.test(draft.email.trim())) errors.email = draft.email.trim() ? 'Type an email like ada@example.com.' : 'Type their email: their Health ID is sent there.'
  for (const [field, problem] of deskProblems(draft)) errors[field] = problem
  if (!draft.consent) errors.consent = 'Ask them first. They must agree to get a Health ID.'
  return errors
}

export function NewHealthIdForm({ idBase, facilityId, place, otcFallback, onMade }: {
  readonly idBase: string; readonly facilityId: string; readonly place: 'pharmacy' | 'lab'
  /** Whether "No details" (over the counter) is there for someone without email. */
  readonly otcFallback: boolean
  readonly onMade: (made: MadeHealthId) => void
}) {
  const { permissions } = useDeptAccess()
  const canWrite = permissions.includes('identity.registration.write')
  const canApprove = permissions.includes('identity.registration.approve')
  const focus = useFocusById()
  const [caps, setCaps] = useState<RegistrationCapabilities | null>(null)
  const [capsError, setCapsError] = useState('')
  const [capsRound, setCapsRound] = useState(0)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [errors, setErrors] = useState<DraftErrors>({})
  const [phase, setPhase] = useState<Phase>({ kind: 'form' })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  /** The case left waiting for another approver: its NIN can't be started again, so the way back to it stays. */
  const [waiting, setWaiting] = useState<Case | null>(null)
  const [caseId, setCaseId] = useState('')
  const [typed, setTyped] = useState<Who>({ name: '', email: '' })
  const [field, setField] = useState<{ readonly at: 'case' | 'name' | 'email'; readonly text: string } | null>(null)
  const resolveKey = useCommandKey()
  const reviewKey = useCommandKey()
  const enrollKey = useCommandKey()
  const id = (field: keyof Draft) => `${idBase}-new-${FIELD_ID[field]}`

  useEffect(() => {
    if (!canWrite || !canApprove) return
    let active = true
    setCapsError('')
    staffApi.registrationCapabilities(facilityId)
      .then(value => { if (active) setCaps(value) })
      .catch((caught: unknown) => { if (active) setCapsError(registrationErrorText(caught, 'We couldn’t check whether new Health IDs can be made.')) })
    return () => { active = false }
  }, [facilityId, canWrite, canApprove, capsRound])

  if (!canWrite || !canApprove) return <p className="m-0 rounded-lg bg-subtle px-4 py-3 text-[14px] text-ink-2 ring-1 ring-inset ring-line">
    You can’t make Health IDs here. Ask someone with registration access{otcFallback ? ', or pick No details for over-the-counter items' : ''}.</p>
  if (capsError) return <Alert intent="error" title="Can’t make Health IDs right now"
    action={<Button size="sm" onClick={() => setCapsRound(round => round + 1)}>Try again</Button>}>{capsError}</Alert>
  if (!caps) return <p role="status" className="m-0 text-[14px] text-ink-3">Getting ready…</p>
  // The served check is `nin/resolve`: a NIN is always sent, as on the Registration page, so it runs only while NIN checks are on.
  const ninAsked = true
  const ninNeeded = true
  if (!caps.nin.enabled) return <Alert intent="warning" title="New Health IDs are paused"
    action={<Button size="sm" onClick={() => { setCaps(null); setCapsRound(round => round + 1) }}>Check again</Button>}>
    NIN checks are off at this facility, so new Health IDs can’t be made here.</Alert>

  const set = (patch: Partial<Draft>) => { setDraft(current => ({ ...current, ...patch })); setErrors({}); setProblem('') }
  const name = `${draft.firstName.trim()} ${draft.lastName.trim()}`
  const email = draft.email.trim().toLowerCase()

  /** The last step: sends their Health ID to their email. */
  async function enroll(registration: RegistrationCase, who: Who) {
    setPhase({ kind: 'send', registration, who })
    const key = enrollKey.forInput(JSON.stringify([facilityId, registration.caseId, registration.version, who.email]))
    try {
      const result = await staffApi.enrollRegistration(facilityId, registration, who.email, REASON[place], key)
      onMade({ hid: result.hid, name: who.name, email: who.email })
    } catch (caught) {
      setProblem(registrationErrorText(caught, 'Their Health ID was made, but we couldn’t send it. They may already have an account.'))
      focus(`${idBase}-new-retry`)
    }
  }

  /** No match, or an approver's "none of these": a new Health ID; "This is them": the one they have. Then it is sent. */
  async function decide(registration: RegistrationCase, patientId: string | null, who: Who) {
    const key = reviewKey.forInput(JSON.stringify([facilityId, registration.caseId, registration.version, patientId]))
    const reason = registration.createdByMe === false ? DECIDED[place][patientId === null ? 'new' : 'link'] : REASON[place]
    let decided: RegistrationCase
    try {
      decided = patientId === null
        ? await staffApi.approveNewRegistration(facilityId, registration, reason, key)
        : await staffApi.linkExistingRegistration(facilityId, registration, patientId, reason, key)
    } catch (caught) {
      // Someone else may match since it was read (hid-system 0177): it is read again, and they are shown before any decision.
      const { found, text } = await afterRefusedDecision(facilityId, registration, patientId === null ? 'approve' : 'link', caught, 'Try again to see them.')
      if (found) compare(found, who)
      if (text === null) throw caught
      setProblem(text)
      return
    }
    await sendOrAsk(decided, who)
  }

  /** Their Health ID is made: sent, or asked where to. */
  async function sendOrAsk(registration: RegistrationCase, who: Who) {
    setWaiting(current => (current?.registration.caseId === registration.caseId ? null : current))
    if (who.name && who.email) await enroll(registration, who)
    else ask(registration, who)
  }
  function ask(registration: RegistrationCase, who: Who) {
    setTyped(who); setPhase({ kind: 'finish', registration, who }); focus(`${idBase}-new-finish`)
  }

  /** Who they may be: compared with the possible matches the case lists. */
  function compare(registration: RegistrationCase, who: Who) {
    setPhase({ kind: 'match', registration, who }); setWaiting({ registration, who }); focus(`${idBase}-new-match`)
  }

  /** On to what this case needs next. */
  async function follow(registration: RegistrationCase, who: Who) {
    if (registration.status === 'review_required') compare(registration, who)
    else if (REGISTRATION_COMPLETED.has(registration.status)) await sendOrAsk(registration, who)
    else if (registration.status !== 'pending_new_identity_approval') setProblem('Health ID can’t make one for them. Send them to the registration desk.')
    else if (who.name && who.email) await decide(registration, null, who)
    else ask(registration, who)
  }

  async function run(work: () => Promise<void>, fallback: string) {
    if (busy) return
    setBusy(true); setProblem('')
    try { await work() } catch (caught) { setProblem(registrationErrorText(caught, fallback)) } finally { setBusy(false) }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const found = check(draft, ninNeeded, ninAsked, lagosDay())
    setErrors(found)
    const first = ORDER.find(field => found[field])
    if (first) { focus(id(first)); return }
    const nin = draft.nin.replace(/\s/g, '')
    const input: ResolveNinInput = {
      firstName: draft.firstName.trim(), lastName: draft.lastName.trim(), dateOfBirth: draft.dateOfBirth,
      nin, ...(draft.gender ? { gender: draft.gender } : {}), ...deskValues(draft),
    }
    await run(async () => {
      const opened = await staffApi.resolveNin(facilityId, input, resolveKey.forInput(JSON.stringify([facilityId, input])))
      // The resolve answer may leave out the matches: the case itself has them.
      const registration = await staffApi.registrationCase(facilityId, opened.caseId).catch(() => opened)
      await follow(registration, { name, email })
    }, 'We couldn’t make their Health ID. Check the details and try again: nothing is made twice.')
  }

  /** "Check again": sends the Health ID once another approver has decided. Nothing is decided here. */
  async function checkAgain({ registration: { caseId: id }, who }: Case) {
    const registration = await staffApi.registrationCase(facilityId, id)
    await follow(registration, who)
    if (registration.status === 'review_required') setProblem('Nobody has decided yet.')
  }
  /** Back to the case left waiting. Their email may have been put right on the form since. */
  async function openWaiting({ registration: { caseId: id }, who }: Case) {
    await follow(await staffApi.registrationCase(facilityId, id), { ...who, email: name === who.name && EMAIL.test(email) ? email : who.email })
  }
  async function openCase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const asked = caseId.trim()
    if (!CASE_ID.test(asked)) { setField({ at: 'case', text: 'Type the Registration ID as it was shown.' }); focus(`${idBase}-new-case`); return }
    await run(async () => {
      const registration = await staffApi.registrationCase(facilityId, asked)
      await follow(registration, waiting?.registration.caseId === registration.caseId ? waiting.who : { name: registration.fullName ?? '', email: '' })
    }, 'We couldn’t open that registration. Check the Registration ID and try again.')
  }
  async function finish(event: FormEvent<HTMLFormElement>, registration: RegistrationCase) {
    event.preventDefault()
    const who = { name: typed.name.trim(), email: typed.email.trim().toLowerCase() }
    const at = !who.name ? 'name' : EMAIL.test(who.email) ? null : 'email'
    if (at) { setField({ at, text: at === 'name' ? 'Type their name.' : 'Type an email like ada@example.com.' }); focus(`${idBase}-new-finish-${at}`); return }
    await run(() => follow(registration, who), 'We couldn’t send it. Try again.')
  }
  const toForm = () => { if (busy) return; setProblem(''); setField(null); setPhase({ kind: 'form' }); focus(id('firstName')) }
  const errorAt = (at: 'case' | 'name' | 'email') => (field?.at === at ? field.text : undefined)

  if (phase.kind === 'find') return <form className="flex flex-col gap-4" noValidate onSubmit={event => void openCase(event)}>
    <h4 className="m-0 text-title-3 text-ink">Open a registration</h4>
    <Field label="Registration ID" htmlFor={`${idBase}-new-case`} error={errorAt('case')} errorId={`${idBase}-new-case-error`}
      hint="Shown to the person who started it." hintId={`${idBase}-new-case-hint`}>
      <Input id={`${idBase}-new-case`} value={caseId} maxLength={60} autoComplete="off" className="h-11" readOnly={busy} aria-invalid={errorAt('case') ? true : undefined}
        aria-describedby={`${idBase}-new-case-${errorAt('case') ? 'error' : 'hint'}`} onChange={event => { setCaseId(event.target.value); setField(null); setProblem('') }} />
    </Field>
    {problem ? <Alert intent="error" title="Not opened">{problem}</Alert> : null}
    <FormActions sticky={false}>
      <Button onClick={toForm}>Back</Button>
      <Button type="submit" variant="primary" aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Opening…' : 'Open'}</Button>
    </FormActions>
  </form>

  if (phase.kind === 'match') {
    const { registration, who } = phase
    // Said by the case itself from hid-system 0177 on: whoever started it never says that this is someone new.
    const mine = registration.createdByMe
    const candidates = registration.candidates ?? []
    return <div className="flex flex-col gap-4">
      <h4 id={`${idBase}-new-match`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none">They may already have a Health ID</h4>
      {mine === false ? <p className="m-0 text-[15px] text-ink-2">{[registration.fullName ?? who.name, registration.dateOfBirth ? `born ${birthDateText(registration.dateOfBirth)}` : ''].filter(Boolean).join(', ')}</p> : null}
      <p className="m-0 text-[15px] text-ink-2">Ask them their date of birth and where they registered. Pick them if they’re here.</p>
      {candidates.length ? <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {candidates.map(candidate => <li key={candidate.patientId}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 ring-1 ring-inset ring-line">
          <span className="min-w-0">
            <span className="block text-[15px] font-medium text-ink">{candidate.fullName}</span>
            <span className="block text-[13px] text-ink-3">Born {birthDateText(candidate.dateOfBirth) || 'date not known'}</span>
          </span>
          <Button aria-disabled={busy || undefined} aria-label={`This is them: ${candidate.fullName}`}
            onClick={() => void run(() => decide(registration, candidate.patientId, who), 'We couldn’t link them. Try again: nothing is made twice.')}>This is them</Button>
        </li>)}
      </ul> : <Alert intent="warning" title="Can’t show the matches">Ask the registration desk to check them.</Alert>}
      {mine === true ? <Alert intent="info" title="Someone else? Another approver must decide">
        You started this registration, so another approver here must create their Health ID. They choose “Open a registration”
        where you made this one, and type its Registration ID. At a hospital it is in Patient registration too, under All
        registrations. Then press Check again.
        <span className="mt-1 block">Registration ID: <span className="break-all">{registration.caseId}</span></span>
      </Alert> : null}
      {mine === false && candidates.length ? <Alert intent="info" title="None of these is them?">
        Check each possible match first. A new Health ID can’t be undone.</Alert> : null}
      {problem ? <Alert intent="error" title="Not done">{problem}</Alert> : null}
      <FormActions sticky={false}>
        <Button onClick={toForm}>Back</Button>
        {mine === true
          ? <Button aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={() => void run(() => checkAgain(phase), 'We couldn’t check. Try again.')}>
            {busy ? 'Checking…' : 'Check again'}</Button>
          : mine === undefined || candidates.length ? <Button aria-busy={busy || undefined} aria-disabled={busy || undefined}
            onClick={() => void run(() => decide(registration, null, who), 'We couldn’t make their Health ID. Try again: nothing is made twice.')}>
            {busy ? 'Making their Health ID…' : mine === false ? 'Create Health ID' : 'Someone new'}</Button> : null}
      </FormActions>
    </div>
  }

  if (phase.kind === 'finish') {
    const { registration, who } = phase
    const hid = registration.patient?.hid
    return <form className="flex flex-col gap-4" noValidate onSubmit={event => void finish(event, registration)}>
      <h4 id={`${idBase}-new-finish`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none [overflow-wrap:anywhere]">{hid ? `Their Health ID is ${hid}` : 'They can have a new Health ID'}</h4>
      <p className="m-0 text-[15px] text-ink-2">Type their email to send it to them.{who.email ? '' : ' If someone else started this registration, they can send it instead: they press Check again.'}</p>
      {who.name ? null : <Field label="Name" htmlFor={`${idBase}-new-finish-name`} error={errorAt('name')} errorId={`${idBase}-new-finish-name-error`}>
        <Input id={`${idBase}-new-finish-name`} value={typed.name} maxLength={200} autoComplete="off" className="h-11" readOnly={busy} aria-invalid={errorAt('name') ? true : undefined}
          aria-describedby={errorAt('name') ? `${idBase}-new-finish-name-error` : undefined} onChange={event => { setTyped(current => ({ ...current, name: event.target.value })); setField(null); setProblem('') }} />
      </Field>}
      <Field label="Email" htmlFor={`${idBase}-new-finish-email`} error={errorAt('email')} errorId={`${idBase}-new-finish-email-error`}
        hint="Their own email. Their Health ID is sent there." hintId={`${idBase}-new-finish-email-hint`}>
        <Input id={`${idBase}-new-finish-email`} type="email" inputMode="email" value={typed.email} maxLength={254} autoComplete="off" className="h-11" readOnly={busy} aria-invalid={errorAt('email') ? true : undefined}
          aria-describedby={`${idBase}-new-finish-email-${errorAt('email') ? 'error' : 'hint'}`} onChange={event => { setTyped(current => ({ ...current, email: event.target.value })); setField(null); setProblem('') }} />
      </Field>
      {problem ? <Alert intent="error" title="Health ID not sent">{problem}</Alert> : null}
      <FormActions sticky={false}>
        <Button onClick={toForm}>Back</Button>
        {hid && who.name ? <Button onClick={() => { if (!busy) onMade({ hid, name: who.name, email: null }) }}>Use {hid} without sending</Button> : null}
        <Button type="submit" variant="primary" aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Sending their Health ID…' : 'Send their Health ID'}</Button>
      </FormActions>
    </form>
  }

  if (phase.kind === 'send' && problem) {
    const { registration, who } = phase
    const hid = registration.patient?.hid
    return <div className="flex flex-col gap-4">
      <Alert intent="error" title="Health ID not sent">{problem}</Alert>
      <FormActions sticky={false}>
        {hid ? <Button onClick={() => onMade({ hid, name: who.name, email: null })}>Use {hid} without sending</Button> : null}
        <Button id={`${idBase}-new-retry`} variant="primary" aria-disabled={busy || undefined} onClick={() => void run(() => enroll(registration, who), 'We couldn’t send it. Try again.')}>Try again</Button>
      </FormActions>
    </div>
  }

  const control = (field: keyof Draft, hint = false) => ({
    id: id(field), 'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `${id(field)}-error` : hint ? `${id(field)}-hint` : undefined,
  })
  return <form className="flex flex-col gap-4" noValidate onSubmit={event => void create(event)}>
    {waiting ? <Alert intent="info" title={`${waiting.who.name || waiting.registration.fullName || 'This person'}’s registration isn’t finished`}
      action={<Button size="sm" aria-disabled={busy || undefined} onClick={() => void run(() => openWaiting(waiting), 'We couldn’t open it. Try again.')}>Go back to it</Button>}>
      It is waiting for a decision.</Alert> : null}
    <div className="grid gap-4 @md:grid-cols-2">
      <Field label="First name" htmlFor={id('firstName')} error={errors.firstName} errorId={`${id('firstName')}-error`}>
        <Input {...control('firstName')} value={draft.firstName} maxLength={100} autoComplete="off" className="h-11" readOnly={busy} onChange={event => set({ firstName: event.target.value })} />
      </Field>
      <Field label="Last name" htmlFor={id('lastName')} error={errors.lastName} errorId={`${id('lastName')}-error`}>
        <Input {...control('lastName')} value={draft.lastName} maxLength={100} autoComplete="off" className="h-11" readOnly={busy} onChange={event => set({ lastName: event.target.value })} />
      </Field>
      <Field label="Date of birth" htmlFor={id('dateOfBirth')} error={errors.dateOfBirth} errorId={`${id('dateOfBirth')}-error`}>
        <Input {...control('dateOfBirth')} type="date" max={lagosDay()} value={draft.dateOfBirth} className="h-11" readOnly={busy}
          onChange={event => set({ dateOfBirth: event.target.value })} />
      </Field>
      <Field label="Sex" htmlFor={id('gender')} optional>
        <Select id={id('gender')} value={draft.gender} className="[&>select]:h-11" onChange={event => set({ gender: event.target.value as Draft['gender'] })}>
          <option value="">Not said</option>
          {REGISTRATION_GENDERS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </Select>
      </Field>
    </div>
    {ninAsked ? <Field label="NIN" htmlFor={id('nin')} optional={!ninNeeded} error={errors.nin} errorId={`${id('nin')}-error`}
      hint="11 digits, from their NIN slip. It isn’t kept here." hintId={`${id('nin')}-hint`}>
      <Input {...control('nin', true)} type="password" inputMode="numeric" autoComplete="off" maxLength={11} value={draft.nin} className="h-11" readOnly={busy}
        onChange={event => set({ nin: event.target.value })} />
    </Field> : null}
    <Field label="Email" htmlFor={id('email')} error={errors.email} errorId={`${id('email')}-error`}
      hint="Their own email. Their Health ID is sent there." hintId={`${id('email')}-hint`}>
      <Input {...control('email', true)} type="email" inputMode="email" maxLength={254} autoComplete="off" value={draft.email} className="h-11" readOnly={busy}
        onChange={event => set({ email: event.target.value })} />
    </Field>
    {otcFallback ? <p className="m-0 text-[14px] text-ink-2">No email? For over-the-counter items, pick No details.</p> : null}
    <div className="grid gap-4 @md:grid-cols-2">
      {DESK_FIELDS.filter(field => deskFieldShown(field, draft)).map(field => {
        const hint = DESK_HINTS[field]
        const common = { ...control(field, hint !== undefined), readOnly: busy }
        return <Field key={field} label={DESK_LABELS[field]} htmlFor={id(field)} error={errors[field]} errorId={`${id(field)}-error`}
          hint={hint} hintId={`${id(field)}-hint`} className={field === 'addressLine' ? '@md:col-span-2' : undefined}>
          {field === 'stateCode' || field === 'hasExistingHealthId'
            ? <Select id={id(field)} value={draft[field]} className="[&>select]:h-11" aria-invalid={errors[field] ? true : undefined}
              aria-describedby={common['aria-describedby']}
              onChange={event => { if (!busy) set({ [field]: event.target.value } as Partial<Draft>) }}>
              <option value="">Select…</option>
              {field === 'stateCode'
                ? NIGERIA_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)
                : <><option value="yes">Yes</option><option value="no">No</option></>}
            </Select>
            : <Input {...common} type={field === 'phone' ? 'tel' : 'text'} autoComplete="off" className="h-11" value={draft[field]}
              maxLength={field === 'addressLine' ? 300 : field === 'phone' ? 32 : field === 'existingHealthId' ? 36 : 100}
              onChange={event => set({ [field]: event.target.value } as Partial<Draft>)} />}
        </Field>
      })}
    </div>
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id('consent')} className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] text-ink">
        <input id={id('consent')} type="checkbox" checked={draft.consent} className="size-5 shrink-0 accent-[var(--color-brand)]"
          aria-invalid={errors.consent ? true : undefined} aria-describedby={errors.consent ? `${id('consent')}-error` : undefined}
          onChange={event => { if (!busy) set({ consent: event.target.checked }) }} />
        They agree to get a Health ID
      </label>
      {errors.consent ? <p id={`${id('consent')}-error`} className="m-0 text-xs font-medium text-danger-ink">{errors.consent}</p> : null}
    </div>
    {problem ? <Alert intent="error" title="No Health ID yet">{problem}</Alert> : null}
    <FormActions sticky={false}>
      <Button type="submit" variant="primary" size="lg" icon={UserPlus} aria-busy={busy || undefined} aria-disabled={busy || undefined}>
        {busy ? (phase.kind === 'send' ? 'Sending their Health ID…' : 'Making their Health ID…') : 'Create Health ID'}</Button>
      <Button size="lg" aria-disabled={busy || undefined} onClick={() => { if (busy) return; setProblem(''); setField(null); setPhase({ kind: 'find' }); focus(`${idBase}-new-case`) }}>Open a registration</Button>
    </FormActions>
  </form>
}

/** The new Health ID, large, where it was sent, and a slip to print for them. */
export function MadeHealthIdPanel({ idBase, made }: { readonly idBase: string; readonly made: MadeHealthId }) {
  const { facility } = useDeptAccess()
  return <div className="flex flex-col gap-4">
    <div className="flex flex-col items-start gap-2 rounded-xl bg-success-soft/60 px-5 py-4 ring-1 ring-inset ring-line">
      <p id={`${idBase}-made`} tabIndex={-1} className="m-0 inline-flex items-center gap-2 text-[15px] font-medium text-ink outline-none">
        <CircleCheck className="size-5 text-success-ink" aria-hidden />Health ID made for {made.name}</p>
      <p className="m-0 text-[32px] leading-tight font-semibold tracking-[.06em] text-ink tabular [overflow-wrap:anywhere]">{made.hid}</p>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{made.email
        ? <>Sent to {made.email}. They can sign in and see their records.</>
        : <>Not sent. Give them the slip: they can ask the registration desk to set up sign-in.</>}</p>
      <Button icon={Printer} onClick={event => printReceipt(event.currentTarget, 'health-id')}>Print slip</Button>
    </div>
    <section data-receipt-print="health-id" aria-hidden="true" className="hidden print:block">
      <div className="flex flex-col gap-2 p-4 text-black">
        <PrintHeader facility={facility?.name} stacked />
        <p className="m-0 text-[14px]">Health ID for</p>
        <p className="m-0 text-[18px] font-semibold">{made.name}</p>
        <p className="m-0 text-[26px] font-semibold tracking-[.06em]">{made.hid}</p>
        <p className="m-0 text-[13px]">{made.email
          ? `To sign in: open the email sent to ${made.email}, set a password, then sign in to Health ID with that email.`
          : 'To sign in: ask at the registration desk to set up your account.'}</p>
        <p className="m-0 text-[13px]">Show this Health ID at any facility so they can see your records.</p>
      </div>
    </section>
  </div>
}

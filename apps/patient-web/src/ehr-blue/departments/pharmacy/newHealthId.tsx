import { HidApiError } from '@hid/http'
import { lagosDay } from '@hid/ui/display'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CircleCheck, Printer, UserPlus } from 'lucide-react'
import { FormActions } from '../../../kasuwa/parts'
import { Alert, Button, Field, Input, Select } from '../../../kasuwa/ui'
import { staffApi, type RegistrationCapabilities, type RegistrationCase, type ResolveNinInput } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import {
  afterRefusedDecision, REGISTRATION_ALREADY_DECIDED, REGISTRATION_COMPLETED, REGISTRATION_GENDERS, REGISTRATION_UNDECIDED, registrationErrorText,
  useCommandKey,
} from '../../../staff/registrationFlow'
import { useDeptAccess } from '../parts/access'
import { birthDateText } from '../parts/format'
import { PrintHeader } from '../../frame/PrintHeader'
import { DESK_FIELDS, DESK_HINTS, DESK_LABELS, deskFieldShown, deskProblems, deskValues, emptyDeskForm, type DeskForm } from '../../collected/deskFields'
import { NIGERIA_STATES } from '../../collected/places'
import { ENROLL_WITHOUT_NIN } from '../registration/registrationText'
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
 * One rule for every way to a Health ID here, in settle() and give(): only what staff chose here just now is sent unasked, and it
 * goes on the sale or the request unasked only for the one person this form was started for. Whatever else is found (someone
 * else's decision, a registration opened by its ID) is shown, with nothing sent, and staff are asked whether the sale or the
 * request is theirs: nothing takes a Health ID off it again.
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
/** How another approver gets to "Open a registration", from where this form is. */
const WHERE = {
  pharmacy: 'In Sales & receipts they open any sale with no Health ID, choose “Give them a Health ID”, then “Open a registration”.',
  lab: 'After any new request with no Health ID they choose “Make a Health ID”, then “Open a registration”.',
} as const
/** Refused, with nothing new to show. Never "refresh the page": that would lose this form, and the sale or the request. */
const NOT_DONE = 'This couldn’t be done. Someone may have changed it, or they may already have a Health ID. Try again.'
/** A Health ID Identity won't send (409): sending it to this email again can't work. `made`: decided here just now, so never sent. */
const NOT_SENT = {
  made: 'Nothing was sent. There may already be an account for this email, or for them. To type another email, press Back.',
  again: 'Nothing was sent now. It has already been sent, or there is already an account for them or for this email. To type another email, press Back.',
} as const
/** The ways to a Health ID that staff didn't choose here just now (Found). */
const FOUND = {
  decided: { said: REGISTRATION_ALREADY_DECIDED, why: 'Their registration had already been decided' },
  /** The NIN check itself found them. */
  existing: { said: 'They already have a Health ID. It is shown here, and nothing was sent.', why: 'They already had a Health ID' },
} as const
const CASE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/** Whose case it is, and where their Health ID goes; '' where a case opened by its ID doesn't say. `here`: started in this form. */
interface Who { readonly name: string; readonly email: string; readonly here: boolean }
interface Case { readonly registration: RegistrationCase; readonly who: Who }
/**
 * A Health ID that staff didn't choose here just now: what is `said` over it, `why` nothing is added yet, and how it `differs`
 * from what they chose ('' where it doesn't, or they chose nothing).
 */
interface Found { readonly said: string; readonly why: string; readonly differs: string }
/** Their Health ID, made or about to be. `found`: null only for what staff chose here just now. `maybe`: it may have been sent. */
interface Outcome extends Case { readonly found: Found | null; readonly maybe: boolean }
type Phase =
  | { kind: 'form' }
  /** Opening a case by its Registration ID. */
  | { kind: 'find' }
  | { kind: 'match' } & Case
  /** Shown, and sent only when staff press it. */
  | { kind: 'finish' } & Outcome
  /** Being sent, or not sent (`problem`): `again`, whether trying again can work. */
  | { kind: 'send'; again: boolean } & Outcome
  /** Whether the sale or the request is theirs is asked, and `why`. */
  | { kind: 'made'; made: MadeHealthId; why: string }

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

/** Whose Health ID was decided on, where that isn't what staff chose here (`chosen`: the match, or null for someone new); else ''. */
function differsFrom(shown: RegistrationCase, chosen: string | null, now: RegistrationCase): string {
  const person = (patientId?: string | null) => {
    const match = shown.candidates?.find(candidate => candidate.patientId === patientId)
    return match ? [match.fullName, match.dateOfBirth ? `born ${birthDateText(match.dateOfBirth)}` : ''].filter(Boolean).join(', ') : ''
  }
  const isNew = now.status === 'approved_new_identity'
  if (chosen === null ? isNew : !isNew && now.patient?.patientId === chosen) return ''
  const whose = person(now.patient?.patientId)
  if (chosen === null) return `This is not a new Health ID. It is for ${whose ? `${whose},` : 'someone'} who already had one.`
  if (isNew) return `This is a new Health ID, not the one you chose. You chose ${person(chosen)}.`
  return `This is another person’s Health ID, not the one you chose.${whose ? ` It is for ${whose}.` : ''} You chose ${person(chosen)}.`
}

const without = (waiting: readonly Case[], caseId: string) => waiting.filter(item => item.registration.caseId !== caseId)

/** `onMade` puts their Health ID on `subject`, the sale or the request on screen, as staff know it ("Ada Example · Bill B-000600"). */
export function NewHealthIdForm({ idBase, facilityId, place, subject, otcFallback, onMade }: {
  readonly idBase: string; readonly facilityId: string; readonly place: 'pharmacy' | 'lab'; readonly subject: string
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
  /** The cases started here and left waiting for another approver: their NINs can't be started again, so the way back stays. */
  const [waiting, setWaiting] = useState<readonly Case[]>([])
  /** Every registration started here: the sale or the request can be for only one of them. */
  const started = useRef(new Set<string>())
  const [caseId, setCaseId] = useState('')
  const [typed, setTyped] = useState({ name: '', email: '' })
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

  const set = (patch: Partial<Draft>) => { setDraft(current => ({ ...current, ...patch })); setErrors({}); setProblem('') }
  const name = `${draft.firstName.trim()} ${draft.lastName.trim()}`
  const email = draft.email.trim().toLowerCase()
  /** Where the form starts, or "Open a registration" while NIN checks are off. */
  const start = [id('firstName'), `${idBase}-new-open`]

  /**
   * The rule for the sale or the request. Their Health ID goes on it unasked only where staff chose it here just now, for the
   * one person this form was started for. In every other case nothing is added until they say that it is theirs.
   */
  function give(made: MadeHealthId, { who, found }: Outcome) {
    if (who.here && !found && started.current.size === 1) { onMade(made); return }
    const why = !who.here ? 'You opened their registration by its Registration ID' : found ? found.why : 'More than one registration was started here'
    setPhase({ kind: 'made', made, why: [`${why}, so nothing has been added yet.`, found?.differs].filter(Boolean).join(' ') })
    focus(`${idBase}-made`)
  }

  /**
   * The rule for the email. Their Health ID is sent unasked only where staff chose it here just now, and to an email they gave.
   * In every other case it is shown, and sent when they press it. Never without a checked NIN: Identity refuses it.
   */
  async function settle(registration: RegistrationCase, who: Who, found: Found | null) {
    setWaiting(current => without(current, registration.caseId))
    const outcome = { registration, who, found, maybe: found !== null }
    if (!found && who.name && who.email && registration.identityEvidence !== 'none') await enroll(outcome)
    else ask(outcome)
  }
  function ask(outcome: Outcome) {
    setTyped(outcome.who); setPhase({ ...outcome, kind: 'finish' }); focus(`${idBase}-new-finish`)
  }

  /** The last step: sends their Health ID to their email. */
  async function enroll(outcome: Outcome) {
    const { registration, who } = outcome
    setPhase({ ...outcome, kind: 'send', again: true }); focus(`${idBase}-new-sending`)
    const key = enrollKey.forInput(JSON.stringify([facilityId, registration.caseId, registration.version, who.email]))
    try {
      const result = await staffApi.enrollRegistration(facilityId, registration, who.email, REASON[place], key)
      give({ hid: result.hid, name: who.name, email: who.email }, outcome)
    } catch (caught) {
      const status = caught instanceof HidApiError ? caught.status : 0
      const refused = status >= 400 && status < 500 && status !== 408
      // One not started here may have been sent by whoever started it, since it was decided here.
      const maybe = outcome.maybe || !refused || (status === 409 && !who.here)
      setPhase({ ...outcome, kind: 'send', again: status !== 409, maybe })
      setProblem(registrationErrorText(caught, 'Their Health ID was made, but we couldn’t send it. They may already have an account.', { 409: NOT_SENT[maybe ? 'again' : 'made'], 412: NOT_DONE }))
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
      // Or it has been decided already: what was decided is shown, and nothing is sent or added.
      const { found, text } = await afterRefusedDecision(facilityId, registration, patientId === null ? 'approve' : 'link', caught, 'Try again to see them.')
      if (found && !REGISTRATION_UNDECIDED.has(found.status)) { await follow(found, who, differsFrom(registration, patientId, found)); return }
      if (found?.status === 'review_required') compare(found, who)
      if (text === null) throw caught
      setProblem(text)
      return
    }
    const differs = differsFrom(registration, patientId, decided)
    // A decision on a registration without a NIN doesn't answer everything the case says.
    await settle({ ...registration, ...decided }, who, differs ? { ...FOUND.decided, differs } : null)
  }

  /** Who they may be: compared with the possible matches the case lists. */
  function compare(registration: RegistrationCase, who: Who) {
    setPhase({ kind: 'match', registration, who }); focus(`${idBase}-new-match`)
    if (who.here) setWaiting(current => [...without(current, registration.caseId), { registration, who }])
  }

  /** What this case says now, shown: nothing is decided, sent or added by reading it. `differs`: from what staff chose (Found). */
  async function follow(registration: RegistrationCase, who: Who, differs = '') {
    if (registration.status === 'review_required') compare(registration, who)
    else if (REGISTRATION_COMPLETED.has(registration.status)) await settle(registration, who, { differs, ...(registration.status === 'resolved_existing_identity' ? FOUND.existing : FOUND.decided) })
    else if (registration.status !== 'pending_new_identity_approval') {
      // Turned down: nothing is left to do on it here.
      setWaiting(current => without(current, registration.caseId))
      if (phase.kind !== 'find') { setPhase({ kind: 'form' }); focus(start, true) }
      setProblem('Health ID can’t make one for them. Send them to the registration desk.')
    } else ask({ registration, who, found: null, maybe: false })
  }

  async function run(work: () => Promise<void>, fallback: string, statuses?: Readonly<Partial<Record<number, string>>>) {
    if (busy) return
    setBusy(true); setProblem('')
    try { await work() } catch (caught) { setProblem(registrationErrorText(caught, fallback, { 409: NOT_DONE, 412: NOT_DONE, ...statuses })) } finally { setBusy(false) }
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
      started.current.add(opened.caseId)
      // The resolve answer may leave out the matches: the case itself has them.
      const registration = await staffApi.registrationCase(facilityId, opened.caseId).catch(() => opened)
      const who = { name, email, here: true }
      // Nobody matches: a new Health ID, as staff asked for.
      if (registration.status === 'pending_new_identity_approval') await decide(registration, null, who)
      else await follow(registration, who)
    }, 'We couldn’t make their Health ID. Check the details and try again: nothing is made twice.')
  }

  /** "Check again": shows the Health ID once another approver has decided. */
  async function checkAgain({ registration: { caseId: id }, who }: Case) {
    const registration = await staffApi.registrationCase(facilityId, id)
    await follow(registration, who)
    if (registration.status === 'review_required') setProblem('Nobody has decided yet.')
  }
  /** Back to a case left waiting. Their email may have been put right on the form since. */
  async function openWaiting({ registration: { caseId: id }, who }: Case) {
    await follow(await staffApi.registrationCase(facilityId, id), { ...who, email: name === who.name && EMAIL.test(email) ? email : who.email })
  }
  async function openCase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const asked = caseId.trim()
    if (!CASE_ID.test(asked)) { setField({ at: 'case', text: 'Type the Registration ID as it was shown.' }); focus(`${idBase}-new-case`); return }
    await run(async () => {
      const registration = await staffApi.registrationCase(facilityId, asked)
      await follow(registration, waiting.find(item => item.registration.caseId === registration.caseId)?.who
        ?? { name: registration.fullName ?? '', email: '', here: false })
    }, 'We couldn’t open that registration. Check the Registration ID and try again.',
    { 404: 'No registration here has that Registration ID. Check it and try again.' })
  }
  /** "Send their Health ID", or `send` false: shown and used without sending it. */
  async function finish(outcome: Outcome, send: boolean) {
    if (busy) return
    const { registration } = outcome
    const who = { ...outcome.who, name: typed.name.trim(), email: typed.email.trim().toLowerCase() }
    const at = !who.name ? 'name' : !send || EMAIL.test(who.email) ? null : 'email'
    if (at) { setField({ at, text: at === 'name' ? 'Type their name.' : 'Type an email like ada@example.com.' }); focus(`${idBase}-new-finish-${at}`); return }
    const hid = registration.patient?.hid
    if (send) await run(() => REGISTRATION_COMPLETED.has(registration.status) ? enroll({ ...outcome, who }) : decide(registration, null, who), 'We couldn’t send it. Try again.')
    else if (hid) give({ hid, name: who.name, email: null, sent: registration.identityEvidence === 'none' ? 'no-nin' : outcome.maybe ? 'maybe-sent' : undefined }, { ...outcome, who })
  }
  const toForm = () => { if (busy) return; setProblem(''); setField(null); setPhase({ kind: 'form' }); focus(start) }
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
        You started this registration, so another approver here must create their Health ID. {WHERE[place]} At a hospital they
        can open it in Patient registration too, under All registrations. Then press Check again.
        <span className="mt-1 block">Write down the Registration ID. They need it to open this registration, and so do you if you leave this page.</span>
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
    const { registration, who, found } = phase
    const hid = registration.patient?.hid
    // A registration made without a NIN gets no account, so nothing is sent (hid-system 0032).
    const sends = registration.identityEvidence !== 'none'
    return <form className="flex flex-col gap-4" noValidate onSubmit={event => { event.preventDefault(); void finish(phase, sends) }}>
      <h4 id={`${idBase}-new-finish`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none [overflow-wrap:anywhere]">{hid ? `Their Health ID is ${hid}` : 'They can have a new Health ID'}</h4>
      {who.name ? <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">For {who.name}</p> : null}
      {found ? <p className="m-0 text-[15px] text-ink-2">{found.said}</p> : null}
      {found?.differs ? <p className="m-0 text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{found.differs}</p> : null}
      <p className="m-0 text-[15px] text-ink-2">{!sends ? ENROLL_WITHOUT_NIN : !hid ? 'Type their email. Sending also creates their Health ID.'
        : `${who.email ? 'Check their email, then send it to them.' : 'Type their email to send it to them.'}${who.here ? '' : ' If someone else started this registration, they can send it instead.'}`}</p>
      {who.name ? null : <Field label="Name" htmlFor={`${idBase}-new-finish-name`} error={errorAt('name')} errorId={`${idBase}-new-finish-name-error`}>
        <Input id={`${idBase}-new-finish-name`} value={typed.name} maxLength={200} autoComplete="off" className="h-11" readOnly={busy} aria-invalid={errorAt('name') ? true : undefined}
          aria-describedby={errorAt('name') ? `${idBase}-new-finish-name-error` : undefined} onChange={event => { setTyped(current => ({ ...current, name: event.target.value })); setField(null); setProblem('') }} />
      </Field>}
      {sends ? <Field label="Email" htmlFor={`${idBase}-new-finish-email`} error={errorAt('email')} errorId={`${idBase}-new-finish-email-error`}
        hint="Their own email. Their Health ID is sent there." hintId={`${idBase}-new-finish-email-hint`}>
        <Input id={`${idBase}-new-finish-email`} type="email" inputMode="email" value={typed.email} maxLength={254} autoComplete="off" className="h-11" readOnly={busy} aria-invalid={errorAt('email') ? true : undefined}
          aria-describedby={`${idBase}-new-finish-email-${errorAt('email') ? 'error' : 'hint'}`} onChange={event => { setTyped(current => ({ ...current, email: event.target.value })); setField(null); setProblem('') }} />
      </Field> : null}
      {problem ? <Alert intent="error" title="Health ID not sent">{problem}</Alert> : null}
      <FormActions sticky={false}>
        <Button onClick={toForm}>Back</Button>
        {hid && sends ? <Button onClick={() => void finish(phase, false)}>Use {hid} without sending</Button> : null}
        <Button type="submit" variant="primary" aria-busy={busy || undefined} aria-disabled={busy || undefined}>
          {!sends ? `Use ${hid}` : busy ? 'Sending their Health ID…' : 'Send their Health ID'}</Button>
      </FormActions>
    </form>
  }

  if (phase.kind === 'send') {
    // The form it was sent from gives way to this, with the focus: nobody is left on an empty form, or told nothing.
    if (!problem) return <p id={`${idBase}-new-sending`} tabIndex={-1} role="status" className="m-0 text-[15px] text-ink-2 outline-none">Sending their Health ID…</p>
    const { registration, who, again, maybe } = phase
    const hid = registration.patient?.hid
    const use = hid ? <Button id={again ? undefined : `${idBase}-new-retry`} variant={again ? undefined : 'primary'}
      onClick={() => give({ hid, name: who.name, email: null, sent: maybe ? 'maybe-sent' : !again && registration.status !== 'approved_new_identity' ? 'has-account' : undefined }, phase)}>Use {hid} without sending</Button> : null
    return <div className="flex flex-col gap-4">
      <Alert intent={maybe && !again ? 'info' : 'error'} title={!maybe ? 'Health ID not sent' : again ? 'Their Health ID may not have been sent' : 'Their Health ID is made'}>{problem}</Alert>
      <FormActions sticky={false}>
        {again ? null : <Button onClick={() => { setProblem(''); ask(phase) }}>Back</Button>}
        {use}
        {again ? <Button id={`${idBase}-new-retry`} variant="primary" aria-disabled={busy || undefined} onClick={() => void run(() => enroll(phase), 'We couldn’t send it. Try again.')}>Try again</Button> : null}
      </FormActions>
    </div>
  }

  if (phase.kind === 'made') {
    const { made, why } = phase
    const work = place === 'pharmacy' ? 'sale' : 'request'
    return <div className="flex flex-col gap-4">
      <MadeHealthIdPanel idBase={idBase} made={made} />
      <h4 className="m-0 text-title-3 text-ink [overflow-wrap:anywhere]">Is this {work} for {made.name}?</h4>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">This {work}: <span className="font-medium text-ink">{subject}</span></p>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{why} Adding this {work} to their Health ID can’t be undone.</p>
      {/* Neither is the lesser choice: most often the approver's own customer or patient is someone else. */}
      <FormActions sticky={false}>
        <Button onClick={toForm}>No, leave this {work} as it is</Button>
        <Button onClick={() => onMade(made)}>Yes, add this {work} to {made.hid}</Button>
      </FormActions>
    </div>
  }

  const left = waiting.map(item => {
    const person = item.who.name || item.registration.fullName || 'This person'
    return <Alert key={item.registration.caseId} intent="info" title={`${person}’s registration isn’t finished`}
      action={<Button size="sm" aria-label={`Go back to it: ${person}`} aria-disabled={busy || undefined} onClick={() => void run(() => openWaiting(item), 'We couldn’t open it. Try again.')}>Go back to it</Button>}>
      It is waiting for a decision.</Alert>
  })
  const notMade = problem ? <Alert intent="error" title="No Health ID yet">{problem}</Alert> : null
  const openOne = <Button id={`${idBase}-new-open`} size="lg" aria-disabled={busy || undefined} onClick={() => { if (busy) return; setProblem(''); setField(null); setPhase({ kind: 'find' }); focus(`${idBase}-new-case`) }}>Open a registration</Button>
  // Deciding needs no NIN check, only starting does.
  if (!caps.nin.enabled) return <div className="flex flex-col gap-4">
    {left}
    <Alert intent="warning" title="New Health IDs are paused"
      action={<Button size="sm" onClick={() => { setCaps(null); setCapsRound(round => round + 1) }}>Check again</Button>}>
      NIN checks are off at this facility, so new Health IDs can’t be made here.
      <span className="mt-1 block">You can still open a registration that was already started.</span></Alert>
    {notMade}
    <FormActions sticky={false}>{openOne}</FormActions>
  </div>

  const control = (field: keyof Draft, hint = false) => ({
    id: id(field), 'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `${id(field)}-error` : hint ? `${id(field)}-hint` : undefined,
  })
  return <form className="flex flex-col gap-4" noValidate onSubmit={event => void create(event)}>
    {left}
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
    {notMade}
    <FormActions sticky={false}>
      <Button type="submit" variant="primary" size="lg" icon={UserPlus} aria-busy={busy || undefined} aria-disabled={busy || undefined}>
        {busy ? 'Making their Health ID…' : 'Create Health ID'}</Button>
      {openOne}
    </FormActions>
  </form>
}

/** With no email here: what is known of its sending, on the screen and on their slip. */
const UNSENT = {
  no: { shown: 'Not sent. Give them the slip: they can ask the registration desk to set up sign-in.', slip: 'To sign in: ask at the registration desk to set up your account.' },
  'maybe-sent': { shown: 'It may have been sent to their email already. If they can’t sign in, they can ask the registration desk.',
    slip: 'To sign in: use the email Health ID sent you. If you have none, ask at the registration desk.' },
  'has-account': { shown: 'Not sent. They may already have an account. If they can’t sign in, they can ask the registration desk.',
    slip: 'To sign in: use the email you signed up with. If you can’t, ask at the registration desk.' },
  'no-nin': { shown: ENROLL_WITHOUT_NIN, slip: null },
} as const

/** Their Health ID, new or the one they had, large, where it was sent, and a slip to print for them. */
export function MadeHealthIdPanel({ idBase, made }: { readonly idBase: string; readonly made: MadeHealthId }) {
  const { facility } = useDeptAccess()
  const unsent = UNSENT[made.sent ?? 'no']
  return <div className="flex flex-col gap-4">
    <div className="flex flex-col items-start gap-2 rounded-xl bg-success-soft/60 px-5 py-4 ring-1 ring-inset ring-line">
      <p id={`${idBase}-made`} tabIndex={-1} className="m-0 inline-flex items-center gap-2 text-[15px] font-medium text-ink outline-none">
        <CircleCheck className="size-5 text-success-ink" aria-hidden />Health ID for {made.name}</p>
      <p className="m-0 text-[32px] leading-tight font-semibold tracking-[.06em] text-ink tabular [overflow-wrap:anywhere]">{made.hid}</p>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{made.email
        ? <>Sent to {made.email}. They can sign in and see their records.</>
        : unsent.shown}</p>
      <Button icon={Printer} onClick={event => printReceipt(event.currentTarget, 'health-id')}>Print slip</Button>
    </div>
    <section data-receipt-print="health-id" aria-hidden="true" className="hidden print:block">
      <div className="flex flex-col gap-2 p-4 text-black">
        <PrintHeader facility={facility?.name} stacked />
        <p className="m-0 text-[14px]">Health ID for</p>
        <p className="m-0 text-[18px] font-semibold">{made.name}</p>
        <p className="m-0 text-[26px] font-semibold tracking-[.06em]">{made.hid}</p>
        {made.email || unsent.slip ? <p className="m-0 text-[13px]">{made.email
          ? `To sign in: open the email sent to ${made.email}, set a password, then sign in to Health ID with that email.` : unsent.slip}</p> : null}
        <p className="m-0 text-[13px]">Show this Health ID at any facility so they can see your records.</p>
      </div>
    </section>
  </div>
}

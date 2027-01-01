import { HidApiError } from '@hid/http'
import { ageInYears, lagosDay } from '@hid/ui/display'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type FormEvent } from 'react'
import { CircleCheck, Copy, Printer, UserPlus } from 'lucide-react'
import { ConfirmSheet, FormActions } from '../../../kasuwa/parts'
import { Alert, Button, Field, Input, Select, Textarea } from '../../../kasuwa/ui'
import { staffApi, type RegistrationCapabilities, type RegistrationCase, type RegistrationCaseListItem, type ResolveNinInput } from '../../../staff/api'
import { CloseRegistration } from '../../../staff/CloseRegistration'
import { useFocusById } from '../../../staff/focus'
import {
  afterRefusedDecision, AS_ON_THEIR_HEALTH_ID, canBeLinked, CLOSE_UNKNOWN, isNinTaken, matchesHidden, ninTakenText, NO_LONGER_ACTIVE, NOBODY_TO_LINK, registeredAs, REGISTRATION_ALREADY_DECIDED,
  REGISTRATION_COMPLETED, REGISTRATION_GENDERS, REGISTRATION_UNDECIDED, registrationErrorText, useCommandKey, waitingText,
} from '../../../staff/registrationFlow'
import { useDeptAccess } from '../parts/access'
import { useAnswers } from '../parts/answers'
import { useAfterPress } from '../../clinical/parts/afterPress'
import { useAskBeforeLeaving } from '../parts/askBeforeLeaving'
import { birthDateText } from '../parts/format'
import { PrintHeader } from '../../frame/PrintHeader'
import { DESK_FIELDS, DESK_HINTS, DESK_LABELS, deskFieldShown, deskProblems, deskValues, emptyDeskForm, type DeskForm } from '../../collected/deskFields'
import { NIGERIA_STATES } from '../../collected/places'
import { ENROLL_WITHOUT_NIN, LINK_REASON_LABEL } from '../registration/registrationText'
import { OwnRegistrations, readOwnUnfinished, startedOn } from './ownRegistrations'
import type { MadeHealthId } from './walkIn'
import '../commerce/commerce.css'
import { useNotPrinted } from '../../../print/notPrinted'
import { printReceipt } from '../../../print/printPaper'

/*
 * A walk-in with no Health ID gets a real one (POINT_OF_CARE_SPEC §4), made through the facility registration the
 * Registration page uses: the NIN check (`nin/resolve`) opens a case; no match → approve a new Health ID; a possible
 * match → staff say "This is them" (link); then `enroll` sends it to their email. That it is someone new is for an approver
 * who did not start the case to say (hid-system 0177): they open it here by its Registration ID, as a pharmacy or a lab of
 * its own has no other page for it. It then says whose it is as it was registered, and where that can't be read it doesn't open:
 * a name is never typed for one. Whoever links or creates past a possible match writes why. Opening a case can itself find a possible match (0177), and so can deciding it: then it
 * is read again and they are shown first. An Identity before 0177 doesn't say who started it, and takes nobody past a match for
 * one with a NIN: only the link is offered then. One that isn't finished is found again: "Open a registration" lists the ones this
 * member started (ownRegistrations.tsx), and after a Create that got no answer, or one already started for that NIN, one of this
 * name and date of birth is offered. Two people can share both: only a NIN typed here says that it is theirs (offerOwn()).
 * Two rules for every way to a Health ID here, settle() for the email and give() for the sale or the request. Only the straight
 * way does either by itself: Create, and then what staff choose on the screen it opened, with nothing in between. Every way back
 * to a registration goes through comeBack(): it is then shown, whose it is and its email with it, and sent when staff press it;
 * and they are asked whether the sale or the request is theirs, as they also are once this form was used for more than one
 * person, or where the name or the age on it isn't that person's. Nothing takes a Health ID off it again.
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

const WHY_REFUSED = 'Write why, in 8 to 500 characters.'
/** How another approver gets to "Open a registration", from where this form is. */
const WHERE = {
  pharmacy: 'In Sales & receipts they open any sale with no Health ID, choose “Give them a Health ID”, then “Open a registration”.',
  lab: 'After any new request with no Health ID they choose “Make a Health ID”, then “Open a registration”.',
} as const
/** Refused, with nothing new to show. Never "refresh the page": that would lose this form, and the sale or the request. */
const NOT_DONE = 'This couldn’t be done. Someone may have changed it, or they may already have a Health ID. Try again.'
/** A Health ID Identity won't send (409): sending it to this email again can't work. `made`: decided here just now, so never sent. */
const NOT_SENT = {
  made: 'Nothing was sent. There may already be an account for this email, or for them, or the registration has changed. Press Back to type another email, or to open the registration again.',
  again: 'Nothing was sent now. It has already been sent, there is already an account for them or for this email, or the registration has changed. Press Back to type another email, or to open the registration again.',
} as const
/** An email Identity doesn't take (400, 422): the same one can't work either. */
const BAD_EMAIL = 'Nothing was sent now. This email wasn’t accepted. Press Back to check it, or to type another.'
/** Without a name nothing is offered: staff must see whose a registration is before they link, create or send. */
const NOT_NAMED = 'We couldn’t see whose registration this is, so nothing can be done with it here. Try again. If it still doesn’t open, ask the person who started it.'
/** The ways to a Health ID that staff didn't choose here just now (Found). */
const FOUND = {
  decided: { said: REGISTRATION_ALREADY_DECIDED, why: 'Their registration had already been decided' },
  /** The NIN check itself found them. */
  existing: { said: 'They already have a Health ID. It is shown here, and nothing was sent now.', why: 'They already had a Health ID' },
} as const
const CASE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/** How staff came back to a registration, as said when they are asked. */
const BACK = {
  waiting: 'You went back to their registration',
  checked: 'You pressed Check again for their registration',
  opened: 'You opened their registration by its Registration ID',
  listed: 'You opened their registration from the ones you started',
} as const

/**
 * Whose case it is: as typed, where it was started in this form, else as it was registered. `email`: where their Health ID goes,
 * '' where that isn't known. `person`: all that was typed of them, where it was started in this form, else ''.
 */
interface Who { readonly name: string; readonly born: string; readonly email: string; readonly person: string }
const NOBODY: Who = { name: '', born: '', email: '', person: '' }
/**
 * `back`: how staff came back to it (BACK), or '' on the straight way: from Create, with nothing in between. `at`: when it was
 * started, where that is known, as two people can share a name and a date of birth. `mine`: a list says that this member started it.
 */
interface Case { readonly registration: RegistrationCase; readonly who: Who; readonly back: string; readonly at?: string; readonly mine?: boolean }
/**
 * One started in this form. While it is `open` the form keeps a way back to it: typing them again may not find it, as the NIN is
 * taken by then, maybe by a Health ID with another name on it. `sent`: from this form, for good. `closed`: nothing is left to do
 * on it, or typing them again finds it.
 */
interface Started extends Case { readonly state: 'open' | 'sent' | 'closed' }
/**
 * What is said after a Create of the registrations with that name and date of birth: `one` to go back to, `theirs` where the same
 * NIN was typed for it here, or that there are `several`; and those started here with another NIN, which are somebody else's.
 */
interface Offer { readonly one?: RegistrationCaseListItem; readonly theirs?: boolean; readonly several?: boolean; readonly others: readonly string[] }
/** The reason recorded where staff don't write one. For one that wasn't typed here it never says that they asked for it here. */
function reasonFor(place: keyof typeof REASON, { who, back }: Case, step: 'new' | 'send'): string {
  if (who.person) return REASON[place]
  const how = `At the ${place}: ${back === BACK.opened ? 'opened by its Registration ID' : 'opened again by the member who started it'}`
  return step === 'new' ? `${how}. It listed no possible match.` : `${how}, to send them their Health ID.`
}
interface Person { readonly name: string; readonly born: string }
/**
 * How it `differs` from what staff chose, or from the person registered: the approver is asked first then. '' where it doesn't.
 * `owner`: whose Health ID it is, where that isn't the person who was registered; null where it is another than staff chose and
 * nobody can see whose. `hidden`: linked to one that already existed, and nobody can see here whose. `byNobody`: no approver
 * decided it, so there is none to ask: the NIN check found them, after their registration was closed.
 */
interface Differs { readonly differs: string; readonly owner?: Person | null; readonly hidden?: boolean; readonly byNobody?: boolean }
/** A Health ID that staff didn't choose here just now: what is `said` over it, and `why` nothing is added yet. */
interface Found extends Differs { readonly said: string; readonly why: string; /** An earlier registration of theirs couldn't be read. */ readonly unsure?: boolean }
/** Whose Health ID it is: the person registered, or the one a colleague linked them to instead; null where nobody can see whose. */
const ownerOf = ({ who, found }: Outcome): Person | null => (found?.owner === undefined ? who : found.owner)
/** Their Health ID, made or about to be. `found`: null only for what staff chose here just now. `maybe`: it may have been sent. */
interface Outcome extends Case { readonly found: Found | null; readonly maybe: boolean }
type Phase =
  | { kind: 'form' }
  /** Opening a case by its Registration ID. */
  | { kind: 'find' }
  | { kind: 'match' } & Case
  /** Shown, and sent only when staff press it. */
  | { kind: 'finish' } & Outcome
  /** Being sent, or not sent (`problem`): `again`, whether trying again can work; `taken`, refused as there may be an account. */
  | { kind: 'send'; again: boolean; taken?: boolean } & Outcome
  /** Whether the sale or the request is theirs is asked, and `why`. */
  | { kind: 'made'; made: MadeHealthId; born: string; why: string; caseId: string; who: Who; /** When it was started. */ started: string }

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

/** "Ada Example, born 2 Jan 1990", as far as it is known: two people here can have the same name. */
const whose = (name: string, born: string | null | undefined) => [name, born ? `born ${birthDateText(born)}` : ''].filter(Boolean).join(', ')

const wordsOf = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
/** Who the sale or the request on screen is for, as it says: a sale can be without a name, and only a request has an age. */
export interface SubjectPerson { readonly name?: string | null; readonly ageYears?: number | null }
/** What bills say where nobody gave a name. */
const NO_NAME: ReadonlySet<string> = new Set(['counter sale', 'walk-in'])
/** The same name, however it is written. */
const sameName = (one: string, other: string) => wordsOf(one).join(' ') === wordsOf(other).join(' ')
/** Whether two registrations are of one person: by the NIN where both were typed here, else by the name and the date of birth. */
function samePerson(one: Who, other: Who): boolean {
  const ninOf = ({ person }: Who) => (person ? (JSON.parse(person) as string[])[3] : undefined)
  return one.person && other.person ? ninOf(one) === ninOf(other) : one.born !== '' && one.born === other.born && sameName(one.name, other.name)
}
const alike = (one: Person, other: Person) => one.born === other.born && sameName(one.name, other.name)
/** Whether both were typed here, with one NIN. Of one that wasn't typed here a name and a date of birth are all there is, and two people can share both. */
const sameNin = (one: Who, other: Who) => one.person !== '' && other.person !== '' && samePerson(one, other)
/** What this form knows of a registration: the possible matches it showed, as a decided one doesn't list them, and whom staff here chose (null: someone new). */
interface Seen { readonly who: Who; readonly matches: NonNullable<RegistrationCase['candidates']>; readonly chosen?: { readonly patientId: string | null }; readonly noNin: boolean; /** Closed or turned down. */ readonly over?: boolean }
/** Who the form is about, as typed: '' for a name or a NIN that isn't whole yet. `latest`: the whole NIN that was on it last. */
function identityOf({ firstName, lastName, dateOfBirth, nin }: Draft) {
  const typed = nin.replace(/\s/g, ''), whole = /^\d{11}$/.test(typed) ? typed : ''
  return { name: firstName.trim() && lastName.trim() ? `${firstName} ${lastName}` : '', born: dateOfBirth, nin: whole, latest: whole }
}
type Identity = ReturnType<typeof identityOf>
/** What is asked of one person, never kept for the next: how to reach them, the Health ID they say they have, and that they agree. Their sex goes with it. */
const THEIR_OWN = { email: '', consent: false, ...emptyDeskForm() }
const hasTheirOwn = (draft: Draft) => (Object.keys(THEIR_OWN) as (keyof typeof THEIR_OWN)[]).some(field => draft[field] !== THEIR_OWN[field])
/**
 * How the sale or the request isn't this person's, by the name or the age on it; '' where both agree, or it has neither. The name
 * agrees where all of it is in theirs, their first name too: "Ada" is Ada Example, "Example" alone can be anyone in the family.
 */
function notTheirs({ name: said, ageYears }: SubjectPerson, name: string, born: string, work: string): string {
  if (said?.trim() && !NO_NAME.has(said.trim().toLowerCase())) {
    const theirs = wordsOf(name), given = wordsOf(said)
    if (!given.includes(theirs[0] ?? '') || !given.every(word => theirs.includes(word))) return `The name on this ${work} is different`
  }
  const age = ageInYears(born)
  return typeof ageYears === 'number' && age !== null && age !== ageYears ? `The age on this ${work} is ${ageYears}, not ${age}` : ''
}

/**
 * The forms that had to do with somebody, by the bill they were open on: one that is left and opened again is a new form, which
 * knows nobody the first one did. Only the bill's own id is kept, until the page is loaded again.
 */
export const formsUsedOn = new Map<string, Set<object>>()

/** What would be lost with the form: the question whose the sale or the request is (`question`), and registrations not finished. */
export interface Unfinished { readonly question: string; readonly registrations: readonly { readonly caseId: string; readonly whose: string }[] }
const FINISHED: Unfinished = { question: '', registrations: [] }

const LEAVE = 'Leave this page'
/**
 * Before the next sale or request takes this one's form away, or staff leave the page (a link, the menu, the browser's Back):
 * asked first while something in it is unfinished, with the Registration IDs. `ask` goes on at once where nothing is.
 * `onlyHere`: what else is on this page alone and would be lost with it (a sale's directions), in words; '' for nothing.
 */
export function useAskBeforeNext(next = LEAVE, onlyHere = '') {
  const [unfinished, setUnfinished] = useState<Unfinished>(FINISHED)
  const onUnfinished = useCallback((left: Partial<Unfinished>) => setUnfinished(all => ({ ...all, ...left })), [])
  const [going, setGoing] = useState<{ readonly to: string; readonly go: () => void } | null>(null)
  const { question, registrations } = unfinished
  const left = Boolean(question || onlyHere || registrations.length)
  useAskBeforeLeaving(left, go => setGoing({ to: LEAVE, go }))
  // Closing the tab or loading the page again can't be asked about here: the browser asks, in its own words.
  const keeps = onlyHere !== ''
  useEffect(() => {
    if (!keeps) return undefined
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [keeps])
  const sheet = <ConfirmSheet open={going !== null} onClose={() => setGoing(null)} title={`${going?.to ?? next}?`} confirmLabel={going?.to ?? next}
    effect={<span role="status" className="[overflow-wrap:anywhere]">{question || onlyHere || (registrations.length ? 'Not everything here is finished.' : 'Everything here is finished.')}</span>}
    // The next one starts with nothing of this one; a page that is left takes this with it.
    onConfirm={() => { setGoing(null); if (going?.to !== LEAVE) setUnfinished(FINISHED); going?.go() }}>
    {/* Health ID can answer while this is open: what is left then is said here. */}
    <p role="status" className="m-0 text-[14px] text-ink-2">{!registrations.length ? null : registrations.length > 1 ? 'These registrations aren’t finished. Copy their Registration IDs or write them down, to open them again.'
      : 'This registration isn’t finished. Copy its Registration ID or write it down, to open it again.'}</p>
    {question && onlyHere ? <p className="m-0 text-body text-ink">{onlyHere}</p> : null}
    {registrations.map(one => <div key={one.caseId} className="text-[14px] text-ink-2">
      <span className="block [overflow-wrap:anywhere]">{one.whose}</span>
      <RegistrationId caseId={one.caseId} of={one.whose} />
    </div>)}
  </ConfirmSheet>
  return { onUnfinished, sheet,
    /** `to`: what they pressed, where that isn't the next one of the same. */
    ask: (go: () => void, to = next) => { if (left) setGoing({ to, go }); else go() } }
}

const NO_ANSWER_YET = 'Health ID hasn’t answered yet. Wait for the answer first.'
/** Said where the answer to putting a sale under their name, or a request on their Health ID, was lost. */
export const MAYBE_ON_IT = { sale: 'We don’t know yet if this sale is under their name', request: 'We don’t know yet if this request is on their Health ID' } as const
/**
 * What is asked before the next one while a Health ID that was made isn't on this sale or request as far as this page knows:
 * `waiting` for an answer, `unknown` as the answer was lost (it may be on it, so it is never said that it isn't), or `refused`.
 */
export function notOnItYet(work: 'sale' | 'request', how: 'waiting' | 'unknown' | 'refused'): string {
  if (how === 'waiting') return NO_ANSWER_YET
  if (how === 'unknown') return `${MAYBE_ON_IT[work]}. Press Try again first.`
  return work === 'sale' ? 'This sale isn’t under their name yet. If you go on now, it may stay that way.'
    : 'This request isn’t on their Health ID yet. If you go on now, it may stay without one.'
}
/** Moves the focus as Health ID answers, but not out of a question that is open over the form meanwhile. */
export function useFocusAsAnswered() {
  const focus = useFocusById()
  return useCallback<typeof focus>((ids, ifLost) => { if (!document.activeElement?.closest('[role="dialog"]')) focus(ids, ifLost) }, [focus])
}

const COPIED = 'Copied.'
/** A Registration ID to pass on: on its own line, broken only at its hyphens, so it is read and copied as it is. */
function RegistrationId({ caseId, of }: { readonly caseId: string; readonly of: string }) {
  const [copied, setCopied] = useState('')
  // Said for a moment, as another one can be copied after it; that it couldn't be stays.
  useEffect(() => {
    if (copied !== COPIED) return
    const over = setTimeout(() => setCopied(''), 4000)
    return () => clearTimeout(over)
  }, [copied])
  async function copy() {
    setCopied('')
    try { await navigator.clipboard.writeText(caseId); setCopied(COPIED) } catch { setCopied('It couldn’t be copied. Write it down.') }
  }
  return <span className="mt-2 block">
    <span className="block">Registration ID</span>
    <span className="block font-medium text-ink tabular">{caseId.split('-').map((part, index, parts) => <Fragment key={index}>
      <span className="whitespace-nowrap">{part}{index < parts.length - 1 ? '-' : ''}</span>{index < parts.length - 1 ? <wbr /> : null}</Fragment>)}</span>
    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button size="sm" icon={Copy} aria-label={`Copy the Registration ID of ${of}`} onClick={() => void copy()}>Copy</Button>
      <span role="status">{copied}</span>
    </span>
  </span>
}

/**
 * A refusal, brought into view as it is said: a phone's fixed bar can be over it, and the page keeps that bar's height free
 * (index.css). `busy`: it stays while its own button waits for an answer, and is brought into view again with what that says.
 */
export function Refusal({ children, busy = false, ...alert }: ComponentProps<typeof Alert> & { readonly busy?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { if (!busy) box.current?.scrollIntoView?.({ block: 'nearest' }) }, [busy])
  return <div ref={box}><Alert intent="error" {...alert}>{children}</Alert></div>
}

const statusOf = (caught: unknown) => (caught instanceof HidApiError ? caught.status : 0)
/** Whether what was asked may have gone through all the same: no answer came, or none that says. */
const noAnswer = (caught: unknown) => { const status = statusOf(caught); return status < 400 || status === 408 || status >= 500 }

/** Under an email box: the whole address as it will be used, as a long one doesn't fit in the box. */
function emailHint(typed: string) {
  const email = typed.trim().toLowerCase()
  return <>Their own email. Their Health ID is sent there.{EMAIL.test(email) ? <span className="mt-1 block text-[14px] text-ink-2">It will be sent to:
    <span className="block font-medium text-ink [overflow-wrap:anywhere]">{email}</span></span> : null}</>
}

/** Who a registration says it is for, where that wasn't typed here. */
const named = (who: Who, { fullName, dateOfBirth }: RegistrationCase): Who =>
  who.person ? who : { ...who, name: fullName ?? who.name, born: dateOfBirth ?? who.born }

/** What to do first where it `differs`. */
const askFirstOf = ({ byNobody }: Differs) => (byNobody ? 'Check with them that it is theirs' : 'Ask the approver who decided it first')
const NOT_SHOWN = 'We can’t show here whose it is.'
/** What was decided, where that isn't what staff chose here (`chosen`: the match, or null for someone new). */
function differsFrom(shown: Seen['matches'], chosen: string | null, now: RegistrationCase): Differs {
  const matched = (patientId?: string | null) => shown.find(candidate => candidate.patientId === patientId)
  const person = (match: ReturnType<typeof matched>) => (match ? whose(match.fullName, match.dateOfBirth) : '')
  const isNew = now.status === 'approved_new_identity'
  if (chosen === null ? isNew : !isNew && now.patient?.patientId === chosen) return { differs: '' }
  if (isNew) return { differs: `This is a new Health ID, not the one you chose. You chose ${person(matched(chosen))}.` }
  const match = matched(now.patient?.patientId)
  const owner = match ? { name: match.fullName, born: match.dateOfBirth ?? '' } : null
  return { owner, differs: chosen === null ? `This is not a new Health ID.${match ? ` It is for ${person(match)}, who already had one.` : ''}`
    : `This is another person’s Health ID, not the one you chose.${match ? ` It is for ${person(match)}.` : ''} You chose ${person(matched(chosen))}.` }
}

/**
 * `onMade` puts their Health ID on `subject`, the sale or the request on screen, as staff know it ("Ada Example · Bill B-000600");
 * `subjectPerson`: who that says it is for, and `billId` its bill. `onUnfinished` hears what would be lost with this form, as it changes.
 */
export function NewHealthIdForm({ idBase, facilityId, place, billId, subject, subjectPerson, otcFallback, onMade, onUnfinished }: {
  readonly idBase: string; readonly facilityId: string; readonly place: 'pharmacy' | 'lab'; readonly billId: string; readonly subject: string
  readonly subjectPerson: SubjectPerson; readonly onUnfinished?: (left: Partial<Unfinished>) => void
  /** Whether "No details" (over the counter) is there for someone without email. */
  readonly otcFallback: boolean
  readonly onMade: (made: MadeHealthId) => void
}) {
  const { permissions } = useDeptAccess()
  const canWrite = permissions.includes('identity.registration.write')
  const canApprove = permissions.includes('identity.registration.approve')
  const focus = useFocusAsAnswered()
  const [caps, setCaps] = useState<RegistrationCapabilities | null>(null)
  const [capsError, setCapsError] = useState('')
  const [capsRound, setCapsRound] = useState(0)
  const [draft, drawDraft] = useState<Draft>(EMPTY)
  /** What the form holds now, drawn already or not: a box can be left as its new value is drawn, and what that changes waits until a press is over. */
  const holds = useRef(draft)
  function setDraft(now: Draft) { holds.current = now; drawDraft(now) }
  const afterPress = useAfterPress()
  /** Every answer of Health ID is drawn once no button is being pressed. */
  const answerOf = useAnswers()
  /** Whom the email, phone, address, stated Health ID and consent on the form were given for; null where there are none yet. */
  const givenFor = useRef<Identity | null>(null)
  /** The NINs a registration was started with here, or may have been, or was there already as Create was pressed: each is somebody's. */
  const someones = useRef(new Set<string>())
  /** Said once those were taken off, as the form is about somebody else now. */
  const [someoneElse, setSomeoneElse] = useState(false)
  const [errors, setErrors] = useState<DraftErrors>({})
  const [phase, setPhase] = useState<Phase>({ kind: 'form' })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  /** What went wrong is a Close: the title it is said under. */
  const [closing, setClosing] = useState('')
  /** The registrations whose NIN a patient has already, as a refused decision said: Close is all that is left for them. */
  const [ninTaken, setNinTaken] = useState<ReadonlySet<string>>(new Set())
  /** Whose registration was closed here just now, and whether a patient had their NIN already (`taken`). */
  const [closedFor, setClosedFor] = useState<{ readonly them: string; readonly taken: boolean } | null>(null)
  /** What a Create without an answer may have started, or was refused for, offered beside what went wrong. */
  const [offer, setOffer] = useState<Offer | null>(null)
  /** The registrations started here, the one started last at the end, with those of this member's own that were found again. */
  const [started, setStarted] = useState<readonly Started[]>([])
  /** By case: what was decided otherwise than staff chose here, or for another than was registered. It is said each time it is shown. */
  const [otherwise, setOtherwise] = useState<Readonly<Record<string, Differs & { readonly who: Who; readonly patientId?: string }>>>({})
  const seen = useRef(new Map<string, Seen>())
  /** Remembered as it is shown, and as staff choose, before Identity is asked: its answer can be lost. The latest is at the end. */
  function see({ registration: { caseId, candidates, identityEvidence }, who }: Case, chosen?: Seen['chosen']) {
    const before = seen.current.get(caseId)
    seen.current.delete(caseId)
    seen.current.set(caseId, { who, matches: [...candidates ?? [], ...before?.matches ?? []], chosen: chosen ?? before?.chosen, noNin: identityEvidence === 'none' })
  }
  /** It was closed or turned down: whatever staff chose for it came to nothing, and nobody decided whose Health ID they have. */
  function nothingCame(caseId: string) {
    const before = seen.current.get(caseId)
    if (before) seen.current.set(caseId, { ...before, chosen: undefined, over: true })
  }
  /**
   * Everyone this form has had to do with, whatever came of it: by what was typed of them, or by the Registration ID opened.
   * One typed is counted before Identity is asked, as its answer can be lost; one opened, once it is shown. The sale or the
   * request can be for only one of them.
   */
  const people = useRef<ReadonlySet<string>>(new Set())
  const thisForm = useRef({})
  function count(someone: string) {
    people.current = new Set(people.current).add(someone)
    formsUsedOn.set(billId, new Set(formsUsedOn.get(billId)).add(thisForm.current))
  }
  const [caseId, setCaseId] = useState('')
  const [typed, setTyped] = useState('')
  /** Why staff link or create past a possible match, for the matches they had in front of them (`at`: that case, as it was then). */
  const [why, setWhy] = useState({ at: '', text: '' })
  const [field, setField] = useState<{ readonly at: 'case' | 'why' | 'email'; readonly text: string } | null>(null)
  const resolveKey = useCommandKey()
  /** When the Create with this key was pressed: where no answer came, that press may have started it, and the same request again starts nothing new. */
  const asked = useRef({ key: '', at: '' })
  const reviewKey = useCommandKey()
  const enrollKey = useCommandKey()
  const id = (field: keyof Draft) => `${idBase}-new-${FIELD_ID[field]}`

  useEffect(() => {
    if (!canWrite || !canApprove) return
    let active = true
    setCapsError('')
    answerOf(staffApi.registrationCapabilities(facilityId))
      .then(value => { if (active) setCaps(value) })
      .catch((caught: unknown) => { if (active) setCapsError(registrationErrorText(caught, 'We couldn’t check whether new Health IDs can be made.')) })
      // The button that was pressed to check again is gone.
      .finally(() => { if (active && capsRound) focus([`${idBase}-new-first`, `${idBase}-new-open`, `${idBase}-new-caps`], true) })
    return () => { active = false }
  }, [facilityId, canWrite, canApprove, capsRound, idBase, focus, answerOf])

  const work = place === 'pharmacy' ? 'sale' : 'request', customer = place === 'pharmacy' ? 'customer' : 'patient'
  // One person has one way back: to the registration of theirs started last, while it is open, and none once their Health ID was
  // sent from here. Identity holds one undecided registration for a NIN, so an earlier one was decided before a later was made.
  // One that wasn't typed here can be another person's of the same name: it stays until it is done itself.
  const waiting = started.filter((one, index) => one.state === 'open'
    && !started.some((other, at) => sameNin(other.who, one.who) && (other.state === 'sent' || at > index)))
  // One sent from here is done, though it can be on screen again.
  const opened = (phase.kind === 'match' || phase.kind === 'finish' || phase.kind === 'send')
    && !started.some(one => one.state === 'sent' && one.registration.caseId === phase.registration.caseId) ? [phase] : []
  /** Whose it is, and when it was started where another here has the same name and date of birth. */
  const told = (one: Case, all: readonly Case[]) => {
    const them = whose(one.who.name, one.who.born)
    return one.at && all.some(other => other.registration.caseId !== one.registration.caseId && alike(other.who, one.who)) ? `${them}, started ${startedOn(one.at, true)}` : them
  }
  const listed = (all: readonly Case[]) => all.map(one => ({ caseId: one.registration.caseId, whose: told(one, all) }))
  const unfinished: Unfinished = {
    question: phase.kind === 'made' ? phase.made.registered
      ? `You haven’t said whether ${phase.made.hid} is this ${customer}’s Health ID. If you go on, this ${work} stays without one.`
      : `You haven’t said whether this ${work} is for ${whose(phase.made.name, phase.born)}. If you go on, it stays without a Health ID.`
      : busy ? NO_ANSWER_YET : '',
    registrations: listed([...waiting, ...opened.filter(one => !waiting.some(other => other.registration.caseId === one.registration.caseId))]),
  }
  const heard = JSON.stringify(unfinished)
  /** Whether this form is still on the page. */
  const here = useRef(true)
  useLayoutEffect(() => { here.current = true; return () => { here.current = false } }, [])
  const hear = useRef(onUnfinished)
  // Before the screen shows what is left, so a press on the next one finds it.
  useLayoutEffect(() => { hear.current = onUnfinished })
  useLayoutEffect(() => { hear.current?.(JSON.parse(heard) as Unfinished) }, [heard])
  // A question that went with this form can't be answered any more; a registration that isn't finished still isn't.
  useLayoutEffect(() => () => hear.current?.({ question: '' }), [])

  if (!canWrite || !canApprove) return <p className="m-0 rounded-lg bg-subtle px-4 py-3 text-[14px] text-ink-2 ring-1 ring-inset ring-line">
    You can’t make Health IDs here. Ask someone with registration access{otcFallback ? ', or pick No details for over-the-counter items' : ''}.</p>
  if (capsError) return <Alert intent="error" title="Can’t make Health IDs right now"
    action={<Button id={`${idBase}-new-caps`} size="sm" onClick={() => setCapsRound(round => round + 1)}>Try again</Button>}>{capsError}</Alert>
  if (!caps) return <p role="status" className="m-0 text-[14px] text-ink-3">Getting ready…</p>
  // The served check is `nin/resolve`: a NIN is always sent, as on the Registration page, so it runs only while NIN checks are on.
  const ninAsked = true
  const ninNeeded = true

  const set = (patch: Partial<Draft>) => {
    // A NIN tells people apart as soon as it is whole; a name and a date of birth once staff have left the box (whoIsIt).
    // They agree: whoever is on the form now. What was given for somebody else goes first, as after leaving a box.
    const now = 'consent' in patch ? whoIsIt(holds.current, true) : holds.current
    const next = whoIsIt({ ...now, ...patch }, 'nin' in patch)
    setDraft(next); setErrors({}); setProblem('')
  }
  /**
   * The form with these details, without what was given for somebody else: another person where two of the three have changed,
   * their name, date of birth and NIN. One alone is most often a slip put right, and a NIN is shown as dots. But once a
   * registration was started with the NIN, that is somebody's: another whole one is another person, as two people can share a
   * name and a date of birth, and so is that one typed back over another. They are held against the details the rest was given with until it is emptied: pressing Create
   * halfway, refused or not, doesn't make the rest the next person's. A NIN that is still the one from before goes too.
   */
  function whoIsIt(next: Draft, decided: boolean): Draft {
    if (!hasTheirOwn(next) && !next.gender) { givenFor.current = null; return next }
    const now = identityOf(next), before = givenFor.current ??= now
    if (!decided) return next
    const changed = [before.name !== '' && now.name !== '' && !sameName(before.name, now.name),
      before.born !== '' && now.born !== '' && before.born !== now.born, before.nin !== '' && now.nin !== '' && before.nin !== now.nin]
    const justTyped = now.nin !== '' && now.nin !== before.latest
    if (changed.filter(Boolean).length > 1 || (justTyped && before.latest !== '' && [before.latest, now.nin].some(one => someones.current.has(one)))) {
      givenFor.current = null
      setSomeoneElse(true)
      return { ...next, ...THEIR_OWN, gender: '', nin: justTyped || (changed[2] && !someones.current.has(now.nin)) ? next.nin : '' }
    }
    givenFor.current = { name: before.name || now.name, born: before.born || now.born, nin: before.nin || now.nin, latest: now.nin || before.latest }
    return next
  }
  /**
   * A name or a date of birth was left. Create is pressed straight from the box too: the rest is emptied, and said to be, once
   * the press is over, as the button would move away under it. By then Create itself has done it (create): the form as it is now counts.
   */
  const leave = () => { if (!busy) afterPress(() => setDraft(whoIsIt(holds.current, true))) }
  const name = `${draft.firstName.trim()} ${draft.lastName.trim()}`
  const email = draft.email.trim().toLowerCase()
  const nin = draft.nin.replace(/\s/g, '')
  /** The person on the form: the same one only where all of this is the same, as two people can share a name. */
  const person = JSON.stringify([draft.firstName.trim().toLowerCase(), draft.lastName.trim().toLowerCase(), draft.dateOfBirth, nin])
  const onForm: Who = { name, born: draft.dateOfBirth, email, person }
  /** Where the form starts, or "Open a registration" while NIN checks are off. */
  const start = [id('firstName'), `${idBase}-new-open`]

  /**
   * Their Health ID goes on the sale or the request, and this form goes with it: anyone else's registration is still unfinished.
   * A form that was left meanwhile says nothing of that: the page is about another sale or request by then.
   */
  function use(made: MadeHealthId, caseId: string, theirs: Who) {
    if (here.current) onUnfinished?.({ question: '', registrations: listed(waiting.filter(one => one.registration.caseId !== caseId && !sameNin(one.who, theirs))) })
    onMade(made)
  }
  /**
   * The rule for the sale or the request. Their Health ID goes on it unasked only on the straight way, where staff chose it here
   * just now, and only where nobody else was started or opened here on this same sale or request, and the name and the age on it
   * are theirs. In every other case nothing is added until staff say that it is theirs.
   */
  function give({ hid, email: sentTo, sent }: Omit<MadeHealthId, 'name'>, outcome: Outcome) {
    const { registration: { caseId }, who: theirs, back, found, at } = outcome
    const owner = ownerOf(outcome)
    if (!owner) return
    const made: MadeHealthId = { hid, name: owner.name, email: sentTo, sent, registered: found?.hidden }
    const other = notTheirs(subjectPerson, owner.name, owner.born, work)
    const before = [...formsUsedOn.get(billId) ?? []].some(form => form !== thisForm.current)
    if (!back && !found && people.current.size === 1 && !before && !other) { use(made, caseId, theirs); return }
    // A mistyped name, date of birth or NIN, put right, counts as another person: these words are true of that too.
    const several = [...people.current].filter(one => !CASE_ID.test(one)).length > 1
    const asked = found?.why ?? (back || (several ? 'More than one set of details was used here' : people.current.size > 1 ? 'Another registration was also opened here' : before ? `A Health ID was started on this ${work} before` : other))
    setPhase({ kind: 'made', made, born: owner.born, caseId, who: theirs, started: back && at ? startedOn(at, true) : '',
      why: [`${asked}, so nothing has been added yet.`, other && other !== asked ? `${other}.` : '', found?.differs, found?.differs ? `${askFirstOf(found)}.` : ''].filter(Boolean).join(' ') })
    focus(`${idBase}-new-whose`)
  }

  /**
   * The rule for the email. Their Health ID is sent unasked only on the straight way, where staff chose it here just now: to the
   * email on the form as they pressed Create. In every other case whose it is and the email are shown first, and it is sent when
   * they press it (`pressed`: they just did). Never without a checked NIN: Identity refuses it.
   */
  async function settle(item: Case, now: Found | null, pressed = false) {
    const found = now && decision(item, now)
    // One the NIN check finds is found again by typing them again. Not in place of an earlier one that couldn't be read.
    if (!now?.unsure) keep(item, item.registration.status === 'resolved_existing_identity' ? 'closed' : 'open')
    const outcome = { ...item, found, maybe: found !== null }
    if (!found && (pressed || !item.back) && item.registration.identityEvidence !== 'none') await enroll(outcome)
    else ask(outcome)
  }
  /**
   * What was decided, for one that staff here didn't decide just now: a new Health ID, or a link to one that already existed, and
   * whose, from the matches this form showed. Whatever way staff come to it, it is held against what they chose here. Where it
   * isn't that, or is another person's than was registered, or nobody can see whose, they ask that approver first, each time.
   * One that the NIN check found, and no earlier registration of theirs explains (earlierOf), is held against whoever staff
   * chose for them, and against every possible match this form showed: a Health ID keeps its name, however they are typed.
   */
  function decision({ registration, who }: Case, now: Found): Found {
    const { caseId, status, patient } = registration
    const byNin = status === 'resolved_existing_identity'
    const everyone = [...seen.current]
    const own = everyone.filter(([at, one]) => at === caseId || (byNin && samePerson(one.who, who)))
    const chosen = own.reduce<Seen['chosen']>((last, [, one]) => one.chosen ?? last, undefined)
    const matches = [...registration.candidates ?? [], ...own.flatMap(([, one]) => one.matches), ...everyone.flatMap(([, one]) => one.matches)]
    const match = matches.find(one => one.patientId === patient?.patientId)
    const linked = `It was linked to a Health ID that already existed${match ? `, for ${whose(match.fullName, match.dateOfBirth)}` : ''}.`
    const compared = (): Differs => {
      if (chosen && (!byNin || match)) return differsFrom(matches, chosen.patientId, registration)
      if (status === 'approved_new_identity') return { differs: '' }
      if (match) {
        const owner = { name: match.fullName, born: match.dateOfBirth ?? '' }
        if (owner.born === who.born && sameName(owner.name, who.name)) return { differs: '' }
        return byNin && own.some(([, one]) => one.over)
          ? { differs: `Their NIN is already on this Health ID, for ${whose(owner.name, owner.born)}.`, owner, byNobody: true } : { differs: linked, owner }
      }
      if (status === 'linked_existing') return { differs: `${linked} ${NOT_SHOWN}`, hidden: true }
      // Theirs by the NIN, unless staff chose somebody for them, or it was said here before that it is another's.
      const doubtful = now.unsure || chosen?.patientId || Object.values(otherwise).some(one => one.patientId === patient?.patientId)
      return doubtful ? { differs: NOT_SHOWN, hidden: true } : { differs: '' }
    }
    const { differs, owner, hidden, byNobody } = (byNin && Object.values(otherwise).find(one => one.patientId === patient?.patientId && samePerson(one.who, who))) || compared()
    setOtherwise(({ [caseId]: _before, ...others }) => (differs ? { ...others, [caseId]: { differs, owner, hidden, byNobody, who, patientId: patient?.patientId } } : others))
    if (differs) return { ...now, differs, owner, hidden, byNobody }
    return status === 'approved_new_identity' ? { ...now, said: `${now.said} A new Health ID was made for them.` }
      : status === 'linked_existing' ? { ...now, said: `${now.said} ${linked}` } : now
  }
  /**
   * The NIN check finds a person by the decision on an earlier registration of theirs, too. One that this form showed is read
   * again: that is where it was decided, so it is said as on every other way back to it. null where none of them explains it.
   */
  async function earlierOf({ registration: { caseId, patient }, who }: Case): Promise<RegistrationCase | 'unsure' | null> {
    let unsure = false
    for (const [at, one] of [...seen.current].reverse()) {
      // One made without a NIN is not what the NIN finds them by, and their Health ID can't be sent from it.
      if (at === caseId || one.noNin || one.over || !samePerson(one.who, who)) continue
      try {
        const earlier = await answerOf(staffApi.registrationCase(facilityId, at))
        if (earlier.status === 'cancelled') nothingCame(at)
        if ((earlier.status === 'linked_existing' || earlier.status === 'approved_new_identity') && earlier.patient?.patientId === patient?.patientId) return earlier
      } catch { unsure = true }
    }
    return unsure ? 'unsure' : null
  }
  /** Their Health ID, with the email in its box: from then on that is the one kept with their registration, also where it was put right on the form. */
  function ask(outcome: Outcome) {
    const { registration: { caseId, identityEvidence }, who: { email } } = outcome
    if (ownerOf(outcome) && identityEvidence !== 'none') setStarted(all => all.map(one => (one.who.person && one.registration.caseId === caseId ? { ...one, who: { ...one.who, email } } : one)))
    setTyped(email); setPhase({ ...outcome, kind: 'finish' }); focus(`${idBase}-new-finish`)
  }
  function keep({ registration, who, back, at, mine }: Case, now: Started['state']) {
    setStarted(all => {
      const known = all.find(one => one.registration.caseId === registration.caseId)
      // Somebody else's, opened by its Registration ID, is theirs to finish: it is kept only once it was sent, so nothing offers it again.
      if (!who.person && !known && now !== 'sent') return all
      const state = known?.state === 'sent' ? 'sent' : now
      // Coming back to it can bring another email than theirs, from the form: only one typed for them, shown in the box (ask), or sent to, takes its place.
      const next = { registration, who: known && back && now !== 'sent' ? known.who : who, back, state, at: known?.at ?? at, mine: known?.mine ?? mine }
      return known
        ? all.map(one => (one.registration.caseId === registration.caseId ? next : one)) : [...all, next]
    })
  }

  /** Whose it is, where they were typed here. */
  const typedFor = (caseId: string) => started.find(one => one.who.person && one.registration.caseId === caseId)?.who
  /**
   * One this member started that isn't finished, from their own list: it waits as one started here does. Its email isn't known:
   * the one on the form can be another person's, of the same name and birth date. When it was started is as the list says, and not
   * as this device's clock did.
   */
  function recall(one: RegistrationCaseListItem): Case {
    const found: Case = { registration: one, who: typedFor(one.caseId) ?? { ...NOBODY, name: one.fullName, born: one.dateOfBirth ?? '' }, back: BACK.waiting, at: one.createdAt, mine: true }
    setStarted(all => (all.some(other => other.registration.caseId === one.caseId)
      ? all.map(other => (other.registration.caseId === one.caseId ? { ...other, at: one.createdAt, mine: true } : other)) : [...all, { ...found, state: 'open' }]))
    return found
  }
  const openOwn = (one: RegistrationCaseListItem) => run(async () => { await comeBack(recall(one), BACK.listed) }, 'We couldn’t open that registration. Try again.')
  /**
   * After a Create without an answer (it may have been started all the same), or that is refused as one is started for that NIN
   * already: this member's own list is read once for one with this name and date of birth. It is theirs where the same NIN was
   * typed for it here, and somebody else's where another was. Of any other one the list can't say whose it is: a single one is
   * offered to be checked, and of more than one none is. Where there is none, or the list can't be read soon, only what went
   * wrong is said.
   */
  async function offerOwn(caught: unknown) {
    if (!here.current || (!noAnswer(caught) && statusOf(caught) !== 409)) return
    const others = waiting.filter(({ who }) => who.person && alike(who, onForm) && !sameNin(who, onForm)).map(one => one.registration.caseId)
    setOffer({ others })
    // Not AbortSignal.timeout: Safari has it only since 16.
    const stop = new AbortController()
    const limit = setTimeout(() => stop.abort(), 8_000)
    try {
      const { cases } = await answerOf(readOwnUnfinished(facilityId, stop.signal))
      const named = cases.filter(one => one.identityEvidence !== 'none' && alike({ name: one.fullName, born: one.dateOfBirth ?? '' }, onForm))
      const theirs = named.find(one => sameNin(typedFor(one.caseId) ?? NOBODY, onForm))
      const [one, another] = theirs ? [theirs] : named.filter(item => !typedFor(item.caseId))
      if (another) setOffer({ several: true, others })
      else if (one) { recall(one); setOffer({ one, theirs: one === theirs, others }) }
    } catch { /* What went wrong with the Create is said, and nothing of this. */ } finally { clearTimeout(limit) }
  }

  /** An email put right where their Health ID is sent is theirs from then on: on the form too, while that still holds them. */
  function typeEmail(value: string, { registration: { caseId }, who }: Case) {
    setTyped(value); setField(null); setProblem('')
    if (!who.person) return
    setStarted(all => all.map(one => (one.registration.caseId === caseId ? { ...one, who: { ...one.who, email: value.trim().toLowerCase() } } : one)))
    if (who.person === person) { givenFor.current ??= identityOf(draft); setDraft({ ...holds.current, email: value }) }
  }

  /** The last step: sends their Health ID to their email. */
  async function enroll(outcome: Outcome) {
    const { registration, who } = outcome
    setPhase({ ...outcome, kind: 'send', again: true }); focus(`${idBase}-new-sending`)
    const key = enrollKey.forInput(JSON.stringify([facilityId, registration.caseId, registration.version, who.email]))
    try {
      const result = await answerOf(staffApi.enrollRegistration(facilityId, registration, who.email, reasonFor(place, outcome, 'send'), key))
      keep(outcome, 'sent')
      give({ hid: result.hid, email: who.email }, outcome)
    } catch (caught) {
      const status = statusOf(caught)
      // One not started here may have been sent by whoever started it, since it was decided here.
      const maybe = outcome.maybe || noAnswer(caught) || (status === 409 && !who.person)
      setPhase({ ...outcome, kind: 'send', again: status !== 409 && status !== 400 && status !== 422, taken: status === 409, maybe })
      setProblem(registrationErrorText(caught, 'Their Health ID was made, but we couldn’t send it. They may already have an account.',
        { 400: BAD_EMAIL, 409: NOT_SENT[maybe ? 'again' : 'made'], 412: NOT_DONE, 422: BAD_EMAIL }))
      focus(`${idBase}-new-retry`)
    }
  }

  /** The match screen's own decision, with why it was made: written by whoever makes it. */
  async function decideMatch(item: Case, patientId: string | null, fallback: string) {
    if (busy) return
    const reason = whyFor(item).trim()
    if (reason.length < 8 || reason.length > 500) { setField({ at: 'why', text: WHY_REFUSED }); focus(`${idBase}-new-why`); return }
    await run(() => decide(item, patientId, { reason }), fallback)
  }
  const matchesOf = ({ registration }: Case) => `${registration.caseId} ${registration.version}`
  const whyFor = (item: Case) => (why.at === matchesOf(item) ? why.text : '')
  /** No match, or an approver's "none of these": a new Health ID; "This is them": the one they have. Then settle(). */
  async function decide(item: Case, patientId: string | null, { pressed = false, reason = reasonFor(place, item, 'new') }: { readonly pressed?: boolean; readonly reason?: string } = {}) {
    const { registration } = item
    const key = reviewKey.forInput(JSON.stringify([facilityId, registration.caseId, registration.version, patientId, reason]))
    see(item, { patientId })
    let decided: RegistrationCase
    try {
      decided = await answerOf(patientId === null
        ? staffApi.approveNewRegistration(facilityId, registration, reason, key)
        : staffApi.linkExistingRegistration(facilityId, registration, patientId, reason, key))
    } catch (caught) {
      // A patient has their NIN already: the registration is shown, with only Close left on it.
      if (isNinTaken(caught)) setNinTaken(all => new Set([...all, registration.caseId]))
      // Someone else may match since it was read (hid-system 0177): it is read again, and they are shown before any decision.
      // Or it has been decided already: what was decided is shown, and nothing is sent or added.
      const { found, text } = await answerOf(afterRefusedDecision(facilityId, registration, patientId, caught, 'Try again to see them.'))
      const now = found ? { ...item, registration: found, who: named(item.who, found) } : null
      if (now && !REGISTRATION_UNDECIDED.has(now.registration.status)) { await follow(now); return }
      if (isNinTaken(caught)) { await follow(now ?? item); return }
      if (now?.registration.status === 'review_required') compare(now)
      else keep(now ?? item, 'open') // It is made, whatever became of the decision.
      if (text === null) { if (noAnswer(caught)) setClosing('We don’t know yet if this was done'); throw caught }
      setProblem(text)
      return
    }
    // A decision on a registration without a NIN doesn't answer everything the case says.
    await settle({ ...item, registration: { ...registration, ...decided } },
      differsFrom(registration.candidates ?? [], patientId, decided).differs ? { ...FOUND.decided, differs: '' } : null, pressed)
  }

  /** Who they may be: compared with the possible matches the case lists. */
  function compare(item: Case) {
    see(item)
    setField(null); setPhase({ ...item, kind: 'match' }); focus(`${idBase}-new-match`)
    keep(item, 'open')
  }

  /** What this case says now, shown: nothing is decided, sent or added by reading it. A form that was left shows nothing, so reads no more for it. */
  async function follow(item: Case) {
    if (!here.current) return
    const { status } = item.registration
    if (status === 'review_required') compare(item)
    else if (REGISTRATION_COMPLETED.has(status)) {
      const earlier = status === 'resolved_existing_identity' ? await earlierOf(item) : null
      if (earlier && earlier !== 'unsure') {
        // When this one was started, and by whom, says nothing of that one: only what is known of that one itself is said.
        const known = started.find(one => one.registration.caseId === earlier.caseId)
        await settle({ ...item, registration: earlier, at: known?.at, mine: known?.mine }, { ...FOUND.decided, differs: '' })
      }
      else await settle(item, { ...(status === 'resolved_existing_identity' ? FOUND.existing : FOUND.decided), differs: '', unsure: earlier === 'unsure' })
    }
    else if (status !== 'pending_new_identity_approval') {
      // Turned down or closed: nothing is left to do on it here.
      keep(item, 'closed'); nothingCame(item.registration.caseId)
      if (status === 'cancelled') resolveKey.clear() // The same Create is a new registration, and not this one answered again.
      if (phase.kind !== 'find') { setPhase({ kind: 'form' }); focus(start, true) }
      setProblem(status === 'cancelled' ? `This registration was closed, and no Health ID was made. ${againHere(ninTaken.has(item.registration.caseId))}`
        : 'Health ID can’t make one for them. Send them to the registration desk.')
    } else { see(item); keep(item, 'open'); ask({ ...item, found: null, maybe: false }) }
  }

  /** What is left after one was closed: the NIN check starts them again, or finds the patient who has their NIN (`taken`). */
  const againHere = (taken: boolean) => `${taken ? `Check their NIN again here, ${AS_ON_THEIR_HEALTH_ID}, to find them` : 'They can be registered again here'}${caps.nin.enabled ? '' : ' once NIN checks are back on'}.`
  /** Closed here (hid-system #472): it leaves the form as it was, for a new registration. */
  function closed(item: Case) {
    const { caseId } = item.registration
    keep(item, 'closed'); nothingCame(caseId)
    resolveKey.clear()
    setProblem(''); setField(null); setPhase({ kind: 'form' })
    setClosedFor({ them: whose(item.who.name, item.who.born) || 'them', taken: ninTaken.has(caseId) })
    focus(`${idBase}-new-closed`)
  }
  /** Not closed: what it says now is shown, and why. */
  async function notClosed(item: Case, text: string, found: RegistrationCase | null) {
    if (!found) { setProblem(text); setClosing(text === CLOSE_UNKNOWN ? 'It may be closed' : 'Not closed'); return }
    await follow({ ...item, registration: found, who: named(item.who, found) })
    if (REGISTRATION_UNDECIDED.has(found.status)) { setProblem(text); setClosing('Not closed') }
  }
  const closeIt = (item: Case) => <CloseRegistration key={item.registration.caseId} facilityId={facilityId} registration={item.registration} whose={whose(item.who.name, item.who.born)} ninTaken={ninTaken.has(item.registration.caseId)}
    onClosed={registration => closed({ ...item, registration })} onRefused={(text, found) => void run(() => notClosed(item, text, found), 'We couldn’t check. Try again.')}
    button={ask => <Button aria-disabled={busy || undefined} onClick={() => { if (!busy) { setProblem(''); setClosing(''); ask() } }}>Close registration</Button>} />

  /**
   * The one way back to a registration: one left waiting, one opened by its Registration ID, and "Check again". It is read again,
   * and nothing is sent or added by itself from here on (settle, give). The email shown is the one on the form, as it may have
   * been put right there, only while the form still holds that same person: by now it can be someone else, of the same name too.
   * Nothing is shown of one that has something left to do and doesn't say whose it is.
   */
  async function comeBack({ registration: { caseId }, who, at, mine }: Pick<Case, 'who' | 'at' | 'mine'> & { readonly registration: Pick<RegistrationCase, 'caseId'> }, back: string) {
    const registration = await answerOf(staffApi.registrationCase(facilityId, caseId))
    let item: Case = { registration, who: named(who, registration), back, at, mine }
    if (here.current && !item.who.name && (REGISTRATION_UNDECIDED.has(registration.status) || REGISTRATION_COMPLETED.has(registration.status))) {
      const listed = await answerOf(registeredAs(facilityId, registration)).catch(() => null)
      if (!listed) { setProblem(NOT_NAMED); return registration }
      item = { ...item, who: { ...item.who, name: listed.fullName, born: listed.dateOfBirth ?? '' }, at: at ?? listed.createdAt, mine: mine ?? listed.createdByMe }
    }
    // What went wrong before, with the offer in it, stays until now: the button pressed there keeps the focus (goBackTo).
    setProblem(''); setOffer(null)
    if (here.current) count(who.person || caseId)
    await follow({ ...item, who: { ...item.who, email: (who.person === person && email) || who.email } })
    return registration
  }

  /** `offered`: pressed in what went wrong, which then stays until there is an answer, as the focus is in it. */
  async function run(work: () => Promise<void>, fallback: string, statuses?: Readonly<Partial<Record<number, string>>>, offered = false) {
    if (busy) return
    setBusy(true); setClosing(''); setClosedFor(null)
    if (!offered) { setProblem(''); setOffer(null) }
    try { await work() } catch (caught) { setProblem(registrationErrorText(caught, fallback, { 409: NOT_DONE, 412: NOT_DONE, ...statuses })) } finally { setBusy(false) }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const theirs = whoIsIt(draft, true)
    if (theirs !== draft) setDraft(theirs)
    const found = check(theirs, ninNeeded, ninAsked, lagosDay())
    setErrors(found)
    const first = ORDER.find(field => found[field])
    if (first) { focus(id(first)); return }
    setSomeoneElse(false)
    const input: ResolveNinInput = {
      firstName: draft.firstName.trim(), lastName: draft.lastName.trim(), dateOfBirth: draft.dateOfBirth,
      nin, ...(draft.gender ? { gender: draft.gender } : {}), ...deskValues(draft),
    }
    await run(async () => {
      count(person)
      const key = resolveKey.forInput(JSON.stringify([facilityId, input]))
      if (asked.current.key !== key) asked.current = { key, at: new Date().toISOString() }
      const { at } = asked.current
      const opened = await answerOf(staffApi.resolveNin(facilityId, input, key))
        .catch(async (caught: unknown) => {
          if (noAnswer(caught) || statusOf(caught) === 409) someones.current.add(nin)
          // Refused, so this press started nothing: the same Create pressed again is a new start.
          if (!noAnswer(caught)) asked.current = { key: '', at: '' }
          await offerOwn(caught)
          throw caught
        })
      someones.current.add(nin)
      // Gone back to before, and counted by its ID, as nobody could say then that it is theirs: one registration is one person.
      people.current = new Set([...people.current].filter(one => one !== opened.caseId))
      // The resolve answer may leave out the matches: the case itself has them.
      const registration = await answerOf(staffApi.registrationCase(facilityId, opened.caseId)).catch(() => opened)
      const item: Case = { registration, who: onForm, back: '', at }
      // Nobody matches: a new Health ID, as staff asked for.
      if (registration.status === 'pending_new_identity_approval') await decide(item, null)
      else await follow(item)
    }, 'We couldn’t make their Health ID. Check the details and try again: nothing is made twice.')
  }

  /** "Check again": shows the Health ID once another approver has decided. */
  async function checkAgain(item: Case) {
    const { status } = await comeBack(item, item.back || BACK.checked)
    if (status === 'review_required') setProblem('Nobody has decided yet.')
  }
  async function openCase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const asked = caseId.trim().toLowerCase()
    if (!CASE_ID.test(asked)) { setField({ at: 'case', text: 'Type the Registration ID as it was shown.' }); focus(`${idBase}-new-case`); return }
    await run(async () => {
      const known = started.find(one => one.registration.caseId === asked)
      await comeBack({ registration: { caseId: asked }, who: typedFor(asked) ?? NOBODY, at: known?.at, mine: known?.mine }, BACK.opened)
    }, 'We couldn’t open that registration. Check the Registration ID and try again.',
    { 404: 'No registration here has that Registration ID. Check it and try again.' })
  }
  /** "Send their Health ID", or `send` false: shown and used without sending it. */
  async function finish(outcome: Outcome, send: boolean) {
    if (busy) return
    const { registration } = outcome
    const who = { ...outcome.who, email: typed.trim().toLowerCase() }
    if (send && !EMAIL.test(who.email)) { setField({ at: 'email', text: 'Type an email like ada@example.com.' }); focus(`${idBase}-new-finish-email`); return }
    const hid = registration.patient?.hid
    if (send) await run(() => REGISTRATION_COMPLETED.has(registration.status) ? enroll({ ...outcome, who }) : decide({ ...outcome, who }, null, { pressed: true }), 'We couldn’t send it. Try again.')
    else if (hid) give({ hid, email: null, sent: registration.identityEvidence === 'none' ? 'no-nin' : outcome.maybe ? 'maybe-sent' : undefined }, { ...outcome, who })
  }
  const emptyForm = () => { setDraft(EMPTY); setErrors({}); givenFor.current = null; setSomeoneElse(false) }
  /** Whether the form still holds them, all of it as they were typed. One that wasn't typed here doesn't say whose NIN is on it. */
  const stillOnForm = (who: Who) => (who.person ? who.person === person : !nin && samePerson(who, onForm))
  const toForm = () => { if (busy) return; setProblem(''); setField(null); setPhase({ kind: 'form' }); focus(start) }
  const errorAt = (at: 'case' | 'why' | 'email') => (field?.at === at ? field.text : undefined)
  /** Whose Health ID it is, and whose registration where that is somebody else. */
  const forWhom = (outcome: Outcome) => {
    const { who, found } = outcome, owner = ownerOf(outcome), registered = `The registration was for ${whose(who.name, who.born)}.`
    return !owner || found?.hidden ? registered : owner === who ? `For ${whose(who.name, who.born)}` : `For ${whose(owner.name, owner.born)}. ${registered}`
  }
  /** Under whose it is, after every way back: two people can share a name and a date of birth, and this is what tells the two registrations apart. */
  const startedLine = ({ back, at }: Case) => (back && at ? <p className="m-0 text-[14px] text-ink-3">Started {startedOn(at, true)}</p> : null)

  if (phase.kind === 'find') return <div className="flex flex-col gap-5"><form className="flex flex-col gap-4" noValidate onSubmit={event => void openCase(event)}>
    <h4 className="m-0 text-title-3 text-ink">Open a registration</h4>
    <Field label="Registration ID" htmlFor={`${idBase}-new-case`} error={errorAt('case')} errorId={`${idBase}-new-case-error`}
      hint="Shown to the person who started it." hintId={`${idBase}-new-case-hint`}>
      <Input id={`${idBase}-new-case`} value={caseId} maxLength={60} autoComplete="off" className="h-11" readOnly={busy} aria-invalid={errorAt('case') ? true : undefined}
        aria-describedby={`${idBase}-new-case-${errorAt('case') ? 'error' : 'hint'}`} onChange={event => { setCaseId(event.target.value); setField(null); setProblem('') }} />
    </Field>
    {problem ? <Refusal title="Not opened">{problem}</Refusal> : null}
    <FormActions sticky={false}>
      <Button onClick={toForm}>Back</Button>
      <Button type="submit" variant="primary" aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Opening…' : 'Open'}</Button>
    </FormActions>
  </form>
    <OwnRegistrations facilityId={facilityId} titleId={`${idBase}-new-own`} busy={busy} onOpen={one => void openOwn(one)} />
  </div>

  if ((phase.kind === 'match' || phase.kind === 'finish') && ninTaken.has(phase.registration.caseId) && REGISTRATION_UNDECIDED.has(phase.registration.status)) {
    const listed = phase.registration.candidates ?? []
    return <div className="flex flex-col gap-4">
      <h4 id={`${idBase}-new-${phase.kind}`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none">This registration can’t be finished</h4>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{whose(phase.who.name, phase.who.born)}</p>
      {startedLine(phase)}
      <Refusal title="Not done">{ninTakenText(phase.registration)}</Refusal>
      {/* Identity doesn't say who has it. Their name and date of birth are what finds them, and nobody can be picked any more. */}
      {listed.length ? <>
        <p className="m-0 text-[15px] text-ink-2">The patient who has this NIN may be one of these possible matches.</p>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">{listed.map(candidate => <li key={candidate.patientId} className="rounded-xl px-4 py-3 ring-1 ring-inset ring-line">
          <span className="block text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{candidate.fullName}</span>
          <span className="block text-[13px] text-ink-3">Born {birthDateText(candidate.dateOfBirth) || 'date not known'}{canBeLinked(candidate) ? '' : ` · ${NO_LONGER_ACTIVE}`}</span></li>)}</ul>
      </> : null}
      {problem ? <Refusal title={closing || 'Not done'}>{problem}</Refusal> : null}
      <FormActions sticky={false}>
        <Button onClick={toForm}>Back</Button>
        {closeIt(phase)}
      </FormActions>
    </div>
  }

  if (phase.kind === 'match') {
    const { registration, who } = phase
    const them = whose(who.name, who.born)
    // Said by the case itself from hid-system 0177 on: whoever started it never says that this is someone new. Where it isn't said,
    // Identity makes nobody new past a match for one with a NIN. For one without, only another approver can: a list says who started it.
    const mine = registration.createdByMe ?? (registration.identityEvidence === 'none' && phase.mine ? true : undefined)
    const candidates = registration.candidates ?? []
    const linkable = candidates.filter(canBeLinked)
    const canBeNew = mine === undefined ? registration.identityEvidence === 'none' : !mine && candidates.length > 0
    return <div className="flex flex-col gap-4">
      <h4 id={`${idBase}-new-match`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none">They may already have a Health ID</h4>
      {them ? <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{them}</p> : null}
      {startedLine(phase)}
      {linkable.length ? <p className="m-0 text-[15px] text-ink-2">Ask them their date of birth and where they registered. Pick them if they’re here.</p>
        : candidates.length ? <p className="m-0 text-[15px] text-ink-2">{NOBODY_TO_LINK}</p> : null}
      {linkable.length || canBeNew ? <Field label={LINK_REASON_LABEL} htmlFor={`${idBase}-new-why`} error={errorAt('why')} errorId={`${idBase}-new-why-error`}
        hint="What you asked or checked before you decided. 8 to 500 characters." hintId={`${idBase}-new-why-hint`}>
        <Textarea id={`${idBase}-new-why`} value={whyFor(phase)} rows={2} maxLength={500} readOnly={busy} aria-invalid={errorAt('why') ? true : undefined}
          aria-describedby={`${idBase}-new-why-${errorAt('why') ? 'error' : 'hint'}`} onChange={event => { setWhy({ at: matchesOf(phase), text: event.target.value }); setField(null); setProblem('') }} />
      </Field> : null}
      {candidates.length ? <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {candidates.map((candidate, index) => <li key={candidate.patientId}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 ring-1 ring-inset ring-line">
          <span className="min-w-0">
            <span className="block text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{candidate.fullName}</span>
            <span id={`${idBase}-new-match-born-${index}`} className="block text-[13px] text-ink-3">Born {birthDateText(candidate.dateOfBirth) || 'date not known'}</span>
          </span>
          {!canBeLinked(candidate) ? <span className="text-[13px] font-medium text-ink-2">{NO_LONGER_ACTIVE}</span> : <Button aria-disabled={busy || undefined} aria-label={`This is them: ${candidate.fullName}`} aria-describedby={`${idBase}-new-match-born-${index}`}
            onClick={() => void decideMatch(phase, candidate.patientId, 'We couldn’t link them. Try again: nothing is made twice.')}>This is them</Button>}
        </li>)}
      </ul> : matchesHidden(registration) ? (mine ? null : <p className="m-0 text-[15px] text-ink-2">{waitingText(registration)}</p>) // Below, to who started it.
        : <Alert intent="warning" title="Can’t show the matches">{mine ? 'Another approver here can check them.' : 'Ask the registration desk to check them.'}</Alert>}
      {mine || (mine === undefined && !canBeNew) ? <Alert intent="info" title="Someone else? Another approver must decide">
        {mine ? <>You started this registration, so another approver here must create their Health ID. {WHERE[place]} At a hospital they
          can open it in Patient registration too, under All registrations. Then press Check again.</>
          : 'A new Health ID can’t be made for them here yet. Later, an approver who didn’t start this registration can make it.'}
        <span className="mt-1 block">Copy the Registration ID, or write it down: they need it to open this registration.{who.person || phase.mine || mine ? ' Once it is decided, you need it too. Until then you can also look under “Open a registration”.' : ''}</span>
        <RegistrationId caseId={registration.caseId} of={them} />
      </Alert> : who.person ? <div className="text-[14px] text-ink-2">If you leave this page, you need its Registration ID to open this registration again. Copy it, or write it down.
        <RegistrationId caseId={registration.caseId} of={them} /></div> : null}
      {mine === false && candidates.length ? <Alert intent="info" title="None of these is them?">
        Check each possible match first. A new Health ID can’t be undone.</Alert> : null}
      {problem ? <Refusal title={closing || 'Not done'}>{problem}</Refusal> : null}
      <FormActions sticky={false}>
        <Button onClick={toForm}>Back</Button>
        {closeIt(phase)}
        {mine === true
          ? <Button aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={() => void run(() => checkAgain(phase), 'We couldn’t check. Try again.')}>
            {busy ? 'Checking…' : 'Check again'}</Button>
          : canBeNew ? <Button aria-busy={busy || undefined} aria-disabled={busy || undefined}
            onClick={() => void decideMatch(phase, null, 'We couldn’t make their Health ID. Try again: nothing is made twice.')}>
            {busy ? 'Making their Health ID…' : mine === false ? 'Create Health ID' : 'Someone new'}</Button> : null}
      </FormActions>
    </div>
  }

  if (phase.kind === 'finish') {
    const { registration, who, found } = phase
    const hid = registration.patient?.hid
    // A registration made without a NIN gets no account, so nothing is sent (hid-system 0032).
    const sends = registration.identityEvidence !== 'none'
    // A colleague decided otherwise than staff here did: they are asked before anything else, so nothing here is the main button.
    const askFirst = Boolean(found?.differs)
    const owner = ownerOf(phase)
    if (!owner) return <div className="flex flex-col gap-4">
      <h4 id={`${idBase}-new-finish`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none [overflow-wrap:anywhere]">Their Health ID is {hid}</h4>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{forWhom(phase)}</p>
      {startedLine(phase)}
      {found ? <p className="m-0 text-[15px] text-ink-2">{found.said}</p> : null}
      <p className="m-0 text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{found?.differs} We couldn’t see whose it is, so it can’t be sent or used here. Ask the approver who decided it.</p>
      <FormActions sticky={false}><Button onClick={toForm}>Back</Button></FormActions>
    </div>
    return <form className="flex flex-col gap-4" noValidate onSubmit={event => { event.preventDefault(); if (!askFirst) void finish(phase, sends) }}>
      <h4 id={`${idBase}-new-finish`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none [overflow-wrap:anywhere]">{hid ? `Their Health ID is ${hid}` : 'They can have a new Health ID'}</h4>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{forWhom(phase)}</p>
      {startedLine(phase)}
      {found ? <p className="m-0 text-[15px] text-ink-2">{found.said}</p> : null}
      {found?.differs ? <p className="m-0 text-[15px] font-medium text-ink [overflow-wrap:anywhere]">{found.differs} {askFirstOf(found)}, before you send it or use it.</p> : null}
      <p className="m-0 text-[15px] text-ink-2">{!sends ? ENROLL_WITHOUT_NIN : !hid ? 'Type their email. Sending also creates their Health ID.'
        : askFirst ? `If they confirm it, ${who.email ? 'check the' : 'type their'} email, then send it.`
        : `${who.email ? 'Check their email, then send it to them.' : 'Type their email to send it to them.'}${!who.person && phase.back === BACK.opened ? ' If someone else started this registration, they can send it instead.' : ''}`}</p>
      {sends ? <Field label="Email" htmlFor={`${idBase}-new-finish-email`} error={errorAt('email')} errorId={`${idBase}-new-finish-email-error`}
        hint={emailHint(typed)} hintId={`${idBase}-new-finish-email-hint`}>
        <Input id={`${idBase}-new-finish-email`} type="email" inputMode="email" value={typed} maxLength={254} autoComplete="off" className="h-11" readOnly={busy} aria-invalid={errorAt('email') ? true : undefined}
          aria-describedby={`${idBase}-new-finish-email-${errorAt('email') ? 'error' : 'hint'}`} onChange={event => typeEmail(event.target.value, phase)} />
      </Field> : null}
      {problem ? <Refusal title={closing || 'Health ID not sent'}>{problem}</Refusal> : null}
      <FormActions sticky={false}>
        <Button onClick={toForm}>Back</Button>
        {closeIt(phase)}
        {hid && sends ? <Button onClick={() => void finish(phase, false)}>Use {hid} without sending</Button> : null}
        <Button {...(askFirst ? { onClick: () => void finish(phase, sends) } : { type: 'submit' as const, variant: 'primary' as const })} aria-busy={busy || undefined} aria-disabled={busy || undefined}>
          {!sends ? `Use ${hid}` : busy ? 'Sending their Health ID…' : 'Send their Health ID'}</Button>
      </FormActions>
    </form>
  }

  if (phase.kind === 'send') {
    // The form it was sent from gives way to this, with the focus: nobody is left on an empty form, or told nothing.
    if (!problem) return <p id={`${idBase}-new-sending`} tabIndex={-1} role="status" className="m-0 text-[15px] text-ink-2 outline-none">Sending their Health ID…</p>
    const { registration, again, taken, maybe } = phase
    const hid = registration.patient?.hid
    // An email that wasn't accepted needs another: that is the way on, and giving up on sending is not.
    const next = again ? 'again' : taken ? 'use' : 'back'
    const main = (which: typeof next) => (next === which ? { id: `${idBase}-new-retry`, variant: 'primary' as const } : {})
    const useIt = hid ? <Button {...main('use')}
      onClick={() => give({ hid, email: null, sent: maybe ? 'maybe-sent' : taken && registration.status !== 'approved_new_identity' ? 'has-account' : undefined }, phase)}>Use {hid} without sending</Button> : null
    return <div className="flex flex-col gap-4">
      <Refusal intent={maybe && !again ? 'info' : 'error'} title={!maybe ? 'Health ID not sent' : again ? 'Their Health ID may not have been sent' : 'Their Health ID is made'}>{problem}</Refusal>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{forWhom(phase)}</p>
      {startedLine(phase)}
      <FormActions sticky={false}>
        {next === 'back' ? useIt : null}
        {again ? null : <Button {...main('back')} onClick={() => { setProblem(''); ask(phase) }}>Back</Button>}
        {next === 'back' ? null : useIt}
        {again ? <Button {...main('again')} aria-disabled={busy || undefined} onClick={() => void run(() => enroll(phase), 'We couldn’t send it. Try again.')}>Try again</Button> : null}
      </FormActions>
    </div>
  }

  if (phase.kind === 'made') {
    const { made, born, why: asked } = phase
    return <div className="flex flex-col gap-4">
      {/* Before the Health ID: on a small screen the question would be out of sight under it. */}
      <h4 id={`${idBase}-new-whose`} tabIndex={-1} className="m-0 text-title-3 text-ink outline-none [overflow-wrap:anywhere]">{made.registered
        ? `Is ${made.hid} this ${customer}’s Health ID?` : `Is this ${work} for ${whose(made.name, born)}?`}</h4>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">This {work}: <span className="font-medium text-ink">{subject}</span></p>
      {phase.started ? <p className="m-0 text-[15px] text-ink-2">Their registration was started {phase.started}.</p> : null}
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{asked} {work === 'sale' ? 'Putting this sale under their name' : 'Adding this request to their Health ID'} can’t be undone.</p>
      {/* Neither is the lesser choice: most often the approver's own customer or patient is someone else. */}
      <FormActions sticky={false}>
        <Button onClick={() => { if (stillOnForm(phase.who)) emptyForm(); toForm() }}>No, leave this {work} as it is</Button>
        <Button onClick={() => use(made, phase.caseId, phase.who)}>{work === 'sale' ? 'Yes, put this sale under their name' : `Yes, add this request to ${made.hid}`}</Button>
      </FormActions>
      <MadeHealthIdPanel idBase={idBase} made={made} />
    </div>
  }

  const goBackTo = (one: Started, offered = false) => <Button size="sm" aria-label={`Go back to it: ${told(one, waiting)}`} aria-disabled={busy || undefined}
    onClick={() => void run(async () => { await comeBack(one, BACK.waiting) }, 'We couldn’t open it. Try again.', undefined, offered)}>Go back to it</Button>
  const left = waiting
    .map(one => { const { registration: { caseId, status }, who, at } = one; return <Alert key={caseId} intent="info"
      title={otherwise[caseId] ? `${who.name}’s registration was decided` : REGISTRATION_COMPLETED.has(status) ? `${who.name} has a Health ID` : `${who.name}’s registration isn’t finished`}
      action={goBackTo(one)}>
      Born {birthDateText(who.born)}. {REGISTRATION_COMPLETED.has(status) ? (otherwise[caseId] ? 'Go back to it to see what was decided.' : 'Go back to it to send or use it.')
        : status === 'review_required' ? 'It is waiting for a decision.' : 'Go back to it to see what is left to do.'}
      {at ? <span className="mt-1 block">Started {startedOn(at, true)}</span> : null}
      <RegistrationId caseId={caseId} of={told(one, waiting)} /></Alert> })
  const offeredOne = offer?.one && waiting.find(one => one.registration.caseId === offer.one?.caseId)
  const offerSays = offer?.several ? 'You started more than one registration with this name and date of birth. Look under “Open a registration”, and check that it is the same person before you go on.'
    : !offer?.one || !offeredOne ? ''
      : offer.theirs ? `A registration for ${whose(offeredOne.who.name, offeredOne.who.born)}, was started here ${startedOn(offer.one.createdAt, false)}. Go back to it to finish it.`
        : `You started a registration for someone with this name and date of birth ${startedOn(offer.one.createdAt, false)}. Check that it is the same person before you go on.`
  const notMade = problem ? <Refusal title="No Health ID yet" busy={busy} action={offeredOne ? goBackTo(offeredOne, true) : undefined}>{problem}
    {waiting.filter(one => offer?.others.includes(one.registration.caseId)).map(({ registration: { caseId }, at }) => <span key={caseId} className="mt-1 block">
      The registration above, started {at ? startedOn(at, true) : 'here'}, has another NIN.</span>)}
    {offerSays ? <span className="mt-1 block">{offerSays}</span> : null}</Refusal> : null
  const openOne = <Button id={`${idBase}-new-open`} size="lg" aria-disabled={busy || undefined} onClick={() => { if (busy) return; setProblem(''); setField(null); setPhase({ kind: 'find' }); focus(`${idBase}-new-case`) }}>Open a registration</Button>
  const closedHere = closedFor ? <div id={`${idBase}-new-closed`} tabIndex={-1} className="outline-none">
    <Alert intent="info" title="Registration closed"><span className="[overflow-wrap:anywhere]">No Health ID was made for {closedFor.them}.</span> {againHere(closedFor.taken)}</Alert></div> : null
  // Deciding needs no NIN check, only starting does.
  if (!caps.nin.enabled) return <div className="flex flex-col gap-4">
    {closedHere}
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
    {closedHere}
    {left}
    <div className="grid gap-4 @md:grid-cols-2">
      <Field label="First name" htmlFor={id('firstName')} error={errors.firstName} errorId={`${id('firstName')}-error`}>
        <Input {...control('firstName')} value={draft.firstName} maxLength={100} autoComplete="off" className="h-11" readOnly={busy} onBlur={leave} onChange={event => set({ firstName: event.target.value })} />
      </Field>
      <Field label="Last name" htmlFor={id('lastName')} error={errors.lastName} errorId={`${id('lastName')}-error`}>
        <Input {...control('lastName')} value={draft.lastName} maxLength={100} autoComplete="off" className="h-11" readOnly={busy} onBlur={leave} onChange={event => set({ lastName: event.target.value })} />
      </Field>
      <Field label="Date of birth" htmlFor={id('dateOfBirth')} error={errors.dateOfBirth} errorId={`${id('dateOfBirth')}-error`}>
        <Input {...control('dateOfBirth')} type="date" max={lagosDay()} value={draft.dateOfBirth} className="h-11" readOnly={busy} onBlur={leave}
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
    {/* Mounted throughout, so it is announced as the boxes under it are emptied. */}
    <p role="status" className="m-0 text-[14px] font-medium text-ink empty:hidden">{someoneElse ? 'The details above changed, so the rest was emptied. Fill it in for this person, and ask if they agree.' : ''}</p>
    <Field label="Email" htmlFor={id('email')} error={errors.email} errorId={`${id('email')}-error`}
      hint={emailHint(draft.email)} hintId={`${id('email')}-hint`}>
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
      {/* Pressed straight from a box, that one is left once this is ticked: what leaving it empties would move this away, or be ticked again. */}
      <label htmlFor={id('consent')} className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] text-ink" onMouseDown={event => event.preventDefault()}
        onClick={event => { if (event.target === event.currentTarget) { event.preventDefault(); event.currentTarget.control?.click() } }}>
        <input id={id('consent')} type="checkbox" checked={draft.consent} className="size-5 shrink-0 accent-[var(--color-brand)]"
          aria-invalid={errors.consent ? true : undefined} aria-describedby={errors.consent ? `${id('consent')}-error` : undefined}
          onChange={event => { if (!busy) set({ consent: event.target.checked }); event.target.focus({ preventScroll: true }) }} />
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
  const { tell, notPrinted } = useNotPrinted()
  const madeFor = made.registered ? 'Registered as' : 'Health ID for'
  return <div className="flex flex-col gap-4">
    <div className="flex flex-col items-start gap-2 rounded-xl bg-success-soft/60 px-5 py-4 ring-1 ring-inset ring-line">
      <p id={`${idBase}-made`} tabIndex={-1} className="m-0 inline-flex max-w-full items-center gap-2 text-[15px] font-medium text-ink outline-none">
        <CircleCheck className="size-5 shrink-0 text-success-ink" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]">{madeFor} {made.name}</span></p>
      <p className="m-0 text-[32px] leading-tight font-semibold tracking-[.06em] text-ink tabular [overflow-wrap:anywhere]">{made.hid}</p>
      <p className="m-0 text-[15px] text-ink-2 [overflow-wrap:anywhere]">{made.email
        ? <>Sent to {made.email}. They can sign in and see their records.</>
        : unsent.shown}</p>
      <Button icon={Printer} onClick={event => printReceipt(event.currentTarget, 'health-id', tell())}>Print slip</Button>
      {notPrinted}
    </div>
    <section data-receipt-print="health-id" aria-hidden="true" className="hidden print:block">
      <div className="flex flex-col gap-2 p-4 text-black">
        <PrintHeader facility={facility?.name} stacked />
        <p className="m-0 text-[14px]">{madeFor}</p>
        <p className="m-0 text-[18px] font-semibold">{made.name}</p>
        <p className="m-0 text-[26px] font-semibold tracking-[.06em]">{made.hid}</p>
        {made.email || unsent.slip ? <p className="m-0 text-[13px]">{made.email
          ? `To sign in: open the email sent to ${made.email}, set a password, then sign in to Health ID with that email.` : unsent.slip}</p> : null}
        <p className="m-0 text-[13px]">Show this Health ID at any facility so they can see your records.</p>
      </div>
    </section>
  </div>
}

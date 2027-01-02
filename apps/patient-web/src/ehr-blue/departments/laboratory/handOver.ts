import { formatDate, formatPhone } from '@hid/ui/display'
import { ageOf, ageText, type HandOver, type HandOverForm, type HandOverInput, type HandOverTo, type PersonCheck, type WalkInRequest, type WalkInRequestTest } from '../../../staff/labWalkIns'
import { CRITICAL_ON_PAPER, everydayTest, isCritical, privateKind, surelyPrivate, TO_THE_DOCTOR, TO_THE_LEAD } from './asFile'
import type { SlipLine } from './labPrint'
import { wholeYears } from './stage'
import { WALK_IN_WORDS } from './walkInAnswer'
import { MAY_BE_SWAPPED } from './walkInRow'

/*
 * Giving a walk-in's result out (GiveResult.tsx): who may take it, what is asked first, and what is sent. Whether a result may be
 * given out at all is the server's to say (`giveOut`), and nothing here says yes where it doesn't.
 */

/** Why a result isn't given out. */
const WHY_NOT: Readonly<Record<string, string>> = {
  RESULT_NOT_RELEASED: 'Not checked and released yet.',
  RESULT_WITHDRAWN: 'This result was taken back.',
  CORRECTION_WAITING: 'A correction is waiting. Check and release it first.',
  SWAP_OPEN: MAY_BE_SWAPPED,
  NOT_FOR_AGE: 'Not for somebody under 18. Ask the clinical lead.',
  CHECK_AGAIN: 'Sex or age changed. Save, check and release it again.',
  WORK_ENDED: 'This test was ended.',
  PAPER_ONLY: 'On paper only.',
  CRITICAL_PAPER_ONLY: CRITICAL_ON_PAPER,
  RECEIVER_NOT_ALLOWED: 'Not to this person.',
  NOT_A_COUNTER_REQUEST: 'This wasn’t asked for at the counter. Its own pages give it out.',
}
const words = (...codes: readonly string[]) => Object.fromEntries(codes.map(code => [code, WALK_IN_WORDS[code]!]))
/** What each refusal of a hand-over says. */
export const HAND_OVER_WORDS: Readonly<Record<string, string>> = {
  ...words('VALIDATION_FAILED', 'WALK_IN_ACCESS_DENIED', 'WALK_IN_REQUEST_NOT_FOUND'), ...WHY_NOT,
  IDEMPOTENCY_CONFLICT: 'An earlier try was already saved with other details. Look at what was handed over before you try again.',
  RESULT_CHANGED: 'There is a newer result. Look at it first, then give out that one.',
  TWO_CHECKS_NEEDED: 'Check two things first.',
  PRIVATE_TALK_NEEDED: 'Talk in private first, then tick it.',
  READ_BACK_NEEDED: 'Read it back to them first.',
  PERSON_MUST_BE_PRESENT: 'Send it only to the number on the request, or ask them to come.',
  HAND_OVER_NOT_FOUND: 'This isn’t on the list any more.',
  ALREADY_RECORDED: 'This was written down already.',
}
/** Refusals about the result itself: nothing on the sheet can put them right, so it closes and the page shows the result again. Any other leaves the sheet open. */
export const ABOUT_THE_RESULT: ReadonlySet<string> = new Set(['RESULT_CHANGED', ...Object.keys(WHY_NOT).filter(code => code !== 'RECEIVER_NOT_ALLOWED')])
export const NOT_NOW = 'It can’t be given out now.'

export const needsTalk = (test: WalkInRequestTest) => test.privateTalkNeeded === true || test.giveOut?.paper === 'PRIVATE_TALK_NEEDED'
/** Why the result of a test can't be given out in this form; null where it may. What the server doesn't say, or says in a word not known here, is no. */
export function whyNot(test: WalkInRequestTest, form: HandOverForm): string | null {
  const code = test.giveOut?.[form]
  if (form === 'file' && needsTalk(test) && (code === null || code === 'PRIVATE_TALK_NEEDED')) return WHY_NOT.PAPER_ONLY!
  // After the talk it may, on paper.
  if (code === null || (form === 'paper' && code === 'PRIVATE_TALK_NEEDED')) return null
  return code && Object.hasOwn(WHY_NOT, code) ? WHY_NOT[code]! : NOT_NOW
}
export const needsDoctor = (test: WalkInRequestTest) => test.giveOut?.file === 'CRITICAL_PAPER_ONLY'
/** Under 18, or of an age nobody knows with an adult named for them. */
export function isChild({ details }: WalkInRequest): boolean {
  const years = wholeYears(ageOf(details), details.dateOfBirth)
  return years === null ? details.guardian != null : !(years >= 18)
}
/** Whether a result needs a doctor now, by the server, its own flag, or the call there is to make (`critical`). */
export const isUrgent = (test: WalkInRequestTest, lines: readonly SlipLine[], critical: boolean) => needsDoctor(test) || isCritical(lines, critical)
/**
 * Why a test's result isn't handed over at the counter; null where it may be, on paper. Under 18 nobody gets one of the private kind
 * here: it goes to the doctor who asked for it, unless they said that the doctor isn't to be told. One that needs a doctor now is
 * handed over all the same where the page only doesn't know the test; where it is known to be private, the call about it is what
 * can't wait. `lines`: the result as it reads, where the page has it.
 */
export function whyNotHere(request: WalkInRequest, test: WalkInRequestTest, lines: readonly SlipLine[] = [], critical = false): string | null {
  const { details, request: { outside } } = request, why = whyNot(test, 'paper')
  if (why !== null || !isChild(request)) return why
  if (!test.private && !test.sensitive && !(isUrgent(test, lines, critical) ? surelyPrivate : privateKind)(test.testName, lines)) return null
  return outside && details.tellDoctor !== false ? TO_THE_DOCTOR : TO_THE_LEAD
}

/** Somebody a result may be given to: `is` says who they are. */
export interface Receiver { readonly to: HandOverTo; readonly name: string; readonly is: string }
/** The patient, or the adult named with a child. One still named with somebody who is 18 by now gets nothing of theirs. */
export const ownReceiver = ({ details }: WalkInRequest): Receiver => details.guardian && !((wholeYears(ageOf(details), details.dateOfBirth) ?? 0) >= 18)
  ? { to: 'guardian', name: details.guardian.name, is: details.guardian.relation } : { to: 'patient', name: details.name, is: 'the patient' }
/** Who was named to collect the paper. */
export const collectorOf = ({ details }: WalkInRequest): Receiver | null => details.collector
  ? { to: 'collector', name: details.collector.name, is: details.collector.relation } : null
/**
 * Whether whoever collects may have it: only an everyday result. What the server doesn't say of it is no. One that needs a doctor now
 * is talked over with whoever takes it, and that alone doesn't keep it from them.
 */
export const mayCollect = (test: WalkInRequestTest) => !test.private && test.sensitive === false && (!needsTalk(test) || needsDoctor(test)) && everydayTest(test.testName)

/** The other tests of the request whose results can go on the same paper. */
export const alsoOnPaper = (request: WalkInRequest, open: string) => request.tests.filter(test => test.workItemId !== open && test.resultId && test.resultVersion != null && whyNotHere(request, test) === null)

export interface Check { readonly key: PersonCheck; readonly text: string }
/** What the person can be asked, as the request has it. Somebody who was rung on their number proves nothing by it. */
export function checksOf({ request, details }: WalkInRequest, rung: boolean): Check[] {
  const age = ageOf(details)
  const born = details.dateOfBirth ? `Date of birth: ${formatDate(details.dateOfBirth)}` : age ? `Age: ${ageText(age)}` : null
  return [{ key: 'name', text: `Name: ${details.name}` },
    ...(born ? [{ key: 'date_of_birth_or_age' as const, text: born }] : []),
    ...(details.phone && !rung ? [{ key: 'phone' as const, text: `Phone: ${formatPhone(details.phone)}` }] : []),
    { key: 'request_number', text: `Request number: ${request.number}` }]
}

/** Where a file goes. */
export type Goes = 'number' | 'other_number' | 'email' | 'other'
const WHERE: Readonly<Record<Goes, Pick<HandOverInput, 'way' | 'sentTo'>>> = {
  number: { way: 'whatsapp', sentTo: 'number_on_request' }, other_number: { way: 'whatsapp', sentTo: 'other_address' },
  email: { way: 'email', sentTo: 'other_address' }, other: { way: 'other', sentTo: 'other_address' },
}
export const GOES_BACK: Readonly<Record<Goes, string>> = {
  number: 'I read the number back to them', other_number: 'I read the number back to them',
  email: 'I read the email address back to them', other: 'I read back to them where it goes',
}

/** What is chosen and ticked on the sheet. Nothing is beforehand. */
export interface Draft {
  readonly to: HandOverTo | ''
  readonly checked: ReadonlySet<PersonCheck>
  readonly talked: boolean
  /** Other tests for the same paper. */
  readonly also: ReadonlySet<string>
  readonly here: '' | 'yes' | 'no'
  readonly goes: Goes | ''
  readonly readBack: boolean
}
export const EMPTY: Draft = { to: '', checked: new Set(), talked: false, also: new Set(), here: '', goes: '', readBack: false }

/**
 * What the sheet asks now, from the request and what is chosen so far. `alone`: the page itself keeps the open result for the patient
 * (forThemAlone). `talkAsked`: the server asked for the private talk.
 */
export function askedFor(form: HandOverForm, request: WalkInRequest, test: WalkInRequestTest, draft: Draft, { alone, talkAsked }: { readonly alone: boolean; readonly talkAsked: boolean }) {
  const own = ownReceiver(request), named = form === 'paper' ? collectorOf(request) : null
  const collector = named && !alone && !talkAsked && mayCollect(test) ? named : null
  /** Chosen, or the only one there is. */
  const to = collector ? draft.to : own.to
  // The page shows the value of the open result alone, and one that says something private goes to nobody but the patient.
  // So is a child's: whether that one may be given out here only its own page can tell.
  const more = form === 'paper' ? alsoOnPaper(request, test.workItemId) : [], others = to === 'collector' || isChild(request) ? [] : more
  const also = others.filter(other => draft.also.has(other.workItemId))
  // Somebody who isn't here gets it only at the number on the request.
  const away = form === 'file' && draft.here === 'no'
  const goes: Goes | '' = form === 'paper' ? '' : away ? request.details.phone ? 'number' : '' : draft.goes === 'number' && !request.details.phone ? '' : draft.goes
  const checks = checksOf(request, away)
  return { own, collector, notCollector: named && !collector ? named : null, to, others, also, openEach: more.length > others.length, away, goes, checks,
    checked: checks.filter(({ key }) => draft.checked.has(key)).map(({ key }) => key), talk: form === 'paper' && (talkAsked || [test, ...also].some(needsTalk)) }
}
export type Asked = ReturnType<typeof askedFor>

export type Box = 'here' | 'to' | 'goes' | 'two' | 'talk' | 'back'
/** The first thing that is missing, in the order the sheet asks. */
export function missingIn(form: HandOverForm, draft: Draft, asked: Asked, hasPhone: boolean): { readonly box: Box; readonly text: string } | null {
  if (form === 'file') {
    if (!draft.here) return { box: 'here', text: 'Say whether they are here.' }
    if (asked.away && !hasPhone) return { box: 'here', text: 'There is no phone number on this request. Ask them to come.' }
    if (!asked.goes) return { box: 'goes', text: 'Choose where it goes.' }
  }
  if (!asked.to) return { box: 'to', text: 'Choose who is taking it.' }
  if (asked.checked.length < 2) return { box: 'two', text: HAND_OVER_WORDS.TWO_CHECKS_NEEDED! }
  if (asked.talk && !draft.talked) return { box: 'talk', text: HAND_OVER_WORDS.PRIVATE_TALK_NEEDED! }
  return form === 'file' && !draft.readBack ? { box: 'back', text: HAND_OVER_WORDS.READ_BACK_NEEDED! } : null
}

/** What is sent, once nothing is missing. `results` are those of the open test, as the page shows them. */
export const handOverOf = (form: HandOverForm, draft: Draft, asked: Asked, results: HandOverInput['results']): HandOverInput => ({
  form, to: asked.to || 'patient', checked: asked.checked, privateTalk: asked.talk && draft.talked,
  ...(asked.goes ? WHERE[asked.goes] : { way: null, sentTo: null }),
  personPresent: form === 'file' ? draft.here === 'yes' : null, addressReadBack: form === 'file' ? draft.readBack : null,
  results: [...results, ...asked.also.map(({ workItemId, resultId, resultVersion }) => ({ workItemId, resultId: resultId!, resultVersion: resultVersion! }))],
  happenedAt: null,
})

const TO: Readonly<Record<HandOverTo, string>> = { patient: 'to the patient', guardian: 'to the adult with the child', collector: 'to the person who collects it' }
const WAY = { whatsapp: 'by WhatsApp', email: 'by email', other: 'in another way' } as const
/** "On paper, to the patient", "As a file by WhatsApp, to the number on the request". */
export const handedText = ({ form, to, way, sentTo }: HandOver): string => form === 'paper' ? `On paper, ${TO[to] ?? 'to somebody'}`
  : `As a file ${way ? WAY[way] ?? WAY.other : WAY.other}, ${sentTo === 'number_on_request' ? 'to the number on the request' : way === 'whatsapp' ? 'to another number' : TO[to] ?? 'to somebody'}`
/** What went wrong with a file: a number, or an address. */
export const wrongText = ({ way }: HandOver): string => `Went to a wrong ${way === 'whatsapp' ? 'number' : 'address'}`

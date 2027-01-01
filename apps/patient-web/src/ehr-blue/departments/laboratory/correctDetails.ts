import { formatDate, formatPhone } from '@hid/ui/display'
import { ageText, type CorrectDetailsInput, type WalkInAge, type WalkInPerson, type WalkInRequest } from '../../../staff/labWalkIns'
import { typedText, wholeNumber } from '../../../typedNumber'
import { sexWord } from './stage'
import { WALK_IN_WORDS } from './walkInAnswer'
import { babysAge, doctorPhoneProblem, EMPTY_DRAFT, isAlone, isChild, patientProblems, requestOf, type Box, type Draft, type Problems, type YesNo } from './walkInForm'

/*
 * The details of a request that is there already, put right: for a mistake about the same person, or when they change what they agreed to.
 * All of it is sent, also what didn't change; what the server didn't say is left empty, so that it is asked and never made up.
 */
export const DETAILS_WORDS: Readonly<Record<string, string>> = {
  ...WALK_IN_WORDS,
  USE_WRONG_PERSON: 'This looks like another person, so it can’t be changed here.',
  VERSION_CONFLICT: 'These details were changed a moment ago.',
  SLIP_NEEDED: 'Ask for a new signed slip first.',
  IDEMPOTENCY_CONFLICT: 'An earlier try was already saved with other details. Look at the request before you save it again.',
}

const answered = (said: boolean | null | undefined): YesNo => said === true ? 'yes' : said === false ? 'no' : ''
const typedPhone = (phone: string | null | undefined) => phone ? formatPhone(phone) : ''

/** The details as they are now, in the boxes they were typed in. */
export function draftOf({ request: { outside }, details }: WalkInRequest): Draft {
  const { age = null, guardian, collector, secondContact } = details
  return {
    ...EMPTY_DRAFT,
    paper: outside ? 'yes' : 'no', doctor: outside?.prescriberName ?? '',
    // The paper's own only until it was corrected: a number that was taken away stays away.
    doctorPhone: typedPhone(details.doctorPhone === undefined ? outside?.prescriberPhone : details.doctorPhone),
    name: details.name, sex: details.sex === 'female' || details.sex === 'male' ? details.sex : '',
    by: age && !details.dateOfBirth ? 'age' : 'birth', born: details.dateOfBirth ?? '', age: age ? String(age.value) : '', unit: age?.unit ?? 'years',
    noPhone: !details.phone, phone: typedPhone(details.phone), noPhoneReason: details.noPhoneReason ?? '',
    second: secondContact?.name ?? '', secondPhone: typedPhone(secondContact?.phone),
    noAdult: !guardian && Boolean(details.noAdultReason), adult: guardian?.name ?? '', adultIs: guardian?.relation ?? '', noAdultReason: details.noAdultReason ?? '',
    // The tests were agreed to when it was made.
    agreed: 'yes', tellDoctor: answered(details.tellDoctor),
    collect: collector === undefined ? '' : collector ? 'yes' : 'no', collector: collector?.name ?? '', collectorIs: collector?.relation ?? '',
  }
}

/** An age that was typed some time ago, with how old that makes them today: the box keeps what was said. Null once something else is typed. */
export function olderNow({ details: { dateOfBirth, age, ageNow } }: WalkInRequest, draft: Draft): { readonly said: WalkInAge; readonly now: WalkInAge } | null {
  return !dateOfBirth && age && ageNow && ageText(age) !== ageText(ageNow) && draft.by === 'age' && draft.unit === age.unit && wholeNumber(draft.age) === age.value
    ? { said: age, now: ageNow } : null
}

/** The boxes in the order they stand on the page: the first one with something missing gets the focus. */
export const DETAIL_BOXES: readonly Box[] = ['name', 'sex', 'born', 'age', 'adult', 'adultIs', 'noAdultReason', 'phone', 'noPhoneReason', 'second', 'secondPhone',
  'doctorPhone', 'tellDoctor', 'collect', 'collector', 'collectorIs']
export const detailsProblems = (draft: Draft, half?: (box: Box) => boolean): Problems =>
  ({ ...patientProblems(draft, half), ...(draft.paper === 'yes' ? doctorPhoneProblem(draft) : {}) })

const NOT_KNOWN = 'Not known'
const text = (typed: string) => typedText(typed).replace(/\s+/g, ' ')
const person = (of: WalkInPerson | null, none: string) => of ? `${of.name} (${of.relation})` : none
function bornOrAge(dateOfBirth: string | null, age: { readonly value: number; readonly unit: 'days' | 'months' | 'years' } | null): string {
  if (!dateOfBirth) return age ? ageText(age) : NOT_KNOWN
  const baby = babysAge(dateOfBirth)
  return `${formatDate(dateOfBirth)}${baby ? ` (${baby})` : ''}`
}

/** The adult on the request, also once the child is 18: then the patient answers, and the adult goes. */
const adultOn = ({ adult, adultIs }: Draft): WalkInPerson | null => text(adult) ? { name: text(adult), relation: text(adultIs) } : null

/** The details one by one, each with its boxes: what is typed in one of them says nothing without the others. */
const PARTS: ReadonlyArray<readonly [what: string, boxes: ReadonlyArray<keyof Draft>]> = [
  ['Name', ['name']], ['Sex', ['sex']], ['Date of birth or age', ['by', 'born', 'age', 'unit']], ['Phone', ['noPhone', 'phone', 'noPhoneReason']],
  ['Somebody else to call', ['second', 'secondPhone']], ['Adult', ['noAdult', 'adult', 'adultIs', 'noAdultReason']], ['Doctor’s phone', ['doctorPhone']],
  ['May tell the doctor', ['tellDoctor']], ['May collect the paper', ['collect', 'collector', 'collectorIs']],
]
/** What each of PARTS says. `read`: as the request has it, also an adult, or why there is none, for a child who is 18 by now. */
function said(draft: Draft, read = false): readonly string[] {
  const { patient, guardian, noAdultReason, outside, agreed } = requestOf(draft)
  const alone = read ? draft.noAdult && text(draft.noAdultReason) : noAdultReason
  return [
    patient.name,
    sexWord(draft.sex) ?? NOT_KNOWN,
    bornOrAge(patient.dateOfBirth, patient.age),
    patient.phone ? formatPhone(patient.phone) : ['None', patient.noPhoneReason].filter(Boolean).join(': '),
    patient.secondContact ? `${patient.secondContact.name}, ${formatPhone(patient.secondContact.phone)}` : 'Nobody',
    person(read ? adultOn(draft) : guardian, ['None', alone].filter(Boolean).join(': ')),
    outside?.prescriberPhone ? formatPhone(outside.prescriberPhone) : 'None',
    !draft.tellDoctor ? NOT_KNOWN : draft.tellDoctor === 'yes' ? 'Yes' : 'No',
    draft.collect ? person(agreed.collector, 'Nobody') : NOT_KNOWN,
  ]
}

/** `first`: what was typed when the request was made, where that is known and isn't what it says now. */
export interface Change { readonly what: string; readonly first: string | null; readonly now: string; readonly next: string }
export function changesOf(before: Draft, after: Draft, first?: WalkInRequest['firstTyped']): readonly Change[] {
  const typed: Readonly<Record<string, string | null | undefined>> = first ? {
    Name: first.name, Sex: sexWord(first.sex ?? null),
    'Date of birth or age': first.dateOfBirth || first.age ? bornOrAge(first.dateOfBirth ?? null, first.age ?? null) : null,
  } : {}
  const was = said(before, true), is = said(after)
  return PARTS.flatMap(([what], at) => was[at] === is[at] ? []
    : [{ what, now: was[at]!, next: is[at]!, first: typed[what] && typed[what] !== was[at] ? typed[what] : null }])
}

/** Who answers for the patient: a child's adult by name, or the patient. `signed`: whoever it was that signed. */
const answers = (draft: Draft, signed?: WalkInPerson | null) => signed ? `adult: ${signed.name}` : !isChild(draft) ? 'patient' : isAlone(draft) ? 'child' : `adult: ${text(draft.adult)}`

/** They sign again: somebody else answers now, or more people may hear of the result than they signed for. */
export function signsAgain(before: Draft, after: Draft): boolean {
  const was = requestOf(before).agreed, is = requestOf(after).agreed
  return answers(before, adultOn(before)) !== answers(after) || (is.tellDoctor === true && was.tellDoctor !== true) || (is.collector !== null && is.collector.name !== was.collector?.name)
}
/** Another number for the patient: a file goes there while they are away only once they have signed for it. */
export function newPhone(before: Draft, after: Draft): boolean {
  const { phone } = requestOf(after).patient
  return phone !== null && phone !== requestOf(before).patient.phone
}

/**
 * What was changed here (`draft`, on what `was` there), kept on what is saved by now (`now`): each of the details as a whole, so that no
 * name stands beside another person's number. `tried`: sent from here without an answer; what such a try saved is put back where it was.
 */
export function onto(now: Draft, was: Draft, draft: Draft, tried: readonly Draft[] = []): Draft {
  const saved = said(now, true), before = said(was), here = said(draft), tries = tried.map(of => said(of))
  const mine = PARTS.filter((_, at) => here[at] !== before[at] || (here[at] !== saved[at] && tries.some(of => of[at] === saved[at])))
  return { ...now, ...Object.fromEntries(mine.flatMap(([, boxes]) => boxes.map(box => [box, draft[box]]))) }
}

/** Whether all that was changed here (`draft`, on what `was` there) is what is saved by now. */
export function saysSo(now: Draft, was: Draft, draft: Draft): boolean {
  const saved = said(now, true), before = said(was), here = said(draft)
  return PARTS.every((_, at) => here[at] === before[at] || here[at] === saved[at])
}

/** Whether a box stands on the page, as the details are typed now. */
export function onPage(box: Box, draft: Draft): boolean {
  const child = isChild(draft), alone = isAlone(draft)
  switch (box) {
    case 'born': return draft.by === 'birth'
    case 'age': return draft.by === 'age'
    case 'phone': return !draft.noPhone
    case 'noPhoneReason': return draft.noPhone
    case 'adult': case 'adultIs': return child && !alone
    case 'noAdultReason': return alone
    case 'doctorPhone': case 'tellDoctor': return draft.paper === 'yes'
    case 'collector': case 'collectorIs': return draft.collect === 'yes'
    default: return DETAIL_BOXES.includes(box)
  }
}

export function correctionOf(draft: Draft, expectedVersion: number, slipSigned: boolean, reason: string): CorrectDetailsInput {
  const { patient, guardian, noAdultReason, outside, agreed: { tellDoctor, collector } } = requestOf(draft)
  return { expectedVersion, patient, guardian, noAdultReason, doctorPhone: outside?.prescriberPhone ?? null, tellDoctor, collector, slipSigned, reason }
}

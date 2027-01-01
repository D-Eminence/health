import { ageInYears, lagosDay } from '@hid/ui/display'
import { ageText, type AgeUnit, type WalkInRequestInput, type WalkInTest } from '../../../staff/labWalkIns'
import { typedText, wholeNumber } from '../../../typedNumber'
import { isDay } from '../pharmacy/walkIn'
import { normalizePhone } from './labText'

/*
 * New request as it is typed, what is still missing from it, and what is sent. Nothing is answered beforehand: not the sex,
 * not whether there is a paper, and none of the three questions to the patient.
 */
export type YesNo = '' | 'yes' | 'no'
export interface Draft {
  readonly tests: readonly WalkInTest[]; readonly testedHere: boolean
  readonly priority: 'routine' | 'urgent'; readonly note: string
  readonly paper: YesNo; readonly doctor: string; readonly doctorAt: string; readonly doctorPhone: string
  readonly writtenOn: string; readonly reference: string; readonly notTaken: string
  readonly name: string; readonly sex: '' | 'female' | 'male'
  readonly by: 'birth' | 'age'; readonly born: string; readonly age: string; readonly unit: AgeUnit
  readonly noPhone: boolean; readonly phone: string; readonly noPhoneReason: string; readonly second: string; readonly secondPhone: string
  readonly noAdult: boolean; readonly adult: string; readonly adultIs: string; readonly noAdultReason: string
  readonly agreed: YesNo; readonly tellDoctor: YesNo; readonly collect: YesNo; readonly collector: string; readonly collectorIs: string
}
export const EMPTY_DRAFT: Draft = {
  tests: [], testedHere: false, priority: 'routine', note: '',
  paper: '', doctor: '', doctorAt: '', doctorPhone: '', writtenOn: '', reference: '', notTaken: '',
  name: '', sex: '', by: 'birth', born: '', age: '', unit: 'years',
  noPhone: false, phone: '', noPhoneReason: '', second: '', secondPhone: '',
  noAdult: false, adult: '', adultIs: '', noAdultReason: '',
  agreed: '', tellDoctor: '', collect: '', collector: '', collectorIs: '',
}

export const MOST_TESTS = 20
/** A box of the form: its id is `lab-new-<box>`. */
export type Box = Exclude<keyof Draft, 'by' | 'unit' | 'noPhone' | 'noAdult' | 'priority' | 'note'>
export type Problems = Partial<Record<Box, string>>

const text = (typed: string) => typedText(typed).replace(/\s+/g, ' ')
const named = (typed: string) => text(typed).length >= 2
const PHONE = /^\+[1-9]\d{9,14}$/
const phoned = (typed: string) => PHONE.test(normalizePhone(typed))
const A_PHONE = 'Type a phone number, like 0803 123 4567.'

/** Under 18, as far as it is typed: then an adult is named, and it is the adult who agrees. */
export function isChild(draft: Draft, today = lagosDay()): boolean {
  if (draft.by === 'birth') return isDay(draft.born) && draft.born <= today && (ageInYears(draft.born) ?? 18) < 18
  return draft.unit !== 'years' ? typedText(draft.age) !== '' : wholeNumber(draft.age) < 18
}

/** An age in the unit that says it: a baby's in days or months, so that no newborn is "0 years". */
function ageProblem({ age, unit }: Draft): string | undefined {
  const value = wholeNumber(age)
  if (unit === 'years') return value >= 1 && value <= 130 ? undefined : value === 0 ? 'Under one year: choose Months or Days.' : 'Type their age in years, like 34.'
  if (unit === 'months') return value >= 1 && value <= 120 ? undefined : value === 0 ? 'Under one month: choose Days.'
    : value > 120 ? 'Over 10 years: choose Years.' : 'Type their age in months, like 6.'
  return value <= 366 ? undefined : value > 366 ? 'Over a year: choose Months or Years.' : 'Type their age in days, like 5.'
}

/** Tests nobody can have without a doctor's paper, when there is none. */
export const needsPaper = (draft: Draft) => draft.paper === 'no' ? draft.tests.filter(test => test.needsRequest) : []

/** What is missing in the first step. `half`: whether a date box holds a date typed by half, which reads as empty. */
export function testsProblems(draft: Draft, half: (box: Box) => boolean = () => false, today = lagosDay()): Problems {
  const missing: Problems = {}
  if (draft.tests.length === 0) missing.tests = 'Add at least one test.'
  else if (draft.tests.length > MOST_TESTS) missing.tests = `At most ${MOST_TESTS} tests in one request. Make another request for the rest.`
  else if (!draft.testedHere) missing.testedHere = 'Only tests done here can be taken.'
  const unpapered = needsPaper(draft)
  if (!draft.paper) missing.paper = 'Say whether there is a doctor’s paper.'
  else if (unpapered.length > 0) missing.paper = `Needs a doctor’s paper: ${unpapered.map(test => test.name).join(', ')}.`
  if (draft.paper !== 'yes') return missing
  if (!named(draft.doctor)) missing.doctor = 'Type the doctor’s name as written.'
  if (text(draft.doctorPhone) && !phoned(draft.doctorPhone)) missing.doctorPhone = `${A_PHONE.slice(0, -1)}, or leave it empty.`
  if (half('writtenOn') || (draft.writtenOn && !isDay(draft.writtenOn))) missing.writtenOn = 'Type the date as written, with a four-digit year.'
  else if (draft.writtenOn > today) missing.writtenOn = 'The date can’t be after today.'
  if (text(draft.notTaken) && !(wholeNumber(draft.notTaken) <= 50)) missing.notTaken = 'Type how many, like 2, or leave it empty.'
  return missing
}

/** What is missing in the second step. */
export function patientProblems(draft: Draft, half: (box: Box) => boolean = () => false, today = lagosDay()): Problems {
  const missing: Problems = {}
  if (!named(draft.name)) missing.name = 'Type their name, as for the label.'
  if (!draft.sex) missing.sex = 'Choose female or male: results are read against the right ranges.'
  if (draft.by === 'age') { const wrong = ageProblem(draft); if (wrong) missing.age = wrong }
  else if (half('born') || (draft.born && !isDay(draft.born))) missing.born = 'Type the whole date, with a four-digit year.'
  else if (!draft.born) missing.born = 'Type their date of birth, or choose Age.'
  else if (draft.born > today) missing.born = 'The date of birth can’t be after today.'
  else if ((ageInYears(draft.born) ?? 0) > 130) missing.born = 'That is more than 130 years ago. Check the year.'
  if (!draft.noPhone && !phoned(draft.phone)) missing.phone = `${A_PHONE} The laboratory calls it about the result.`
  if (draft.noPhone && !named(draft.noPhoneReason)) missing.noPhoneReason = 'Say why there is no phone.'
  // Without a phone somebody else is needed to ring; with one, only what was begun is asked for whole.
  const second = draft.noPhone || text(draft.second) !== '' || text(draft.secondPhone) !== ''
  if (second && !named(draft.second)) missing.second = 'Type who the laboratory can call instead.'
  if (second && !phoned(draft.secondPhone)) missing.secondPhone = A_PHONE
  if (isChild(draft, today)) {
    if (draft.noAdult && draft.paper === 'yes') { if (!named(draft.noAdultReason)) missing.noAdultReason = 'Say why there is no adult.' }
    else {
      if (!named(draft.adult)) missing.adult = 'Under 18: who is the adult?'
      if (!named(draft.adultIs)) missing.adultIs = 'Type who they are to the child, like Mother.'
    }
  }
  if (draft.agreed !== 'yes') missing.agreed = draft.agreed === 'no' ? 'The patient must agree to the tests first.' : 'Ask, then press Yes or No.'
  if (draft.paper === 'yes' && !draft.tellDoctor) missing.tellDoctor = 'Ask, then press Yes or No.'
  if (!draft.collect) missing.collect = 'Ask, then press Yes or No.'
  if (draft.collect === 'yes') {
    if (!named(draft.collector)) missing.collector = 'Type the name of who may collect it.'
    if (!named(draft.collectorIs)) missing.collectorIs = 'Type who they are to the patient, like Sister.'
  }
  return missing
}

/**
 * The draft after a change. An answer stands only for what was asked: with other tests, or an adult where the patient
 * answered (or the other way round), they are asked again; with another doctor, whether to tell that one.
 */
export function changed(draft: Draft, patch: Partial<Draft>): Draft {
  const next = { ...draft, ...patch }
  const asked = (of: Draft) => JSON.stringify([of.tests.map(test => test.catalogueItemId), isChild(of)])
  const doctor = (of: Draft) => JSON.stringify([of.paper, text(of.doctor)])
  const again = asked(next) !== asked(draft)
  return {
    ...next,
    ...(next.tests !== draft.tests ? { testedHere: patch.testedHere ?? false } : {}),
    ...(again ? { agreed: '' as const, tellDoctor: '' as const, collect: '' as const } : {}),
    ...(doctor(next) !== doctor(draft) ? { tellDoctor: '' as const } : {}),
  }
}

/** How old they are, in words: "Born" and "6 months" or "34 years" need no working out at the bench. */
export function ageOfDraft(draft: Draft): string {
  return draft.by === 'age' ? ageText({ value: wholeNumber(draft.age), unit: draft.unit }) : ''
}

const orNull = (typed: string) => text(typed) || null

/** What is sent: only what was asked, so an answer typed and then put aside (a phone, an adult, a paper) never goes along. */
export function requestOf(draft: Draft): WalkInRequestInput {
  const paper = draft.paper === 'yes', child = isChild(draft), alone = child && draft.noAdult && paper
  const second = draft.noPhone || text(draft.second) !== ''
  return {
    patient: {
      name: text(draft.name), sex: draft.sex === 'male' ? 'male' : 'female',
      dateOfBirth: draft.by === 'birth' ? draft.born : null,
      age: draft.by === 'age' ? { value: wholeNumber(draft.age), unit: draft.unit } : null,
      phone: draft.noPhone ? null : normalizePhone(draft.phone), noPhoneReason: draft.noPhone ? text(draft.noPhoneReason) : null,
      secondContact: second ? { name: text(draft.second), phone: normalizePhone(draft.secondPhone) } : null,
    },
    guardian: child && !alone ? { name: text(draft.adult), relation: text(draft.adultIs) } : null,
    noAdultReason: alone ? text(draft.noAdultReason) : null,
    outside: paper ? {
      prescriberName: text(draft.doctor), facilityName: orNull(draft.doctorAt),
      prescriberPhone: text(draft.doctorPhone) ? normalizePhone(draft.doctorPhone) : null,
      writtenOn: draft.writtenOn || null, paperReference: orNull(draft.reference),
    } : null,
    paperTestsNotTaken: paper && text(draft.notTaken) ? wholeNumber(draft.notTaken) : 0,
    tests: draft.tests.map(test => ({ catalogueItemId: test.catalogueItemId, testedHere: draft.testedHere })),
    priority: draft.priority, clinicalNote: draft.note.trim() || null,
    agreed: {
      tests: draft.agreed === 'yes', tellDoctor: paper ? draft.tellDoctor === 'yes' : null,
      collector: draft.collect === 'yes' ? { name: text(draft.collector), relation: text(draft.collectorIs) } : null,
    },
  }
}

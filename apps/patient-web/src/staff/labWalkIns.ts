import type { LabAbnormalFlag } from './api'

/*
 * People who come to a laboratory without an order on Health ID, with or without a doctor's paper: what the laboratory's
 * walk-in routes take and answer (docs/POINT_OF_CARE_SPEC.md §4). Nobody needs a Health ID for it, and no answer names one.
 * Until the routes are served every one answers 404: not open here.
 */

/** A test as it can be asked for at the counter. */
export interface WalkInTest {
  readonly catalogueItemId: string
  readonly name: string
  readonly cashKobo: number
  /** False: this laboratory doesn't take it at the counter. */
  readonly counterAllowed: boolean
  /** Only with a doctor's paper. */
  readonly needsRequest: boolean
  readonly minAgeYears: number
  /** Its result is given on paper only, in private. */
  readonly private: boolean
  /** "Purple top (EDTA), 1 tube". */
  readonly tube: string | null
  readonly fastingMatters: boolean
}
export interface WalkInTests { readonly items: readonly WalkInTest[]; readonly nextPage: number | null; readonly listVersion: number }

export type AgeUnit = 'days' | 'months' | 'years'
/** `saidOn`: when it was typed, where the server says so. */
export interface WalkInAge { readonly value: number; readonly unit: AgeUnit; readonly saidOn?: string }
/** Somebody else named on a request: the adult with a child, or who may fetch the paper. */
export interface WalkInPerson { readonly name: string; readonly relation: string }

export interface WalkInRequestInput {
  readonly patient: {
    readonly name: string; readonly sex: 'female' | 'male'
    /** One of the two. */
    readonly dateOfBirth: string | null; readonly age: WalkInAge | null
    /** A phone, or why there is none and somebody else to ring. */
    readonly phone: string | null; readonly noPhoneReason: string | null
    readonly secondContact: { readonly name: string; readonly phone: string } | null
  }
  readonly guardian: WalkInPerson | null; readonly noAdultReason: string | null
  /** The doctor's paper; null without one. */
  readonly outside: {
    readonly prescriberName: string; readonly facilityName: string | null; readonly prescriberPhone: string | null
    readonly writtenOn: string | null; readonly paperReference: string | null
  } | null
  readonly paperTestsNotTaken: number
  readonly tests: readonly { readonly catalogueItemId: string; readonly testedHere: boolean }[]
  readonly priority: 'routine' | 'urgent'; readonly clinicalNote: string | null
  /** What the patient, or a child's adult, said yes to. `tellDoctor` is null without a doctor's paper. */
  readonly agreed: { readonly tests: boolean; readonly tellDoctor: boolean | null; readonly collector: WalkInPerson | null }
}
export interface WalkInMade {
  readonly request: { readonly id: string; readonly number: string; readonly takenAt: string }
  readonly workItems: readonly { readonly id: string; readonly testName: string; readonly tube: string | null; readonly private: boolean }[]
  readonly bill: { readonly id: string; readonly number: string; readonly status: 'unpaid' | 'part_paid' | 'paid' | 'deferred' | 'void'; readonly dueKobo: number }
  readonly slip: { readonly tests: readonly string[]; readonly tellDoctor: boolean | null; readonly collector: WalkInPerson | null }
  readonly replayed?: boolean
}

/** What a walk-in has on the work list, beside who they are (`patient`) and the bill. The server writes the list in the order it is to be worked. */
export interface WalkInRow {
  readonly requestId: string
  /** "L-000123". */
  readonly number: string
  /** Null where the date of birth is known. */
  readonly age: WalkInAge | null
  readonly tube: string | null
  readonly private: boolean
  /** The sample can't be used: a new one is needed. */
  readonly takeAgain: boolean
  /** Sex or age was corrected after the result was typed. */
  readonly checkAgain: boolean
  readonly notForAge: boolean
  /** The sample may be someone else's: `asked` of this request's staff, or `named` by another request. */
  readonly swap: 'asked' | 'named' | null
  /** A result waits for its check with no flag on it, since `waitingCheckSince`. */
  readonly flagNotSet: boolean
  readonly waitingCheckSince: string | null
  /** Anything but null: the test was cancelled or ended. */
  readonly ended: unknown
  readonly call: WalkInCall | null
}
export interface WalkInCall { readonly about: string; readonly state?: string | null; readonly dueAt?: string | null; readonly lateAt?: string | null }

/** A sample as the laboratory wrote it down. What nobody answered is null. */
export interface WalkInSample {
  readonly collectedAt: string
  readonly drawnBy: string | null
  readonly fasting: string | null; readonly medicines: string | null; readonly pregnant: string | null; readonly lastPeriod: string | null
}
/** Whether a result may be given out to the patient, or to the adult with a child: null where it may, else the code that says why not. */
export interface GiveOut { readonly paper: string | null; readonly file: string | null }
export interface WalkInRequestTest {
  readonly workItemId: string; readonly testName: string; readonly private: boolean
  /** Not told by phone, and not given to somebody who collects it. */
  readonly sensitive?: boolean
  readonly valueFor?: ValueFor | null
  readonly tube: string | null
  readonly sample: WalkInSample | null
  readonly takeAgain: boolean; readonly checkAgain: boolean; readonly notForAge: boolean
  readonly ended: unknown
  readonly resultId: string | null; readonly resultVersion?: number | null
  readonly giveOut?: GiveOut | null
  /** It is talked over in private before the paper is given. */
  readonly privateTalkNeeded?: boolean
}
/** One request with everything that is known of it. */
export interface WalkInRequest {
  readonly request: {
    readonly id: string; readonly number: string; readonly takenAt: string; readonly takenBy?: string | null; readonly priority: string
    readonly outside: WalkInRequestInput['outside']; readonly clinicalNote: string | null
  }
  readonly detailsVersion: number
  readonly details: {
    readonly name: string; readonly phone: string | null
    readonly sex?: string | null; readonly dateOfBirth?: string | null; readonly age?: WalkInAge | null
    /** As old as they are today, where an age was typed: `age` stays what was said then. */
    readonly ageNow?: WalkInAge | null
    readonly secondContact?: { readonly name: string; readonly phone: string } | null
    readonly guardian: WalkInPerson | null
    /** Who may fetch the paper for them. */
    readonly collector?: WalkInPerson | null
    readonly noPhoneReason?: string | null; readonly noAdultReason?: string | null
    /** Null without a doctor's paper. */
    readonly tellDoctor?: boolean | null
    readonly doctorPhone?: string | null
  }
  /** Who it was made for, before anything was corrected. */
  readonly firstTyped?: { readonly name?: string | null; readonly sex?: string | null; readonly dateOfBirth?: string | null; readonly age?: WalkInAge | null } | null
  readonly tests: readonly WalkInRequestTest[]
  /** What was given out already, as it was written down. */
  readonly handOvers?: readonly HandOver[]
  readonly bill?: { readonly id: string; readonly number?: string; readonly status: WalkInMade['bill']['status']; readonly dueKobo: number; readonly refundDueKobo?: number
    /** A transfer that nobody has confirmed yet. */
    readonly pendingCheckKobo?: number } | null
  readonly laboratory?: { readonly name: string; readonly phone: string | null } | null
  /** The sample may be someone else's. */
  readonly swap?: string | null
}

/** A request as the search finds it, however old. */
export interface FoundRequest {
  readonly id: string; readonly number: string; readonly takenAt: string
  readonly name: string; readonly sex: string | null; readonly dateOfBirth: string | null; readonly age: WalkInAge | null
  /** The names of its tests. */
  readonly tests: readonly string[]
  /** Anything but null or false: all of it was cancelled or ended. */
  readonly ended: unknown
}
/** Newest first. */
export interface FoundRequests { readonly items: readonly FoundRequest[]; readonly nextPage: number | null }

/** The details of a request as they are right, all of them, also what didn't change. */
export interface CorrectDetailsInput extends Pick<WalkInRequestInput, 'patient' | 'guardian' | 'noAdultReason'> {
  readonly expectedVersion: number
  readonly doctorPhone: string | null; readonly tellDoctor: boolean | null; readonly collector: WalkInPerson | null
  /** They signed for it anew. */
  readonly slipSigned: boolean
  readonly reason: string
}
export interface DetailsCorrected {
  readonly version: number
  /** Their sex or age changed: these results are saved and checked again before they are given out. */
  readonly checkAgain: readonly string[]
  readonly notForAge: readonly string[]
  /** What was printed before shows the old details. */
  readonly reprintNeeded: boolean
  /** A result went out as a file before the phone number was changed. */
  readonly fileSentAt: string | null
  readonly replayed?: boolean
}

export interface CancelTestsInput { readonly workItemIds: readonly string[]; readonly reason: string }
export interface TestsCancelled {
  /** Off the bill, also when it was paid. */
  readonly linesTakenOff: readonly string[]
  /** Still on the bill: their sample was taken. */
  readonly linesStay: readonly string[]
  readonly refundDueKobo: number
  readonly replayed?: boolean
}

/** The whole request was made for somebody else. `criticalAnswers`: of each result that nobody had checked, whether it needs a doctor now. */
export interface WrongPersonInput { readonly reason: string; readonly criticalAnswers: readonly { readonly workItemId: string; readonly critical: boolean }[] }
export interface WrongPersonEnded {
  readonly ended: readonly string[]
  /** Those whose result was taken back. */
  readonly withdrawn: readonly string[]
  /** Those of them that had been marked as needing a doctor now, by whomever. Not every server says it yet. */
  readonly critical?: readonly string[]
  /** Nothing stays on the bill for a wrong person: every line comes off, the ones whose sample was taken as well. Older servers still say it. */
  readonly linesStay?: readonly string[]
  readonly refundDueKobo: number
  /** Asked from now on: whose sample it is. */
  readonly swapQuestion: boolean
  readonly replayed?: boolean
}

/** The samples of the ticked tests, taken in one press: all saved, or none. */
export interface TakeSamplesInput {
  /** `tube` only where another tube was used than the one listed; `specimenType` only where the server asks for it. */
  readonly samples: readonly { readonly workItemId: string; readonly specimenType: string | null; readonly tube: string | null }[]
  /** Only a time that somebody typed. Null is now, by the server's clock: never this device's. */
  readonly collectedAt: string | null
  readonly received: boolean; readonly receivedAt: string | null
  /** Each its own answer. `paperCompared` is null without a doctor's paper. */
  readonly personChecked: boolean; readonly slipSigned: boolean; readonly paperCompared: boolean | null
  /** Null: the one who is signed in. */
  readonly drawnBy: string | null
  readonly fasting: string | null; readonly medicines: string | null; readonly pregnant: string | null; readonly lastPeriod: string | null
}
export interface SamplesTaken {
  readonly tests: readonly { readonly workItemId: string; readonly accessionId: string; readonly accessionNumber: string; readonly specimen: string | null; readonly tube: string | null }[]
  /** Drawn more than 24 hours ago. */
  readonly lateSample: boolean
  readonly replayed?: boolean
}

export type NoGoodReason = 'haemolysed' | 'clotted' | 'too_little' | 'wrong_tube' | 'leaked_or_broken' | 'may_be_swapped' | 'too_old' | 'other'
export interface SampleNoGoodInput { readonly workItemIds: readonly string[]; readonly reason: NoGoodReason; readonly note: string | null }
export interface SampleNoGoodAnswer {
  readonly takeAgain: readonly string[]
  /** Other tests from the same tube. */
  readonly sameTube: readonly string[]
  /** "Could this sample be someone else's?" is to be answered. */
  readonly swapQuestion: boolean
  readonly replayed?: boolean
}

/** "Could this sample be someone else's?" With yes, whose: the results of those requests are held too, until it is settled there. */
export interface SwapAnswerInput { readonly answer: 'no' | 'yes'; readonly otherRequestIds: readonly string[]; readonly reason: string }
/** How the request stands now: `named` after a yes, and where another of its samples was marked since. */
export type SwapAnswered = { readonly swap?: WalkInRequest['swap'] } | undefined

export type CalledPerson = 'patient' | 'guardian' | 'outside_doctor' | 'hospital_doctor' | 'second_contact' | 'other'
export type CallHow = 'phone' | 'in_person' | 'message' | 'handed_on'
/**
 * Who hears the value of a result: `them`, the patient or the adult with a child; `in_person`, they too, and never by phone;
 * `doctor`, nobody but the doctor on the paper, as for a private test under 18.
 */
export type ValueFor = 'them' | 'in_person' | 'doctor'
/** Somebody who must be told something of a test, until they are reached. The server writes the list in the order to work through it. */
export interface LabCall {
  readonly requestId: string; readonly number: string
  readonly workItemId: string; readonly testName: string
  /** `critical`, `correction`, `ended` or `new_sample`; a critical one may have to be checked or released first (`state`). */
  readonly about: string; readonly state?: string | null
  /** The patient was warned before the check. */
  readonly warned: boolean
  /** The sample may be somebody else's: a critical result is a warning then, and of a changed one nothing is said yet. */
  readonly swapOpen: boolean
  /** Neither the test nor its result is said by phone. */
  readonly sensitive: boolean
  readonly valueFor?: ValueFor | null
  readonly since: string | null; readonly dueAt: string | null; readonly lateAt: string | null; readonly late: boolean
  readonly name: string
  readonly resultId: string | null; readonly resultVersion: number | null
  /** Whom to try, in this order. */
  readonly people: readonly { readonly person: CalledPerson; readonly name: string | null; readonly phone: string | null }[]
  /** What to say, word for word. `{phone}` stands for the laboratory's own number. */
  readonly say: readonly string[]
  readonly tries: number
  readonly lastTry: { readonly at: string; readonly person: string | null; readonly how: string } | null
  /** Who goes on with it, where it was handed on. */
  readonly carriedOnBy: string | null
}
export interface LabCalls { readonly items: readonly LabCall[] }
/** One call, try or message, or a call handed on. */
export interface LabCallInput {
  readonly about: string
  readonly tests: readonly { readonly workItemId: string; readonly resultId: string | null; readonly resultVersion: number | null }[]
  readonly how: CallHow
  /** Null for a call handed on. */
  readonly person: CalledPerson | null
  /** The patient, the adult with a child, or a doctor was spoken to. */
  readonly reached: boolean
  readonly identityChecked: boolean; readonly valueSaid: boolean; readonly readBack: boolean
  /** Null where it isn't asked. */
  readonly doctorIsContactingPatient: boolean | null; readonly testRepeated: boolean | null
  readonly carriedOnBy: string | null; readonly note: string | null
  /** Only where it is typed in later. */
  readonly happenedAt: string | null
}
/** What is still open on the request. */
export interface LabCallSaved { readonly calls: readonly LabCall[]; readonly replayed?: boolean }

export type HandOverForm = 'paper' | 'file'
export type HandOverTo = 'patient' | 'guardian' | 'collector'
export type PersonCheck = 'name' | 'date_of_birth_or_age' | 'phone' | 'request_number'
export type HandOverWay = 'whatsapp' | 'email' | 'other'
export type HandOverAddress = 'number_on_request' | 'other_address'
/** One result given out, or several on one paper. On paper `way`, `sentTo`, `personPresent` and `addressReadBack` are null. */
export interface HandOverInput {
  readonly form: HandOverForm; readonly to: HandOverTo
  /** At least two. */
  readonly checked: readonly PersonCheck[]
  readonly privateTalk: boolean
  readonly way: HandOverWay | null; readonly sentTo: HandOverAddress | null
  readonly personPresent: boolean | null; readonly addressReadBack: boolean | null
  /** The versions looked at: a newer one is refused. */
  readonly results: readonly { readonly workItemId: string; readonly resultId: string; readonly resultVersion: number }[]
  /** Only where it is typed in later. */
  readonly happenedAt: string | null
}
/** What was written down when the sample was taken. Null is what nobody answered; a file leaves the medicines, the pregnancy and the last period out. */
export interface HandOverSample {
  readonly collectedAt?: string | null; readonly receivedAt?: string | null; readonly drawnBy?: string | null
  readonly fasting?: string | null; readonly medicines?: string | null; readonly pregnant?: string | null; readonly lastPeriod?: string | null
}
/** One result as it is given out. `linesAbove` and `lines` are the sentences that belong to it, ready to print. */
export interface HandOverResult {
  readonly workItemId: string; readonly testName: string
  readonly resultType: 'numeric' | 'text'; readonly numericValue: number | null; readonly textValue: string | null
  readonly unit: string | null; readonly referenceRange: string | null; readonly abnormalFlag: LabAbnormalFlag
  readonly sample?: HandOverSample | null
  readonly checkedBy?: string | null; readonly checkedAt?: string | null; readonly releasedBy?: string | null; readonly releasedAt?: string | null
  readonly linesAbove?: readonly string[]; readonly lines?: readonly string[]
  /** It was given out before. Its sentence stands in `linesAbove`. */
  readonly copyOf?: { readonly firstGivenAt: string } | null
}
/** Everything the paper or the file may say. A file's has no doctor. */
export interface HandOverContent {
  readonly laboratory: { readonly name: string; readonly phone: string | null }
  readonly request: { readonly number: string; readonly takenAt: string; readonly doctor?: string | null }
  readonly person: { readonly name: string; readonly sex: string | null; readonly dateOfBirth: string | null; readonly age: WalkInAge | null }
  /** Sentences for the top of the page, above everything. */
  readonly top?: readonly string[]
  readonly results: readonly HandOverResult[]
  readonly notices: readonly string[]
}
/** Written down. Sent again with its key it is looked at again: then `content` is null where it may not be given out any more, and `refusal` says why. */
export interface HandedOver {
  readonly handOverId: string; readonly handedOverAt: string
  readonly refusal: string | null; readonly content: HandOverContent | null
  readonly bill?: { readonly dueKobo: number } | null
  readonly replayed?: boolean
}
/** A hand-over as the request lists it. */
export interface HandOver {
  readonly id: string
  readonly at: string; readonly recordedAt: string; readonly typedLater: boolean
  readonly by: string | null
  readonly form: HandOverForm; readonly to: HandOverTo
  readonly way: HandOverWay | null; readonly sentTo: HandOverAddress | null
  readonly workItemIds?: readonly string[]; readonly testNames: readonly string[]
  readonly wrongAddress: { readonly at: string; readonly by: string | null } | null
}

/** How old they are today, where no date of birth is known. What was typed then is for the box it is corrected in. */
export const ageOf = ({ age, ageNow }: WalkInRequest['details']): WalkInAge | null => ageNow ?? age ?? null
/** "5 days", "1 month", "34 years". */
export const ageText = ({ value, unit }: WalkInAge): string => `${value} ${value === 1 ? unit.slice(0, -1) : unit}`

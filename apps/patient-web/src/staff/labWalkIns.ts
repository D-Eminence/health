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
export interface WalkInAge { readonly value: number; readonly unit: AgeUnit }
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
export interface WalkInRequestTest {
  readonly workItemId: string; readonly testName: string; readonly private: boolean
  readonly tube: string | null
  readonly sample: WalkInSample | null
  readonly takeAgain: boolean; readonly checkAgain: boolean; readonly notForAge: boolean
  readonly ended: unknown
  readonly resultId: string | null
}
/** One request with everything that is known of it. */
export interface WalkInRequest {
  readonly request: {
    readonly id: string; readonly number: string; readonly takenAt: string; readonly priority: string
    readonly outside: WalkInRequestInput['outside']; readonly clinicalNote: string | null
  }
  readonly detailsVersion: number
  readonly details: {
    readonly name: string; readonly phone: string | null
    readonly sex?: string | null; readonly dateOfBirth?: string | null; readonly age?: WalkInAge | null
    readonly secondContact?: { readonly name: string; readonly phone: string } | null
    readonly guardian: WalkInPerson | null
  }
  readonly tests: readonly WalkInRequestTest[]
  readonly laboratory?: { readonly name: string; readonly phone: string | null } | null
  /** The sample may be someone else's. */
  readonly swap?: string | null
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

export type CalledPerson = 'patient' | 'guardian' | 'outside_doctor' | 'hospital_doctor' | 'second_contact' | 'other'
export type CallHow = 'phone' | 'in_person' | 'message' | 'handed_on'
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

/** "5 days", "1 month", "34 years". */
export const ageText = ({ value, unit }: WalkInAge): string => `${value} ${value === 1 ? unit.slice(0, -1) : unit}`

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
    readonly secondContact?: { readonly name: string; readonly phone: string } | null
    readonly guardian: WalkInPerson | null
  }
  readonly tests: readonly WalkInRequestTest[]
}

/** The samples of the ticked tests, taken in one press: all saved, or none. */
export interface TakeSamplesInput {
  /** `tube` only where another tube was used than the one listed; `specimenType` only where the server asks for it. */
  readonly samples: readonly { readonly workItemId: string; readonly specimenType: string | null; readonly tube: string | null }[]
  readonly collectedAt: string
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

/** "5 days", "1 month", "34 years". */
export const ageText = ({ value, unit }: WalkInAge): string => `${value} ${value === 1 ? unit.slice(0, -1) : unit}`

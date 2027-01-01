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

/** "5 days", "1 month", "34 years". */
export const ageText = ({ value, unit }: WalkInAge): string => `${value} ${value === 1 ? unit.slice(0, -1) : unit}`

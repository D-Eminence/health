import { ageInYears, formatDate } from '@hid/ui/display'
import type { LabAccession, LabExecution, LabResult, LabWorkItem } from '../../../staff/api'
import { ageOf, ageText, type WalkInAge, type WalkInRequest, type WalkInRow } from '../../../staff/labWalkIns'
import { WITHDRAWN } from '../../../staff/labWithdrawal'
import { patientLabel } from '../parts/routedWork'
import { babysAge } from './walkInForm'

/*
 * Where a lab request is, in the lab's own words, mapped in this one place from what Lab sends: the work item (its
 * accession, its samples' statuses) and, once the backend sends them on the work item (docs/POINT_OF_CARE_SPEC.md §4),
 * the statuses of its tests and results. The record page maps the same way from the accession it reads.
 *
 *   Waiting for sample  no accession yet, or its sample still to be taken (required; rejected: take another)
 *   Testing             sample taken (collected: receive it), received (start the test) or a test running
 *   Enter results       a test finished and has no result yet
 *   Check & release     a result entered (to verify) or verified (to release)
 *   Done                every result released (or Lab says the work is completed), or withdrawn with no other sample waiting
 */

export type LabStage = 'collect' | 'testing' | 'enter' | 'check' | 'done'
export const STAGES: readonly LabStage[] = ['collect', 'testing', 'enter', 'check', 'done']
export const STAGE_LABEL: Readonly<Record<LabStage, string>> = {
  collect: 'Waiting for sample', testing: 'Testing', enter: 'Enter results', check: 'Check & release', done: 'Done',
}

/**
 * What a lab work item may carry beyond today's fields (proposed, §4): the statuses of its tests and results, so the work
 * list can say the stage.
 */
interface LabRequestFields {
  /**
   * Why the test was asked for: the clinical information written on the EHR request (by a doctor, a clinician or the lab:
   * each may write a lab request), which Lab keeps on the work item (lab.work_items.clinical_indication). Proposed for the
   * work list (hid-system#162); today's Lab does not send it.
   */
  readonly clinicalIndication?: string | null
  /** The doctor's request that asked for several tests together (hid-system ORD-6), on this facility's own work; null for a test asked for by itself. */
  readonly requestGroupId?: string | null
  readonly executionStatuses?: readonly LabExecution['status'][]
  readonly resultStatuses?: readonly LabResult['status'][]
  readonly releasedAt?: string | null
  /**
   * Lab's own answer to "is there work left on this request": false once every test it asks for has a released result
   * that was not withdrawn, or nothing is left to do as it was. Proposed only; today's Lab neither computes nor sends it (its list is ordered
   * by when the work was accepted).
   */
  readonly openWork?: boolean
}
const fields = (item: object) => item as LabRequestFields

/** Somebody who walked in, without an order on Health ID: their request at this laboratory's counter. */
export const walkInOf = (item: LabWorkItem): WalkInRow | null => item.walkIn ?? null
/** The request made at the counter, with every test asked for together. */
export const requestOf = (item: LabWorkItem) => item.walkIn ? { id: item.walkIn.requestId, number: item.walkIn.number } : null

/**
 * The other tests on the list that were asked for together with this one, by a walk-in's request or by a doctor's. Those of a
 * doctor's request keep a card each on the list, as each has its own bill.
 */
export function askedTogether(item: LabWorkItem, items: readonly LabWorkItem[]): LabWorkItem[] {
  const key = (of: LabWorkItem) => requestOf(of)?.id ?? fields(of).requestGroupId ?? null
  const own = key(item)
  return own === null ? [] : items.filter(other => other.id !== item.id && key(other) === own)
}

/**
 * The other tests on the list that this patient had sent to the lab on the same day. After a mix-up they are doubted too:
 * tests asked for one by one, as doctors do until requests are grouped, say nothing of each other.
 */
export function sentSameDay(item: LabWorkItem, items: readonly LabWorkItem[]): LabWorkItem[] {
  const day = (of: LabWorkItem) => formatDate(of.acceptedAt, '')
  const own = day(item)
  // Nobody who walked in has a patient here: without one, other people's tests would count as theirs.
  return own === '' || !item.patientId ? [] : items.filter(other => other.id !== item.id && other.patientId === item.patientId && day(other) === own)
}

export const releasedAtOf = (item: LabWorkItem) => fields(item).releasedAt ?? null
/** The request's clinical information, or null when Lab sent none. */
export const clinicalIndicationOf = (item: LabWorkItem): string | null => {
  const written = fields(item).clinicalIndication
  return typeof written === 'string' && written.trim() ? written.trim() : null
}

/** The facts a stage is decided from. */
export interface StageFacts {
  readonly accessioned: boolean
  readonly specimens: readonly string[]
  readonly executions: readonly LabExecution['status'][]
  readonly results: readonly LabResult['status'][]
  /** Lab's own status of the work item, when there is one. */
  readonly status?: string
  /** Lab's openWork, when it sends it: false means every test has its released result. */
  readonly open?: boolean
  /** Whether the tests' statuses were known (read on the record, or sent on the work item): false on today's work list. */
  readonly testsKnown?: boolean
}

const FINISHED_WORK: ReadonlySet<string> = new Set(['completed', 'resulted', 'released', 'reported'])

/** The stage, from the facts. Checked in this order so the most urgent unfinished step wins. */
export function stageFrom(facts: StageFacts): LabStage {
  // A withdrawn result closes its test: Lab takes no other result on it, and none of it is left to give.
  const results = facts.results.filter(status => status !== 'entered_in_error')
  const withdrawn = facts.results.length - results.length
  if (results.some(status => status === 'entered_unverified' || status === 'verified_not_released')) return 'check'
  if (facts.executions.filter(status => status === 'completed').length > facts.results.length) return 'enter'
  if (facts.executions.includes('in_progress')) return 'testing'
  if (results.length > 0 && results.every(status => status === 'released')) return 'done'
  if (facts.status && FINISHED_WORK.has(facts.status.toLowerCase())) return 'done'
  if (facts.open === false) return 'done'
  if (withdrawn > 0 && !facts.specimens.some(status => status === 'required' || status === 'collected')
    && facts.specimens.filter(status => status === 'received').length <= facts.executions.length) return 'done'
  if (!facts.accessioned) return 'collect'
  if (facts.specimens.some(status => status === 'collected' || status === 'received')) return 'testing'
  return 'collect'
}

/** A work item's facts, as the work list reads it. */
export function factsOfItem(item: LabWorkItem): StageFacts {
  return {
    accessioned: Boolean(item.accessionId), specimens: item.specimenStatuses ?? [],
    executions: fields(item).executionStatuses ?? [], results: fields(item).resultStatuses ?? [], status: item.status,
    open: fields(item).openWork, testsKnown: Array.isArray(fields(item).executionStatuses),
  }
}

export function stageOf(item: LabWorkItem): LabStage {
  if (item.walkIn?.ended) return 'done'
  // Their last sample can't be used: whatever was done with it, a new one comes first.
  return item.walkIn?.takeAgain ? 'collect' : stageFrom(factsOfItem(item))
}

/** Whether nothing is left to do on the request because the laboratory withdrew its result: there is no result to give. */
export const withdrawnItem = (item: LabWorkItem): boolean => item.withdrawn === true && stageOf(item) === 'done'

/** Of a walk-in's test that is over without a result of its own. */
export const ENDED = 'Cancelled or ended'
/** The request's stage in the words of the lists. */
export const stageText = (item: LabWorkItem): string => withdrawnItem(item) ? WITHDRAWN : item.walkIn?.ended ? ENDED : STAGE_LABEL[stageOf(item)]

/**
 * Whether the work list says this item's stage past the sample: its tests' or results' statuses, or Lab's openWork
 * (proposed, POINT_OF_CARE_SPEC §4; today's list sends none of them, so it can't tell which results are released).
 */
export const listSaysStage = (item: LabWorkItem): boolean => Array.isArray(fields(item).executionStatuses)
  || Array.isArray(fields(item).resultStatuses) || typeof fields(item).openWork === 'boolean'

/** An accession's facts, as the record page reads it: its samples and each received sample's tests and results. */
export function factsOfRecord(accession: LabAccession | null, executions: readonly LabExecution[], status?: string): StageFacts {
  return {
    accessioned: accession !== null, specimens: accession?.specimens.map(specimen => specimen.status) ?? [],
    executions: executions.map(execution => execution.status),
    results: executions.flatMap(execution => execution.result ? [execution.result.status] : []), status,
  }
}

/** The one next thing to do at this stage, in a word or two: the card's button. */
export function nextAction(stage: LabStage, facts: StageFacts, paymentFirst: boolean): string {
  switch (stage) {
    // Nothing can be collected until the sample is registered (its accession made): the card names the step it opens on.
    // Every sample rejected: there is nothing to collect, and the request says what to do instead.
    case 'collect': return facts.accessioned && facts.specimens.length > 0 && facts.specimens.every(status => status === 'rejected')
      ? 'See rejected sample' : paymentFirst ? 'Take payment' : facts.accessioned ? 'Collect sample' : 'Register sample'
    case 'testing':
      if (facts.executions.includes('in_progress')) return 'Finish test'
      if (facts.specimens.includes('collected')) return 'Receive sample'
      // The work list doesn't say whether a received sample's test has started, finished or has its result: the card
      // opens the request, which reads them, instead of naming a step that may be done.
      return facts.testsKnown === false ? 'Continue' : 'Start test'
    case 'enter': return 'Enter results'
    case 'check': return 'Check & release'
    case 'done': return 'Give result'
  }
}

// ------------------------------------------------------------------ person --
/** Who the request is for, as every lab screen shows it. */
export interface LabPerson {
  readonly name: string
  /** "34 y", or a baby's in months or days: from the date of birth, or the age a walk-in gave. */
  readonly age: string | null
  readonly sex: string | null
  readonly dateOfBirth: string | null
  /** The Health ID line: "ending 1234", or that there is none. */
  readonly hidText: string
}

/** In whole years: as a walk-in said it, or from the date of birth. Null when neither is known. */
export const wholeYears = (said: WalkInAge | null | undefined, dateOfBirth: string | null | undefined): number | null =>
  said ? said.unit === 'years' ? said.value : Math.floor(said.value / (said.unit === 'months' ? 12 : 366)) : dateOfBirth ? ageInYears(dateOfBirth) : null
/** Under 18, or of an age nobody knows with an adult named for them, or with a word why there is none. */
export function isChild({ details }: WalkInRequest): boolean {
  const years = wholeYears(ageOf(details), details.dateOfBirth)
  return years === null ? details.guardian != null || Boolean(details.noAdultReason) : !(years >= 18)
}
export const yearsOf = (item: LabWorkItem) => wholeYears(item.walkIn?.age, item.patient?.dateOfBirth)
/** Whom pregnancy and the last period are asked of. */
export const mayBePregnant = (sex: string | null, years: number | null) => sex?.toLowerCase() === 'female' && (years === null || (years >= 10 && years <= 55))

/** "34 y", or a baby's in months or days: from the date of birth, or the age a walk-in gave. */
export function ageWords(said: WalkInAge | null | undefined, dateOfBirth: string | null | undefined): string | null {
  const years = wholeYears(said, dateOfBirth)
  return said && said.unit !== 'years' ? ageText(said) : babysAge(dateOfBirth ?? null) ?? (years === null ? null : `${years} y`)
}

export const sexWord = (sex: string | null | undefined) => sex ? sex.replace(/^./, letter => letter.toUpperCase()) : null

export function personOf(item: LabWorkItem): LabPerson {
  const patient = item.patient
  return {
    name: patient?.fullName ?? patientLabel(item), age: ageWords(item.walkIn?.age, patient?.dateOfBirth), sex: sexWord(patient?.sex),
    dateOfBirth: patient?.dateOfBirth ?? null,
    // Routed work's Health ID comes from the sending facility; own work carries no patient details until the backend sends them.
    hidText: item.walkIn ? 'No Health ID' : patient?.healthIdLast4 ? `Health ID ending ${patient.healthIdLast4}`
      : item.orderRoute ? 'Health ID not sent' : 'Health ID not shown',
  }
}

/** "34 y · Female", or null when neither is known. */
export function ageSex(person: LabPerson): string | null {
  return [person.age, person.sex].filter(Boolean).join(' · ') || null
}

/** How long the request has waited since it was accepted: "12 min", "2 h 5 min", "3 days". */
export function waitedText(acceptedAt: string | null | undefined, now = Date.now()): string | null {
  if (!acceptedAt) return null
  const at = Date.parse(acceptedAt)
  if (Number.isNaN(at)) return null
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
  const days = Math.floor(minutes / (24 * 60))
  return `${days} day${days === 1 ? '' : 's'}`
}

/** Stat and urgent first, then the longest waiting. */
export function byUrgencyThenWait<T>(items: readonly T[], priorityOf: (item: T) => string | null | undefined, acceptedOf: (item: T) => string | null | undefined): T[] {
  const rank = (item: T) => ({ stat: 0, asap: 1, urgent: 2 } as Record<string, number>)[(priorityOf(item) ?? '').toLowerCase()] ?? 3
  const time = (item: T) => { const at = Date.parse(acceptedOf(item) ?? ''); return Number.isNaN(at) ? Infinity : at }
  return [...items].sort((a, b) => rank(a) - rank(b) || time(a) - time(b))
}

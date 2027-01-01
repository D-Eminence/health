import { formatPhone } from '@hid/ui/display'
import { staffApi } from '../../../staff/api'
import type { WalkInRequest, WalkInRequestTest } from '../../../staff/labWalkIns'
import type { WorkItemBill } from '../commerce/api'
import { waitingForCheckKobo } from '../commerce/billState'
import { naira } from '../commerce/money'
import { useCommerceRead } from '../commerce/useCommerceRead'
import type { SampleLabel } from './labPrint'
import { stampText } from './labText'
import { ageSex, type LabPerson } from './stage'
import { walkInAnswer } from './walkInAnswer'

/** The reads of a request, counted as they are asked for. */
let reads = 0
const asked = new WeakMap<WalkInRequest, number>()
/** This moment among the reads: what is saved now is in those asked for later, and may not be in those on their way. */
export const readsSoFar = () => reads
export const readSince = (request: WalkInRequest, moment: number) => (asked.get(request) ?? 0) > moment

export async function readWalkInRequest(facilityId: string, requestId: string, signal?: AbortSignal) {
  const turn = ++reads
  const answer = await walkInAnswer(staffApi.labWalkInRequest(facilityId, requestId, signal))
  if (answer.ok) asked.set(answer.data, turn)
  return answer
}

/** One request made at the counter, with everything that is known of it; null reads nothing. */
export function useWalkInRequest(facilityId: string, requestId: string | null) {
  return useCommerceRead<WalkInRequest>(requestId ? `walk-in-request:${facilityId}:${requestId}` : null,
    signal => readWalkInRequest(facilityId, requestId!, signal))
}

/** Whom the laboratory rings about a request: the patient's number, or else the other person's they gave. */
export function numberToCall({ details }: WalkInRequest): string | null {
  if (details.phone) return formatPhone(details.phone)
  return details.secondContact ? `${details.secondContact.name}, ${formatPhone(details.secondContact.phone)}` : null
}

/** Its sample is still to be taken: none yet, or the last one can't be used. */
export const waitsForSample = (test: WalkInRequestTest) => !test.ended && (test.takeAgain || test.sample === null)

export interface Tube { readonly key: string; readonly tube: string | null; readonly tests: readonly WalkInRequestTest[] }
/** The tests by the tube they share, in the order they were asked for. Samples taken at two times are two tubes. */
export function byTube(tests: readonly WalkInRequestTest[]): Tube[] {
  const tubes = new Map<string, { tube: string | null; tests: WalkInRequestTest[] }>()
  for (const test of tests) {
    // Nothing is known to share a tube that isn't named.
    const key = JSON.stringify([test.tube ?? test.workItemId, test.takeAgain || !test.sample ? null : Date.parse(test.sample.collectedAt)])
    const tube = tubes.get(key)
    if (tube) tube.tests.push(test)
    else tubes.set(key, { tube: test.tube, tests: [test] })
  }
  return [...tubes].map(([key, tube]) => ({ key, ...tube }))
}

/** The tests in the tube of one of them, without those that are over or wait for a new sample. */
export const tubeOf = (tests: readonly WalkInRequestTest[], workItemId: string) =>
  byTube(tests.filter(test => test.sample && !test.ended && !waitsForSample(test)))
    .find(({ tests: inTube }) => inTube.some(test => test.workItemId === workItemId))?.tests ?? []

/** One label for each tube: who, the tests in it, the tube, the request's number and when it was taken. */
export const tubeLabels = (request: WalkInRequest, person: LabPerson, tests: readonly WalkInRequestTest[]): SampleLabel[] =>
  byTube(tests.filter(test => test.sample && !waitsForSample(test))).map(({ key, tube, tests: inTube }) => ({
    key, name: person.name, ageSex: ageSex(person), test: inTube.map(test => test.testName).join(', '), tube,
    requestNumber: request.request.number, date: stampText(inTube[0]!.sample!.collectedAt),
  }))

/** The bill of a request, as the payment pages take one; null where nothing is on one. */
export const billOf = ({ bill }: WalkInRequest): NonNullable<WorkItemBill> | null => bill && bill.status !== 'void'
  ? { billId: bill.id, status: bill.status, dueKobo: bill.dueKobo, ...(bill.pendingCheckKobo ? { pendingCheckKobo: bill.pendingCheckKobo } : {}) } : null

/** What is still to pay, as the bill was last read: said beside the request, and never in the way of the sample or the result. */
export function owed(bill: NonNullable<WorkItemBill>): string {
  const waiting = waitingForCheckKobo(bill)
  const due = bill.dueKobo > 0 ? bill.status === 'part_paid' ? `Part paid, ${naira(bill.dueKobo)} left.` : `Unpaid: ${naira(bill.dueKobo)}.` : ''
  return [due, waiting > 0 ? `${naira(waiting)} by transfer isn’t confirmed yet.` : ''].filter(Boolean).join(' ')
}

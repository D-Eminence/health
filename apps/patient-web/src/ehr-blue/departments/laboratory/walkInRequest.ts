import { formatPhone } from '@hid/ui/display'
import { staffApi } from '../../../staff/api'
import type { WalkInRequest, WalkInRequestTest } from '../../../staff/labWalkIns'
import { useCommerceRead } from '../commerce/useCommerceRead'
import type { SampleLabel } from './labPrint'
import { stampText } from './labText'
import { ageSex, type LabPerson } from './stage'
import { walkInAnswer } from './walkInAnswer'

/** One request made at the counter, with everything that is known of it; null reads nothing. */
export function useWalkInRequest(facilityId: string, requestId: string | null) {
  return useCommerceRead<WalkInRequest>(requestId ? `walk-in-request:${facilityId}:${requestId}` : null,
    signal => walkInAnswer(staffApi.labWalkInRequest(facilityId, requestId!, signal)))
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
    const key = JSON.stringify([test.tube ?? test.workItemId, test.takeAgain ? null : test.sample?.collectedAt ?? null])
    const tube = tubes.get(key)
    if (tube) tube.tests.push(test)
    else tubes.set(key, { tube: test.tube, tests: [test] })
  }
  return [...tubes].map(([key, tube]) => ({ key, ...tube }))
}

/** The tests in the tube of one of them, without those that are over or wait for a new sample. */
export const tubeOf = (tests: readonly WalkInRequestTest[], workItemId: string) =>
  byTube(tests.filter(test => test.sample && !waitsForSample(test) && (!test.ended || test.workItemId === workItemId)))
    .find(({ tests: inTube }) => inTube.some(test => test.workItemId === workItemId))?.tests ?? []

/** One label for each tube: who, the tests in it, the tube, the request's number and when it was taken. */
export const tubeLabels = (request: WalkInRequest, person: LabPerson, tests: readonly WalkInRequestTest[]): SampleLabel[] =>
  byTube(tests.filter(test => test.sample && !waitsForSample(test))).map(({ key, tube, tests: inTube }) => ({
    key, name: person.name, ageSex: ageSex(person), test: inTube.map(test => test.testName).join(', '), tube,
    requestNumber: request.request.number, date: stampText(inTube[0]!.sample!.collectedAt),
  }))

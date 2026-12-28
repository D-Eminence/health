import type { Facility } from './api'

/** What the staff frame adds after the name of a facility of the sealed QA tenant. */
export const TEST_FACILITY_SUFFIX = ' · Test facility'

/**
 * " · Test facility" for a facility Identity marks `sealed: 'qa'` (QA item 17, hid-system #433), and nothing for any
 * other: 'demo' keeps what the demo facilities show today, and null or no `sealed` (an Identity before #433) adds
 * nothing. Read from the served field only, never from facility ids or the site's address.
 */
export function testFacilitySuffix(facility: Pick<Facility, 'sealed'> | null | undefined): string {
  return facility?.sealed === 'qa' ? TEST_FACILITY_SUFFIX : ''
}

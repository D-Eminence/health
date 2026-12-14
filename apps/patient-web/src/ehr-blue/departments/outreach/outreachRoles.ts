import type { Facility } from '../../../staff/api'

/*
 * The roles that make a membership an outreach group's (open sign-up on outreach.), not a hospital's. A module of its
 * own, with no other code, so offlineStart.ts (loaded with the staff app) can tell the two apart. Copy only: Outreach
 * decides every request.
 */

/** The roles of an outreach group's own members (organiser and volunteers). */
export const OUTREACH_GROUP_ROLES: ReadonlySet<string> = new Set(['outreach_organiser', 'outreach_volunteer'])

/** Whether the working facility is an outreach group (not a hospital), as its roles say. Copy only: Outreach decides. */
export function isOutreachGroup(facility: Pick<Facility, 'roles'> | undefined): boolean {
  return facility?.roles.some(role => OUTREACH_GROUP_ROLES.has(role)) ?? false
}

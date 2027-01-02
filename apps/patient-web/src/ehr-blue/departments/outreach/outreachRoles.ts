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

/** A hospital's or clinic's administrators: the person who signed it up, before and after support has checked it, and an admin they added. */
const FACILITY_ADMINS: ReadonlySet<string> = new Set(['org_admin', 'org_admin_awaiting_review', 'admin'])

/** Whether the membership is a hospital's or clinic's administrator. Copy only: Identity decides every request. */
export function isFacilityAdmin(facility: Pick<Facility, 'roles'> | undefined): boolean {
  return facility?.roles.some(role => FACILITY_ADMINS.has(role)) ?? false
}

/**
 * Whether Export is theirs (owner, 30 Dec 2026: only the person who runs the account, never a volunteer or an
 * enumerator): an outreach group's organiser, or a hospital's administrator. Everyone else registers and reads as before.
 */
export function mayExportRegistrations(facility: Pick<Facility, 'roles'> | undefined): boolean {
  const roles = facility?.roles ?? []
  return isOutreachGroup(facility) ? roles.includes('outreach_organiser') : roles.some(role => FACILITY_ADMINS.has(role))
}

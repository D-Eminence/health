import { isHidApiError, plainErrorText } from '@hid/http'
import { HUB_UNAVAILABLE } from '../../partner/words'
import type { AdminEvent } from './types'

/**
 * What the admin console's Partner Hub pages say (the owner's rules): plain words, no codes, no internal ids, never the
 * word for what an account is allowed to do, and no reference numbers.
 */

export { HUB_UNAVAILABLE }

/** A refused partner admin route (403 `PERMISSION_DENIED`, section 7). */
export const NOT_YOUR_ROLE = 'Your roles don’t include this. Ask a Super Admin if you need it.'

/** The minimum reasons (section 10): an adjustment 5 characters, a reversal 10, a duplicate review 10. */
export const ADJUSTMENT_REASON_MIN = 5
export const REVERSAL_REASON_MIN = 10
export const DUPLICATE_REASON_MIN = 10

const CODES: Readonly<Record<string, string>> = {
  PERMISSION_DENIED: NOT_YOUR_ROLE,
  PLATFORM_SESSION_REQUIRED: 'Your sign-in has ended. Sign in again to continue.',
  VALIDATION_FAILED: 'Check the details marked below.',
  IDEMPOTENCY_KEY_REQUIRED: 'Something went wrong. Try again.',
  IDEMPOTENCY_KEY_REUSED: 'Something went wrong. Try again.',
  VERSION_CONFLICT: 'Someone else changed this just now. Close this, reload the page and make your change again.',
  IF_MATCH_REQUIRED: 'Reload the page, then make your change again.',
  MEMBER_NOT_FOUND: 'That partner was not found. Reload the list.',
  LEAD_NOT_FOUND: 'That facility was not found. Reload the list.',
  SERVICE_NOT_FOUND: 'That service was not found. Reload the page.',
  CATEGORY_NOT_FOUND: 'That kind of facility was not found. Reload the page.',
  RULE_NOT_FOUND: 'That rate was not found. Reload the page.',
  COMMISSION_NOT_FOUND: 'That commission was not found. Reload the list.',
  PAYMENT_NOT_FOUND: 'That payment was not found. Reload the list.',
  AGREEMENT_NOT_FOUND: 'That agreement version was not found. Reload the list.',
  ORGANIZATION_NOT_FOUND: 'That Health ID customer was not found. Choose the facility again.',
  REPORT_NOT_FOUND: 'That report is not available.',
  ALREADY_ACCEPTED: 'This partner has already joined, so the invitation can’t be sent again and the email can’t be changed.',
  EMAIL_IN_USE: 'Another partner already uses this email address.',
  QA_ADDRESS_REQUIRED: 'A test partner needs one of the test team’s email addresses.',
  PARENT_NOT_ACTIVE_MASTER: 'Choose an active master partner for this field agent. A test field agent works for a test master partner, and a real one for a real master partner.',
  MASTER_HAS_AGENTS: 'This master partner still has field agents. Choose what happens to them first.',
  INVITE_LIMIT: 'No more invitations can be sent for now. Try again tomorrow.',
  POTENTIAL_DUPLICATE: 'This facility may already be registered. Check the list, or give a reason to register it anyway.',
  NAME_IN_USE: 'That name is already used. Choose another.',
  RULE_EXISTS: 'This partner already has a rate for this service and kind. Change that rate instead.',
  OVERRIDE_REQUIRES_MASTER: 'Only a master partner can earn on their team’s facilities.',
  RATE_TOTAL_EXCEEDS_100: 'The rates for this service would add up to more than 100%. Lower one of them.',
  ORGANIZATION_ALREADY_ATTRIBUTED: 'Another partner’s facility is already linked to this Health ID customer.',
  LINK_MISMATCH: 'That facility does not belong to the chosen Health ID customer.',
  APPLICATION_NOT_APPROVED: 'That application is not approved yet.',
  QA_SIDE_MISMATCH: 'Test accounts and real accounts can’t be mixed here. Choose another.',
  CATEGORY_INACTIVE: 'That kind of facility is no longer offered. Choose another.',
  SERVICE_INACTIVE: 'One of the services is no longer offered. Choose the services again.',
  MEMBER_INACTIVE: 'That partner’s access is not active. Choose someone else.',
  DATE_IN_FUTURE: 'The date can’t be later than today.',
  SERVICE_NOT_ON_LEAD: 'This facility does not take that service. Add the service to the facility first.',
  NO_DIRECT_RATE: 'The partner has no rate for this service on that date. Add a rate first.',
  COMMISSION_TOTAL_EXCEEDS_AMOUNT: 'The commissions would be more than the sale. Check the rates.',
  PREVIEW_STALE: 'The rates changed since the preview. Check the new figures, then record the sale again.',
  REFERENCE_IN_USE: 'That reference is already used. Check the reference.',
  ADJUSTMENT_BELOW_ALLOCATED: 'Part of this commission has already been paid. It can’t be lowered below what was paid.',
  COMMISSION_NOT_ELIGIBLE: 'One of the chosen commissions can’t take this payment. Choose again.',
  PAYMENT_EXCEEDS_OUTSTANDING: 'The payment is more than this partner is owed.',
  PAYMENT_ALREADY_REVERSED: 'This payment was already reversed.',
  AGREEMENT_VERSION_EXISTS: 'That version number is already used. Choose another.',
  AGREEMENT_ALREADY_ACTIVE: 'This version is already active.',
  AGREEMENT_SEQUENCE: 'An earlier version must be activated first.',
  REPORT_TOO_LARGE: 'This report is too large. Narrow the dates or filters and try again.',
}

const STATUSES: Readonly<Partial<Record<number, string>>> = {
  403: NOT_YOUR_ROLE,
  412: CODES.VERSION_CONFLICT,
  500: 'Something went wrong. Try again.',
  502: HUB_UNAVAILABLE,
  503: HUB_UNAVAILABLE,
  504: HUB_UNAVAILABLE,
}

/**
 * A resend refused because a field agent's master is not active (contract 5.2, `admin_invitation_resend`): the side of
 * the team has nothing to do with it there, so it gets words of its own.
 */
export const RESEND_CODES: Readonly<Record<string, string>> = {
  PARENT_NOT_ACTIVE_MASTER: 'This field agent’s master partner is not active, so the invitation can’t be sent. Move them to an active master partner’s team, or let them work on their own, then send it again.',
}

/** The words for a refusal on a Partner Hub admin page: the page's own words for a code, the hub's words, or `fallback`. */
export function hubProblem(error: unknown, fallback: string, codes: Readonly<Record<string, string>> = {}): string {
  // A 503 is the hub not open (or down), whatever its code; the gateway answers UPSTREAM_UNAVAILABLE (section 3).
  if (isHidApiError(error) && error.status === 503) return HUB_UNAVAILABLE
  return plainErrorText(error, fallback, { codes: { ...CODES, ...codes }, statuses: STATUSES })
}

/** Plain words for a field the server refused (`errors: [{field, messages}]`), never the server's own text. */
const FIELD_WORDS: Readonly<Record<string, string>> = {
  email: 'Enter a valid email address.', contactEmail: 'Enter a valid email address.', supportEmail: 'Enter a valid email address.',
  phone: 'Enter a valid phone number.', contactPhone: 'Enter a valid phone number.',
  amountKobo: 'Enter an amount in naira, more than nothing.', reason: 'Give a longer reason.',
  registeredOn: 'Enter a date no later than today.', transactionDate: 'Enter a date no later than today.',
  paymentDate: 'Enter a date no later than today.', effectiveFrom: 'Enter a valid date.', effectiveOn: 'Enter a valid date.',
}

/** The fields a refusal names, each with plain words to show under it. */
export function hubFieldProblems(error: unknown): Record<string, string> {
  if (!isHidApiError(error)) return {}
  const found: Record<string, string> = {}
  const add = (field: unknown) => {
    if (typeof field === 'string' && /^[A-Za-z][A-Za-z0-9.]{0,60}$/.test(field)) found[field] ??= FIELD_WORDS[field] ?? 'Check this entry.'
  }
  if (Array.isArray(error.details)) {
    for (const item of error.details as unknown[]) add(typeof item === 'object' && item !== null ? (item as { field?: unknown }).field : null)
  }
  add(error.field)
  return found
}

/** What happened, in words, for an event of contract 12.3, as Health ID staff read it. */
const EVENT_WORDS: Readonly<Record<string, string>> = {
  'member.created': 'added a partner', 'member.updated': 'changed a partner’s details',
  'member.parent-changed': 'moved a partner to another team', 'member.status-changed': 'changed a partner’s access',
  'invitation.issued': 'sent an invitation', 'invitation.accepted': 'accepted an invitation', 'invitation.cancelled': 'cancelled an invitation',
  'agreement.accepted': 'accepted the partner agreement', 'agreement.published': 'published an agreement version',
  'agreement.activated': 'activated an agreement version',
  'lead.created': 'registered a facility', 'lead.updated': 'updated a facility', 'lead.status-changed': 'changed a facility’s progress',
  'lead.reassigned': 'moved a facility to another partner', 'lead.linked': 'linked a facility to its Health ID customer',
  'lead.unlinked': 'unlinked a facility from its Health ID customer', 'lead.duplicate-reviewed': 'registered a possible duplicate facility',
  'transaction.recorded': 'recorded a sale', 'commission.created': 'recorded a commission',
  'adjustment.recorded': 'adjusted a commission', 'payment.recorded': 'recorded a payment',
  'allocation.recorded': 'applied a payment to commissions', 'payment.reversed': 'reversed a payment',
  'service.saved': 'changed a service', 'category.saved': 'changed a kind of facility', 'rule.saved': 'changed a rate',
  'settings.updated': 'changed the hub’s settings',
}

export function adminEventWords(event: Pick<AdminEvent, 'action'>): string {
  return EVENT_WORDS[event.action] ?? 'made a change'
}

/** "3 facilities", "1 facility". */
export function counted(value: number, one: string, many: string): string {
  return `${value} ${value === 1 ? one : many}`
}

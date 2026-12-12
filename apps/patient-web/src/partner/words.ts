import { isHidApiError, plainErrorText } from '@hid/http'
import { naira } from '../ehr-blue/departments/commerce/money'
import type { InvitationStatus, MemberType, OnboardingStatus, PartnerEvent, PaymentStatus, Rate } from './types'

/**
 * What the Partner Hub says, in plain words (the owner's rules): no codes, no internal ids, never the word for what an
 * account is allowed to do, and no reference numbers. A refusal says what happened and what to do next.
 */

/** Every 503 on the hub's routes, whatever its code (contract section 3): one sentence, the same everywhere. */
export const HUB_UNAVAILABLE = 'The Partner Hub is not available right now. Try again later.'

/** 401 `PARTNER_NOT_ACTIVE` on sign-in, the session or a refresh (contract 4.5), word for word. */
export const NOT_ACTIVE = 'Your partner access is not active. Contact Health ID.'

/** A partner route refused with 403 (`PARTNER_NOT_ALLOWED`): the account cannot do this here. */
export const NOT_ALLOWED = 'This account can’t do this in the Partner Hub.'

/** The words for the refusals the hub's pages can meet (contract section 7), by code. */
const CODES: Readonly<Record<string, string>> = {
  PARTNER_NOT_ACTIVE: NOT_ACTIVE,
  PARTNER_NOT_ALLOWED: NOT_ALLOWED,
  PERMISSION_DENIED: NOT_ALLOWED,
  EMAIL_IN_USE: 'Another partner already uses this email address.',
  QA_ADDRESS_REQUIRED: 'Use an address this team’s accounts can use. Ask Health ID if you are not sure.',
  INVITE_LIMIT: 'No more invitations can be sent for now. Try again later, or ask Health ID.',
  ALREADY_ACCEPTED: 'This agent has already joined, so there is no invitation to resend.',
  VERSION_CONFLICT: 'This was changed somewhere else. Open it again and make your change there.',
  IF_MATCH_REQUIRED: 'This was changed somewhere else. Open it again and make your change there.',
  POTENTIAL_DUPLICATE: 'This facility may already be registered. Check your facilities before adding it again.',
  DATE_IN_FUTURE: 'The date can’t be later than today.',
  CATEGORY_INACTIVE: 'That kind of facility is no longer offered. Choose another.',
  SERVICE_INACTIVE: 'One of the services is no longer offered. Choose the services again.',
  MEMBER_INACTIVE: 'That agent’s access is not active. Choose someone else.',
  PARENT_NOT_ACTIVE_MASTER: 'The master partner for this account is not active. Contact Health ID.',
  REPORT_TOO_LARGE: 'This report is too large. Narrow the dates or filters and try again.',
  AGREEMENT_NOT_CURRENT: 'The agreement has changed. Read the new version and accept it.',
  AGREEMENT_HASH_MISMATCH: 'The agreement has changed. Read the new version and accept it.',
  IDEMPOTENCY_KEY_REUSED: 'Something went wrong. Try again.',
}

const STATUSES: Readonly<Partial<Record<number, string>>> = {
  403: NOT_ALLOWED,
  404: 'We couldn’t find that. It may have been removed.',
  423: HUB_UNAVAILABLE,
  500: 'Something went wrong. Try again.',
  502: HUB_UNAVAILABLE,
  503: HUB_UNAVAILABLE,
  504: HUB_UNAVAILABLE,
}

/** What a page shows for a refusal: its own words for a code it knows, the hub's words, or the page's `fallback`. */
export function partnerProblem(error: unknown, fallback: string, codes: Readonly<Record<string, string>> = {}): string {
  return plainErrorText(error, fallback, { codes: { ...CODES, ...codes }, statuses: STATUSES })
}

/** Plain words for a field the server refused (`errors: [{field, messages}]`): never the server's own text. */
const FIELD_WORDS: Readonly<Record<string, string>> = {
  email: 'Enter a valid email address.',
  contactEmail: 'Enter a valid email address.',
  phone: 'Enter a valid phone number.',
  contactPhone: 'Enter a valid phone number.',
  password: 'Use at least 12 characters.',
  registeredOn: 'Enter a date no later than today.',
}

/** The fields a refusal names, each with plain words to show under it. */
export function fieldProblems(error: unknown): Record<string, string> {
  if (!isHidApiError(error)) return {}
  const found: Record<string, string> = {}
  if (Array.isArray(error.details)) {
    for (const item of error.details as unknown[]) {
      const field = typeof item === 'object' && item !== null ? (item as { field?: unknown }).field : null
      if (typeof field === 'string' && /^[A-Za-z][A-Za-z0-9.]{0,60}$/.test(field)) {
        found[field] = FIELD_WORDS[field] ?? 'Check this entry.'
      }
    }
  }
  if (error.field) found[error.field] ??= FIELD_WORDS[error.field] ?? 'Check this entry.'
  return found
}

export const MEMBER_TYPE_WORDS: Readonly<Record<MemberType, string>> = { master: 'Master partner', field: 'Field agent' }

export const INVITATION_WORDS: Readonly<Record<InvitationStatus, string>> = {
  pending: 'Invitation sent', accepted: 'Joined', cancelled: 'Invitation cancelled', expired: 'Invitation expired',
  locked: 'Invitation locked', none: 'Not invited yet',
}

export const ONBOARDING_WORDS: Readonly<Record<OnboardingStatus, string>> = {
  new: 'New', contacted: 'Contacted', in_progress: 'In progress', onboarded: 'Onboarded', not_interested: 'Not interested',
}
export const ONBOARDING_STATUSES = Object.keys(ONBOARDING_WORDS) as OnboardingStatus[]

export const PAYMENT_STATUS_WORDS: Readonly<Record<PaymentStatus, string>> = {
  unpaid: 'Not paid', partially_paid: 'Partly paid', paid: 'Paid',
}

/** A facility that moved to another network with its field agent: its name is not this network's to see (types.ts). */
export const MOVED_FACILITY = 'Moved to another network'

/** A facility's name, or the moved words when the answer leaves the name out (null, missing or blank). */
export function facilityName(name: string | null | undefined): string {
  return typeof name === 'string' && name.trim() ? name : MOVED_FACILITY
}

export const EARNING_KIND_WORDS = { direct: 'Your facility', override: 'Your team’s facility' } as const

/** A payment method as stored ("bank_transfer") in words. */
export function methodWords(method: string): string {
  const text = method.replace(/[_-]+/g, ' ').trim()
  return text ? text[0]!.toUpperCase() + text.slice(1) : 'Not given'
}

/** What happened, in words, for an event of contract 12.3; an action not listed says only that something changed. */
const EVENT_WORDS: Readonly<Record<string, string>> = {
  'member.created': 'added a team member', 'member.updated': 'updated a team member’s details',
  'member.parent-changed': 'moved a team member to another team', 'member.status-changed': 'changed a team member’s access',
  'invitation.issued': 'sent an invitation', 'invitation.accepted': 'accepted an invitation', 'invitation.cancelled': 'cancelled an invitation',
  'agreement.accepted': 'accepted the partner agreement',
  'lead.created': 'registered a facility', 'lead.updated': 'updated a facility', 'lead.status-changed': 'changed a facility’s progress',
  'lead.reassigned': 'moved a facility to another agent', 'lead.linked': 'linked a facility to its Health ID account',
  'lead.unlinked': 'unlinked a facility from its Health ID account', 'lead.duplicate-reviewed': 'reviewed a possible duplicate facility',
  'transaction.recorded': 'recorded a facility payment', 'commission.created': 'recorded a commission',
  'adjustment.recorded': 'adjusted a commission', 'payment.recorded': 'recorded a payment to you',
  'allocation.recorded': 'applied a payment to your commissions', 'payment.reversed': 'reversed a payment',
}

export function eventWords(event: PartnerEvent): string {
  return EVENT_WORDS[event.action] ?? 'made a change'
}

/** A number of basis points as a percentage: 2500 → "25%", 1250 → "12.5%". */
export function percentOf(basisPoints: number): string {
  const value = Math.round(basisPoints) / 100
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0$/, '')}%`
}

/** A commission rate in words: a percentage is stored in basis points, a fixed amount in kobo (contract section 7). */
export function rateWords(rate: Rate): string {
  return rate.commissionType === 'percentage' ? percentOf(rate.commissionValue) : `${naira(rate.commissionValue)} each`
}

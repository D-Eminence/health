import { cardSharesEnabled } from './cardSharesFlag'

/**
 * GET /api/v1/identity/me/access-log (hid-system 0093, patient parity B2; an Identity before it answers 404): who
 * viewed or changed the patient's record, and who was given or lost access, newest first, from the audit events that
 * already record each read and write. Only the patient's own events; refused attempts and record contents are never
 * sent. `nextBefore` is an opaque cursor for the next, older page, null after the last.
 */
export const ACCESS_LOG_ACTIONS = ['viewed', 'changed', 'access_granted', 'access_ended', 'emergency_access',
  // The card sent by email, opened with a code, and the patient's sends and endings of it.
  'card_opened', 'card_shared', 'card_ended'] as const
export type AccessLogAction = typeof ACCESS_LOG_ACTIONS[number]
export const ACCESS_LOG_ACTORS = ['clinician', 'facility', 'patient', 'support', 'system', 'card_recipient'] as const
export type AccessLogActor = typeof ACCESS_LOG_ACTORS[number]
/** Why a card link ended, as the log says it (hid-system's card links): the reasons of the patient's own list but `not_sent`. */
const CARD_ENDED_REASONS = ['patient_ended', 'replaced', 'expired', 'too_many_wrong_codes', 'address_blocked', 'patient_inactive', 'account_deleted'] as const

export interface AccessLogEvent {
  readonly id: string
  readonly at: string
  readonly action: AccessLogAction
  readonly actorKind: AccessLogActor
  readonly actorName: string | null
  readonly facilityName: string | null
  /** A card link's masked address, for its events only: where the link went, not who acted. Absent once it is erased. */
  readonly recipientHint?: string | null
  /** Why a card link ended, for `card_ended` only; absent when no reason, or one this page doesn't know, was given. */
  readonly endedReason?: typeof CARD_ENDED_REASONS[number]
  /** A card the patient tried to send that was never emailed (the backend's `reason: 'not_sent'`). */
  readonly notSent?: true
}

export interface AccessLogPage {
  readonly events: readonly AccessLogEvent[]
  readonly nextBefore: string | null
}

/** The most events one page asks for (Identity takes 1 to 100, 50 when none is given). */
export const ACCESS_LOG_PAGE_SIZE = 50

const NAME_LIMIT = 200
const CARD_ACTIONS: ReadonlySet<AccessLogAction> = new Set(['card_opened', 'card_shared', 'card_ended'])
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value)
/** A name as sent, trimmed, or null: never anything but a short plain string. */
const name = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' && value.length <= NAME_LIMIT ? value.trim() : null

/**
 * The page as the portal shows it. An event it cannot read (an action or actor it has no words for, a time that is
 * not one) is left out rather than shown wrongly; an answer that is not a page is refused.
 */
export function parseAccessLog(value: unknown): AccessLogPage {
  if (typeof value !== 'object' || value === null || !Array.isArray((value as { events?: unknown }).events)) {
    throw new Error('The access log could not be read.')
  }
  const page = value as { events: unknown[]; nextBefore?: unknown }
  const events: AccessLogEvent[] = []
  for (const entry of page.events) {
    if (typeof entry !== 'object' || entry === null) continue
    const item = entry as Record<string, unknown>
    if (typeof item.id !== 'string' || item.id === '' || typeof item.at !== 'string' || Number.isNaN(Date.parse(item.at))) continue
    if (!isOneOf(ACCESS_LOG_ACTIONS, item.action) || !isOneOf(ACCESS_LOG_ACTORS, item.actorKind)) continue
    // While the card by email is off (cardSharesFlag.ts) its events are left out, as every other event this page doesn't know.
    if ((CARD_ACTIONS.has(item.action) || item.actorKind === 'card_recipient') && !cardSharesEnabled()) continue
    // hid-system's card links names a card link's masked address as `recipientHint` (an earlier answer had it as the event's
    // `actorName`, whoever did it): it is where the link went, never who acted.
    const hint = CARD_ACTIONS.has(item.action) ? name(item.recipientHint) ?? name(item.actorName) : null
    events.push({ id: item.id, at: item.at, action: item.action, actorKind: item.actorKind,
      actorName: name(item.actorName), facilityName: name(item.facilityName), ...(hint ? { recipientHint: hint } : {}),
      ...(item.action === 'card_shared' && item.reason === 'not_sent' ? { notSent: true as const } : {}),
      ...(item.action === 'card_ended' && isOneOf(CARD_ENDED_REASONS, item.reason) ? { endedReason: item.reason } : {}) })
  }
  const next = page.nextBefore
  return { events, nextBefore: typeof next === 'string' && next !== '' && next.length <= 512 ? next : null }
}

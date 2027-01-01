import { plainErrorText } from '@hid/http'
import { CARD_SHARE_ENDED_WORDS, type CardShareEndedReason } from './cardShareEnded'

/**
 * The card links a patient sent (BACKEND-NEEDS.md §2; docs/INTERFACE_CONTRACT.md §59 of hid-system): the patient sends their
 * Health ID card by email to any address, and whoever has the link opens it, read only, with a 6-digit code emailed to that
 * same address. 24 hours or 7 days; a new link to the same address ends the old one once its email is accepted; email only,
 * never a link to copy; card only, or card and records (including anything added while it is open); the label is the
 * patient's alone. The build's switch (cardSharesFlag.ts) and the backend's answer (cardSharesServed.ts) must both say on.
 *
 * Loaded with the pages that send and list the links, and with the patient's first read of the list, never with the portal.
 */

export type CardShareScope = 'card' | 'card_and_records'
export type CardShareDuration = '24h' | '7d' | '30d'
export type CardShareStatus = 'active' | 'locked' | 'ended' | 'expired'
export type CardShareDelivery = 'sent' | 'not_sent' | 'pending' | 'failed'

/** One card link as the patient's list shows it. The address and label are null once it has ended (erased). */
export interface CardShare {
  id: string
  reference: string
  recipientEmail: string | null
  label: string | null
  recipientHint: string
  scope: CardShareScope
  duration: CardShareDuration
  createdAt: string
  expiresAt: string
  status: CardShareStatus
  endedAt: string | null
  endedReason: CardShareEndedReason | null
  lockedUntil: string | null
  delivery: CardShareDelivery
  openCount: number
  lastOpenedAt: string | null
}

export interface CardShareList {
  items: CardShare[]
  createdToday: number
  dailyLimit: number
  liveCount: number
  liveLimit: number
}

export interface CardShareInput {
  email: string
  label?: string
  scope: CardShareScope
  duration: '24h' | '7d'
}

export interface CardShareCreated {
  share: CardShare
  delivery: CardShareDelivery
  /** The earlier live link to the same address that this one ended; only once this one's email was accepted. */
  replacedId: string | null
  /** True when the server answered a send it had already made under the same Idempotency-Key: nothing new was sent. */
  replayed: boolean
}

/**
 * The version of the check step's wording that the backend records with each link as the patient's consent (hid-system's
 * card-links.service.ts CARD_SHARE_CONSENT_VERSION). The backend keeps it itself: it is not sent, and the backend refuses
 * any field it does not know. A new wording of the check step needs a new version on both sides. Version 2: what records can include, that allergies are shown as written, and that an earlier link ends
 * only once the new email is sent.
 */
export const CARD_SHARE_CONSENT_VERSION = 'card-share-v2'

/** The choices offered: 24 hours first. 30 days is not offered in v1 (it would need a reminder at day 7). */
export const CARD_SHARE_DURATIONS: ReadonlyArray<{ value: '24h' | '7d'; label: string }> = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
]
export const cardShareDurationLabel = (value: CardShareDuration) => value === '24h' ? '24 hours' : value === '7d' ? '7 days' : '30 days'

export const CARD_SHARE_SCOPES: ReadonlyArray<{ value: CardShareScope; label: string; description: string }> = [
  // No photo: the backend's card view carries none.
  { value: 'card', label: 'Card only', description: 'Your card: name, Health ID, blood group, genotype and allergies.' },
  { value: 'card_and_records', label: 'Card and records',
    description: 'Your card and your records: visits, signed notes, older records, the health information you entered and the records you added. It includes anything added while the link is open.' },
]
export const cardShareScopeLabel = (value: CardShareScope) => value === 'card' ? 'Card only' : 'Card and records'

const text = (value: unknown, limit = 320): string | null =>
  typeof value === 'string' && value.trim() !== '' && value.length <= limit ? value.trim() : null
const time = (value: unknown): string | null => {
  const found = text(value, 64)
  return found && !Number.isNaN(Date.parse(found)) ? found : null
}
const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (values as readonly string[]).includes(value) ? value as T : null
const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0

const STATUSES = ['active', 'locked', 'ended', 'expired'] as const
const DELIVERIES = ['sent', 'not_sent', 'pending', 'failed'] as const
const REASONS = Object.keys(CARD_SHARE_ENDED_WORDS) as CardShareEndedReason[]

/** A link that was never emailed: it has ended, and nobody could ever open it. */
export const cardShareNeverSent = (item: CardShare) => item.status === 'ended' && item.endedReason === 'not_sent'
/** A link that still opens the card, or will once its pause is over. */
export const cardShareLive = (item: CardShare) => item.status === 'active' || item.status === 'locked'
/**
 * The mailbox an address reaches, as the backend compares them (hid-system's card-links.protector.ts cardMailbox):
 * without a +tag, and for Gmail without dots and under one domain. Only for comparing: the address is shown as typed.
 */
function mailboxOf(email: string): string {
  const address = email.trim().toLowerCase(), at = address.lastIndexOf('@')
  const typed = address.slice(0, at), domain = address.slice(at + 1), local = typed.split('+')[0] || typed
  return domain === 'gmail.com' || domain === 'googlemail.com' ? `${local.replace(/\./g, '') || local}@gmail.com` : `${local}@${domain}`
}
/** Another live link to a mailbox, besides the one named: two can be open at once while a new one's email is `pending`. */
export const anotherLiveLink = (items: readonly CardShare[], address: string, exceptId: string) =>
  items.some(item => item.id !== exceptId && cardShareLive(item) && item.recipientEmail !== null && mailboxOf(item.recipientEmail) === mailboxOf(address))

/** One link, or null when it is missing what the list needs: a row is never shown half. */
export function parseCardShare(value: unknown): CardShare | null {
  if (typeof value !== 'object' || value === null) return null
  const row = value as Record<string, unknown>
  const id = text(row.id, 100), reference = text(row.reference, 20), hint = text(row.recipientHint, 320)
  const createdAt = time(row.createdAt), expiresAt = time(row.expiresAt)
  const scope = oneOf(['card', 'card_and_records'] as const, row.scope), duration = oneOf(['24h', '7d', '30d'] as const, row.duration)
  const status = oneOf(STATUSES, row.status)
  if (!id || !reference || !hint || !createdAt || !expiresAt || !scope || !duration || !status) return null
  return {
    id, reference, recipientHint: hint, scope, duration, createdAt, expiresAt, status,
    recipientEmail: text(row.recipientEmail, 254), label: text(row.label, 80),
    endedAt: time(row.endedAt), endedReason: oneOf(REASONS, row.endedReason), lockedUntil: time(row.lockedUntil),
    delivery: oneOf(DELIVERIES, row.delivery) ?? 'pending', openCount: count(row.openCount), lastOpenedAt: time(row.lastOpenedAt),
  }
}

export function parseCardShareList(value: unknown): CardShareList {
  if (typeof value !== 'object' || value === null || !Array.isArray((value as { items?: unknown }).items)) {
    throw new Error('Your shared links could not be read.')
  }
  const list = value as Record<string, unknown> & { items: unknown[] }
  return {
    items: list.items.flatMap(item => { const read = parseCardShare(item); return read ? [read] : [] }),
    createdToday: count(list.createdToday), dailyLimit: count(list.dailyLimit) || 5,
    liveCount: count(list.liveCount), liveLimit: count(list.liveLimit) || 20,
  }
}

export function parseCardShareCreated(value: unknown): CardShareCreated {
  const answer = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const share = parseCardShare(answer.share)
  if (!share) throw new Error('The card link could not be read.')
  return { share, delivery: oneOf(DELIVERIES, answer.delivery) ?? share.delivery, replacedId: text(answer.replacedId, 100),
    replayed: answer.replayed === true }
}

/** The words for a refused send or end, by code: ours, never the server's. */
const PATIENT_REFUSALS: Readonly<Record<string, string>> = {
  CARD_SHARE_EMAIL_INVALID: 'Enter an email address like name@example.com.',
  CARD_SHARE_OWN_EMAIL: 'That’s your own email address. To see your card, open it in Health ID.',
  // Demo and QA test accounts only.
  CARD_SHARE_DESTINATION_NOT_ALLOWED: 'A demo or QA test account can only send its card to the Health ID test mailboxes.',
  PATIENT_RECENT_AUTH_REQUIRED: 'For your security, sign out, sign in again, and send it within 10 minutes.',
  PATIENT_RECENT_RECOVERY_HOLD: 'Sharing is not available in the 24 hours after you recover your account. Please try again later.',
  IDEMPOTENCY_KEY_REUSED: 'Something changed while sending. Check your shared links before trying again.',
  CARD_SHARE_LIVE_LIMIT: 'You have 20 card links open. End one to send another.',
  CARD_SHARE_CREATE_LIMITED: 'You’ve sent 5 card links in the last 24 hours. Try again later.',
  CARD_SHARE_ADDRESS_LIMITED: 'You’ve sent your card to this address twice in the last 24 hours. Try again later.',
  CARD_SHARE_NOT_FOUND: 'We couldn’t find that link. It may have ended already.',
}

export function cardShareProblem(cause: unknown, fallback: string): string {
  return plainErrorText(cause, fallback, { codes: PATIENT_REFUSALS })
}

/** Common providers whose names are easy to mistype, and the mistakes seen most. */
const DOMAIN_TYPOS: Readonly<Record<string, string>> = {
  'gmial.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gnail.com': 'gmail.com',
  'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmaill.com': 'gmail.com', 'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com',
  'yahoo.co': 'yahoo.com', 'yhoo.com': 'yahoo.com', 'hotmal.com': 'hotmail.com', 'hotmial.com': 'hotmail.com', 'hotmail.co': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outlook.co': 'outlook.com', 'iclod.com': 'icloud.com', 'icloud.co': 'icloud.com',
}

/** The address the patient probably meant, when its domain is a common typo; null otherwise. */
export function emailTypoSuggestion(address: string): string | null {
  const [local, domain, ...rest] = address.trim().split('@')
  if (!local || !domain || rest.length) return null
  const meant = DOMAIN_TYPOS[domain.toLowerCase()]
  return meant ? `${local}@${meant}` : null
}

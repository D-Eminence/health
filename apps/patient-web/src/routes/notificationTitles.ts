import { cardSharesEnabled } from '../cardSharesFlag'
import { formatDateTime, formatWeekday } from '@hid/ui/display'
import type { PatientNotification } from '../api'

/**
 * What each inbox code means to the patient. Identity writes the first two
 * (hid-system 0037_patient_notification_inbox.sql), and on Novu hid-system #109
 * the third when support removes a contact who asked to stop receiving alerts
 * (its payload holds only the relationship and channel, and is never shown). The
 * account notices (hid-system 0093, patient parity B2) carry no health information
 * and nothing secret. A code added later reads as a general account update until it
 * has its own words, never as the code itself.
 */
const NOTIFICATION_TITLES: Readonly<Record<string, string>> = {
  ACCESS_REQUEST_RECEIVED: 'A healthcare facility asked to see your health records',
  EMERGENCY_ACCESS_ACTIVATED: 'A health worker opened your records in an emergency',
  EMERGENCY_CONTACT_OPTED_OUT: 'An emergency contact asked to stop getting alerts, so we removed them',
  SECURITY_PASSWORD_RESET_REQUESTED: 'Someone asked to reset your Health ID password',
  SECURITY_PASSWORD_CHANGED: 'Your Health ID password was changed',
  SECURITY_GOOGLE_LINKED: 'A Google account was linked to your Health ID',
  // hid-1.0 parity B4 (hid-system 0095): an invitation the patient sent by email ended unanswered. Its metadata is empty.
  SHARE_INVITATION_EXPIRED: 'Your invitation to share your records has expired',
  // hid-1.0 parity B5 (hid-system 0096): the patient's own account deletion. The scheduled notice's metadata holds the date,
  // the blocked one's a reason code; neither is shown in the title, and the profile's Delete account says the rest.
  ACCOUNT_DELETION_SCHEDULED: 'Your Health ID account is set to be deleted',
  ACCOUNT_DELETION_CANCELLED: 'You cancelled deleting your Health ID account',
  ACCOUNT_DELETION_BLOCKED: 'Your Health ID account couldn’t be deleted. See your profile',
}

/** What each notice is about, shown beside its date. */
export const NOTIFICATION_SUBJECTS: Readonly<Record<string, string>> = {
  'access-request': 'Access request', 'consent-grant': 'Access given', 'emergency-contact': 'Emergency contact',
  // P4c (Novu): an order a clinician sent to a laboratory or pharmacy at another facility.
  'order-route': 'Test or prescription',
  // Patient parity B2 (hid-system 0093): the account's own security notices.
  account: 'Account security',
  // hid-1.0 parity B4 (hid-system 0095): a facility opened the record, and the patient's invitations to share.
  'record-access': 'Record access',
  'share-invitation': 'Invitation to share',
  // hid-1.0 parity B5 (hid-system 0096): the patient's own account deletion.
  'account-deletion': 'Account',
  // hid-system APPT-1 (0156): an appointment booked, moved, cancelled, or the reminder.
  appointment: 'Appointment',
}

/** What a notice is about, in words; null for one this page doesn't know. */
export const notificationSubject = (resourceType: string | null | undefined): string | null =>
  // The card the patient sent by email, while that is on (cardSharesFlag.ts).
  resourceType === 'card-share' && cardSharesEnabled() ? 'Shared card' : resourceType ? NOTIFICATION_SUBJECTS[resourceType] ?? null : null

/**
 * The inbox codes of orders sent to another facility (Novu, P4c, SPEC-FINAL §5, §13.4). Their metadata holds only
 * the kind and the two facilities' names; the receiving facility is named in the title.
 */
const ORDER_ROUTE_TITLES: Readonly<Record<string, (thing: string, facility: string) => string>> = {
  ORDER_ROUTE_SENT: (thing, facility) => `Your ${thing} was sent to ${facility}. See it in Access & sharing`,
  ORDER_ROUTE_WITHDRAWN: (thing, facility) => `Your ${thing} to ${facility} was withdrawn`,
  ORDER_ROUTE_ACCEPTED: (thing, facility) => `${facility} accepted your ${thing}`,
  ORDER_ROUTE_DECLINED: (thing, facility) => `${facility} couldn’t take your ${thing}`,
  ORDER_ROUTE_ACCEPT_LOCKED: (thing, facility) => `${facility} couldn’t confirm it was you, so it can’t take your ${thing}. Ask your healthcare provider to send it again`,
  ORDER_ROUTE_CANCELLED: (thing, facility) => `Your ${thing} at ${facility} was cancelled`,
  // Item 3 (D8): the receiving facility reports it accepted the order for someone who was not the patient, and ended it.
  ORDER_ROUTE_WRONG_PATIENT: (thing, facility) => `${facility} accepted your ${thing} for someone who was not you, and has ended it`,
  // D17: it reported it after the order had ended another way, which it keeps (SPEC-FINAL §9.3).
  ORDER_ROUTE_WRONG_PATIENT_CORRECTED: (thing, facility) => `${facility} reports that it accepted your ${thing} for someone who was not you`,
  // D18 (D18-3): the receiving facility accepted it and couldn't complete it; the reason is not sent (D18-4).
  ORDER_ROUTE_NOT_COMPLETED: (thing, facility) => `${facility} couldn’t complete your ${thing}. See it in Access & sharing`,
}

/** The inbox codes of appointments (hid-system APPT-1, 0156): booked, moved, cancelled, and the reminder a day before. */
const APPOINTMENT_TITLES: Readonly<Record<string, (facility: string, when: string | null) => string>> = {
  APPOINTMENT_BOOKED: (facility, when) => `${facility} booked an appointment for you${when ? ` on ${when}` : ''}`,
  APPOINTMENT_RESCHEDULED: (facility, when) => `${facility} moved your appointment${when ? ` to ${when}` : ''}`,
  APPOINTMENT_CANCELLED: (facility, when) => `${facility} cancelled your appointment${when ? ` on ${when}` : ''}`,
  APPOINTMENT_REMINDER: (facility, when) => `Reminder: you have an appointment at ${facility}${when ? ` on ${when}` : ''}`,
}

/**
 * The inbox codes of the card sent by email (hid-system INTERFACE_CONTRACT §59), only while that is on (cardSharesFlag.ts).
 * Each names the masked address it was sent to, never more, and says "someone": whoever has the link can ask for a code.
 * Opens of one link within 30 minutes count into one notice, which then says how often.
 */
const CARD_TITLES: Readonly<Record<string, (hint: string | null, metadata: Record<string, unknown>) => string>> = {
  SHARED_CARD_OPENED: (hint, { opens }) => `Someone opened your card ${typeof opens === 'number' && Number.isInteger(opens) && opens > 1 ? `${opens} times ` : ''}`
    + `using ${hint ? `the link sent to ${hint}` : 'a link you sent'}`,
  SHARED_CARD_LOCKED: hint => `Too many wrong codes were entered for your card link${hint ? ` to ${hint}` : ''}. It’s paused for an hour.`,
  // Ended by the second lock, whose reason is too_many_wrong_codes.
  SHARED_CARD_ENDED: (hint, { reason }) => reason === 'too_many_wrong_codes'
    ? `We ended your card link${hint ? ` to ${hint}` : ''} because of too many wrong codes. Send a new one if you still want to share.`
    : `Your card link${hint ? ` to ${hint}` : ''} has ended.`,
  // The address asked us to stop card emails.
  SHARED_CARD_STOPPED: hint => hint ? `The person at ${hint} asked us to stop card emails, so your card link to them has ended.`
    : 'Someone asked us to stop card emails to their address, so your card link to them has ended.',
}

/** "Thursday 3 Dec 2026, 09:00": an appointment's start in Lagos (@hid/ui/display); null when the notice carries none. */
function appointmentStart(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40) return null
  const start = formatDateTime(value)
  return start ? `${formatWeekday(value)} ${start}` : null
}

/** A name from a notice's metadata, or the words that stand for it: never anything but a short plain string. */
function metadataName(metadata: Record<string, unknown> | null | undefined, key: string): string | null {
  const value = metadata?.[key]
  return typeof value === 'string' && value.trim() && value.length <= 200 ? value.trim() : null
}

export function notificationTitle(item: PatientNotification): string {
  const orderRoute = ORDER_ROUTE_TITLES[item.notificationCode]
  if (orderRoute) {
    const kind = metadataName(item.metadata, 'kind')
    const thing = kind === 'lab_request' ? 'test request' : kind === 'prescription' ? 'prescription' : 'test request or prescription'
    return orderRoute(thing, metadataName(item.metadata, 'receivingFacilityName') ?? 'another lab or pharmacy')
  }
  // Patient parity B2 (hid-system 0093): a clinician ended their own access before it was due to end
  // (identity.close_own_consent_grant). Its metadata holds the facility's name only, never the clinician's reason.
  if (item.notificationCode === 'CONSENT_GRANT_ENDED_BY_CLINICIAN') {
    return `${metadataName(item.metadata, 'facilityName') ?? 'A healthcare facility'} ended its access to your health records early`
  }
  // hid-1.0 parity B4 (hid-system 0095): a facility's staff opened the record (once per facility a day; the email names no
  // one), and a provider accepted the patient's invitation. Each names the facility only, never the clinician or a record.
  // Appointments (hid-system APPT-1, 0156): metadata holds the facility's name and the start only, never the clinic or
  // reason. The time is said in Lagos, whatever the device's zone.
  const appointment = APPOINTMENT_TITLES[item.notificationCode]
  if (appointment) {
    return appointment(metadataName(item.metadata, 'facilityName') ?? 'A healthcare facility', appointmentStart(item.metadata?.startsAt))
  }
  if (item.notificationCode === 'RECORDS_OPENED') {
    return `${metadataName(item.metadata, 'facilityName') ?? 'A healthcare facility'} opened your health records`
  }
  const card = cardSharesEnabled() ? CARD_TITLES[item.notificationCode] : undefined
  if (card) return card(metadataName(item.metadata, 'recipientHint'), item.metadata ?? {})
  if (item.notificationCode === 'SHARE_INVITATION_ACCEPTED') {
    return `A health worker at ${metadataName(item.metadata, 'facilityName') ?? 'a healthcare facility'} accepted your invitation. Confirm it in Access & sharing`
  }
  return NOTIFICATION_TITLES[item.notificationCode] ?? 'An update about your Health ID account'
}

/**
 * Where a notice about access can be acted on (RN-10): an access request is answered in Access & sharing, and the
 * access given, orders sent, invitations and record openings are seen there, and card links on its Who has access part,
 * where one can be ended. Other notices need nothing done.
 */
export function notificationAction(item: PatientNotification): { to: string; label: string } | null {
  switch (item.resourceType) {
    case 'access-request': return { to: '/access', label: 'Review request' }
    case 'consent-grant': case 'order-route': case 'share-invitation': case 'record-access':
      return { to: '/access', label: 'Open Access & sharing' }
    case 'card-share': return cardSharesEnabled() ? { to: '/access?tab=granted', label: 'Open Access & sharing' } : null
    // hid-system APPT-1: seen in My appointments, where the portal has it (Novu); hid-system main sends no such notice.
    case 'appointment': return { to: '/appointments', label: 'Open My appointments' }
    default: return null
  }
}

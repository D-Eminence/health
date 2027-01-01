/** `not_sent`: never emailed (the address is blocked or past its limit), so recorded already ended; nobody has it. */
export type CardShareEndedReason = 'patient_ended' | 'replaced' | 'expired' | 'account_deleted' | 'patient_inactive' | 'address_blocked'
  | 'too_many_wrong_codes' | 'not_sent'

/** Why a link ended, in words, for the patient's list and for Activity. */
export const CARD_SHARE_ENDED_WORDS: Readonly<Record<CardShareEndedReason, string>> = {
  patient_ended: 'you ended it', replaced: 'replaced by a new link', expired: 'expired', account_deleted: 'account deleted',
  patient_inactive: 'account not active', address_blocked: 'they stopped these emails', too_many_wrong_codes: 'too many wrong codes',
  not_sent: 'not sent',
}

import { getEnvironment } from './env'
import { patientChatHost } from './chatFeatures'

/**
 * Whether this build offers sending the Health ID card by email and opening it with a code (BACKEND-NEEDS.md §2): the
 * build's VITE_HID_CARD_SHARES, `false` in every config/*.json, and only on the patient portal's own host (the same hosts
 * as the patient's chat). Off, no button, list, notice or line of it is shown, no card-share request is ever sent, its
 * pages' files are never loaded and each of its addresses opens what it opened before. On, every page still waits for the
 * backend to say that it serves the routes (cardSharesServed.ts), but for "Stop these emails" and the privacy notice: the emails
 * of a share of records lead there too, and card links may be off then.
 */
export function cardSharesEnabled(): boolean {
  // Fails closed: a configuration that cannot be read turns this off rather than on.
  try { return getEnvironment().cardSharesEnabled && patientChatHost() } catch { return false }
}

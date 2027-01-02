import type { Bill, BillLine, BillPayer, BillPayerInput } from './api'

/**
 * Who pays a bill (hid-system 0185 and 0186), read once here so that no page asks a patient for what a facility or an HMO
 * owes. An answer without the field, or in a shape this page can't read, is "not known": the pages then say and offer
 * nothing about it, as before 0185. It is never taken for the patient.
 */

const named = (value: { id?: unknown; name?: unknown } | null | undefined): boolean => typeof value?.name === 'string' && value.name.trim() !== ''

/** The bill's payer, or null while it is not known. */
export function payerOf(bill: { readonly payer?: BillPayer | null } | null | undefined): BillPayer | null {
  const payer = bill?.payer
  if (!payer || typeof payer !== 'object') return null
  return payer.kind === 'patient' || (payer.kind === 'referring_facility' && named(payer.facility)) || (payer.kind === 'hmo' && named(payer.hmo)) ? payer : null
}

/** The facility or HMO that pays, by name; null where the patient pays, or where it is not known who does. */
export function otherPayer(bill: { readonly payer?: BillPayer | null } | null | undefined): string | null {
  const payer = payerOf(bill)
  return payer?.kind === 'referring_facility' ? payer.facility!.name : payer?.kind === 'hmo' ? payer.hmo!.name : null
}

/** Said wherever money is asked for on a bill a facility or an HMO pays. */
const dontAskPatient = (name: string) => `${name} pays this bill. Don’t ask the patient for this money.`

/** Whether a payment was ever recorded on it: a cancelled one and a waiver count, HMO cover does not, as the server counts. */
const moneyRecorded = (bill: Bill) => bill.payments.length > 0

/** Whether who pays can still be chosen: known, nothing recorded, not cancelled, by a role that makes bills. */
export function canChoosePayer(bill: Bill, permissions: readonly string[]): boolean {
  return payerOf(bill) !== null && bill.status !== 'void' && !moneyRecorded(bill) && permissions.includes('billing.bill.create')
}

/** A lab test on a bill, billed here or on its order. */
export const labWork = (line: BillLine) => Boolean(line.workItemId) && (line.kind === 'lab_test' || line.origin === 'lab')
/**
 * Whether a test another facility referred here is on the bill. The answer says that one of its lab lines bills a referred
 * test, cancelled lines too, and not which: `on` where every lab test is still on it, `off` where none is, `perhaps`
 * where some were taken off and others were not.
 */
export function referredTest(bill: Bill): 'none' | 'on' | 'off' | 'perhaps' {
  if (!bill.referral) return 'none'
  const tests = bill.lines.filter(labWork)
  const live = new Set(tests.filter(line => !line.cancelled).map(line => line.workItemId))
  if (live.size === 0) return 'off'
  return tests.every(line => live.has(line.workItemId)) ? 'on' : 'perhaps'
}

/** The clinical lead's words, before the first payment on a bill with a referred test (29 December 2026, point 6). */
const CHOOSE_FIRST = 'Choose who pays for the referred test before you take the first payment. After that, the referring facility can’t be chosen on this bill.'
/** The same where some lab tests came off the bill and others not (`perhaps`): a referred one may not be on it any more. */
const CHOOSE_FIRST_IF = 'A lab test was taken off this bill. If a referred test is still on it, choose who pays before you take the first payment. After that, the referring facility can’t be chosen on this bill.'
/** What to say before the first payment, else null: a referred test is on the bill, something is due, nothing was recorded, and the patient is still the one named. */
export function choosePayerFirst(bill: Bill): string | null {
  const test = referredTest(bill)
  if (payerOf(bill)?.kind !== 'patient' || bill.status === 'void' || bill.dueKobo <= 0 || moneyRecorded(bill)) return null
  return test === 'on' ? CHOOSE_FIRST : test === 'perhaps' ? CHOOSE_FIRST_IF : null
}

/**
 * What to say where the facility is still named as payer after its last test came off a bill that has something left on it
 * (the clinical lead's words, point 8), else null. Where only some lab tests came off it may be that test or another, so
 * the words say no more than is known, and still ask to check.
 */
function leftBehindWords(bill: Bill): string | null {
  const payer = payerOf(bill)
  if (payer?.kind !== 'referring_facility' || bill.status === 'void' || !bill.lines.some(line => !line.cancelled)) return null
  const facility = payer.facility!.name
  const test = referredTest(bill)
  return test === 'off' ? `The referred test is off this bill. ${facility} is still named as the payer. Check who pays for the rest.`
    : test === 'perhaps' ? `A lab test was taken off this bill. ${facility} is named as the payer. Check who pays for the rest.` : null
}

/** What to say of who pays where money is asked for on a bill, or null where the patient pays or it is not known. */
export function payerNote(bill: Bill): { readonly words: string; readonly check: boolean } | null {
  const left = leftBehindWords(bill)
  if (left) return { words: left, check: true }
  const other = otherPayer(bill)
  return other ? { words: dontAskPatient(other), check: false } : null
}

/** Until a bill whose choice of payer was never answered has been read again (payerUnsure.ts). */
export const PAYER_NOT_KNOWN = 'We don’t know yet who pays this bill'
/** Under each box of free text on a bill with a referred test ("From Texts only"). */
export const NO_PATIENT_NAME = 'Don’t write the patient’s name here.'

/** Under “An HMO”: what it pays must be the whole bill, as the payer named owes all of it. A part is HMO cover on a line. */
export const HMO_WHOLE_BILL = 'Choose the HMO only if it pays the whole bill. If it pays a part, choose the patient, and record the HMO’s part as HMO cover.'
/** What an HMO's reference must have, as the server checks it: 3 to 60 characters, at least three of them letters or digits. */
export const HMO_REFERENCE_WORDS = 'Type the member number as on the card, or the approval code. It needs at least three letters or digits.'
export function hmoReferenceOk(reference: string): boolean {
  const typed = reference.trim()
  return typed.length <= 60 && (typed.match(/[0-9A-Za-z]/g) ?? []).length >= 3
}

/** Whether the bill names the payer that was sent. An HMO's reference the bill no longer shows can't be compared: no. */
export function paysAsSent(bill: Bill, sent: BillPayerInput): boolean {
  const payer = payerOf(bill)
  if (!payer || payer.kind !== sent.kind) return false
  return sent.kind !== 'hmo' || (payer.hmo?.id === sent.hmoId && payer.hmo.reference === sent.reference)
}

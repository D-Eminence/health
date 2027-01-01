/**
 * What Health ID's billing and pharmacy routes take (hid-system BILL-1, 0157-0162), so each box stops where the server
 * does and says so in its own words, instead of a refusal once everything is typed.
 */
export const LIMITS = {
  /** One payment: ₦10,000,000.00. */
  paymentKobo: 1_000_000_000,
  /** An item's price, and what a delivery's item cost: ₦1,000,000.00. */
  priceKobo: 100_000_000,
  /** How a medicine is taken, as typed at the counter: how much each time, how often, anything else. */
  dose: 80, frequency: 120, directionsMore: 200,
  paperReceipt: 30, posReference: 20, reference: 60, reason: 500,
  prescriberMin: 2, prescriber: 120, prescriberFacility: 120, customer: 120,
  supplier: 120, invoice: 60, batch: 60,
  saleLines: 50, saleQuantity: 10_000, deliveryLines: 100, stockQuantity: 1_000_000, stockChange: 100_000_000,
  bank: 100, hmoOrTill: 120, receiptFooter: 300,
} as const

/** Whether the server's refusal names one of these request fields (400 VALIDATION_FAILED's `field`). */
export function namesField(result: { readonly ok: boolean; readonly field?: string }, ...fields: string[]): boolean {
  return !result.ok && result.field !== undefined && fields.includes(result.field)
}
/** The words at a box the server refused, when the page knows no better ones. */
export const NOT_ACCEPTED = 'This wasn’t accepted. Check it and try again.'

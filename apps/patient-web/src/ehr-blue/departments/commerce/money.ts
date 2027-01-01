/**
 * Money at the point of care (docs/POINT_OF_CARE_SPEC.md): an integer in kobo, shown in naira with two decimals.
 * Health ID records payments; it never moves money.
 */
import { typedText } from '../../../typedNumber'

const NAIRA = new Intl.NumberFormat('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** 1250000 → "₦12,500.00". A negative amount keeps its sign before the ₦: "-₦500.00". */
export function naira(kobo: number): string {
  const safe = Number.isFinite(kobo) ? Math.round(kobo) : 0
  const text = `₦${NAIRA.format(Math.abs(safe) / 100)}`
  return safe < 0 ? `-${text}` : text
}

/** The amount without its currency, and without a space beside a comma or a point. */
const withoutNaira = (text: string) => typedText(text).replace(/^(₦|NGN|N)\s*/i, '').replace(/\s*([,.])\s*/g, '$1').replace(/\s+/g, ' ')

/**
 * What someone typed as an amount → kobo, or null when it isn't one. Takes "12500", "12,500", "₦12,500.50", "N 500",
 * " 500.5 "; refuses negatives, more than two decimals, letters and empty text. A comma or a space inside the number is
 * for thousands only, with three digits after it: "2,5" is not ₦25.00, and as it may be ₦2.50 or a slip for ₦2,500.00 it is
 * refused, never guessed (amountWords says how to write it).
 */
export function parseNaira(text: string): number | null {
  const typed = withoutNaira(text)
  const read = /^(\d+(?:[, ]\d{3})*)?(?:,|\.(\d{0,2}))?$/.exec(typed)
  if (!read || !/\d/.test(typed) || /^0+,\d/.test(typed)) return null
  const kobo = Number((read[1] ?? '0').replace(/[, ]/g, '')) * 100 + Number(`${read[2] ?? ''}00`.slice(0, 2))
  return Number.isSafeInteger(kobo) ? kobo : null
}

/** What to say at a box whose amount can't be read: how to write it where it has only digits and marks, else `otherwise`. */
export const amountWords = (text: string, otherwise: string): string =>
  /^[\d., ]*\d[\d., ]*$/.test(withoutNaira(text)) ? 'Write thousands like 1,250 and kobo after a point, like 1,250.50.' : otherwise

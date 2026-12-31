/** Marks that can't be seen, as copied from a message. */
const UNSEEN = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/**
 * The number typed in a text box that shows a number keyboard, or null when it isn't one. A browser's own number box
 * hands the page an empty value for what it can't read ("4,1"), so a value on the screen looked like none; a text box
 * keeps it, to be put right. A comma is the decimal point, as many phones type it ("4,1"), but never where it can mean
 * thousands: "150,000" read as 150 would be another result. That one is null, and hasComma tells which words to say.
 * `noThousands`: where no number of the form reaches 1000, "3,255" can only be 3.255.
 */
export function typedNumber(typed: string, noThousands = false): number | null {
  const text = typed.replace(UNSEEN, '').trim()
  const plain = /^[+-]?\d+,\d+$/.test(text) && (noThousands || !/,\d{3}$/.test(text) || /^[+-]?0,/.test(text)) ? text.replace(',', '.') : text
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(plain)) return null
  const number = Number(plain)
  return Number.isFinite(number) ? number : null
}

/** A whole number typed in a text box, without a sign, a point or a comma; NaN when it isn't one. */
export function wholeNumber(typed: string): number {
  const text = typed.replace(UNSEEN, '').trim()
  return /^\d+$/.test(text) ? Number(text) : NaN
}

export const hasComma = (typed: string): boolean => typed.includes(',')

/** Whether a number has more than `places` decimal places. */
export const finerThan = (number: number, places: number): boolean => Number(number.toFixed(places)) !== number

/**
 * What is wrong with an amount of a medicine as typed (a dose, or what is handed over); null when nothing is, or nothing
 * was typed. The services keep four decimal places.
 */
export function amountProblem(typed: string): string | null {
  const text = typed.replace(UNSEEN, '').trim()
  if (!text) return null
  const number = typedNumber(text)
  if (number === null && /^\d{1,3}(?:[\s'’]\d{3})+(?:\.\d+)?$/.test(text)) return 'Enter the number without spaces, like 1000.'
  if (number === null && /[½¼¾⅓⅔⅛]|^\d+(?:\s+\d+)?\s*\/\s*\d+$/.test(text)) return 'Write a half as 0.5.'
  if (number === null) return hasComma(text) && /^[\s\d.,+-]+$/.test(text) ? 'Use a point for decimals, like 2.5, and no comma for thousands, like 1000.'
    : /^\d[\d.,\s]*[^\d.,\s/]/.test(text) ? 'Enter only the number here. The unit goes in its own box.' : 'Enter a number, like 0.5.'
  if (number <= 0) return 'Enter a number above 0.'
  return finerThan(number, 4) ? 'Enter at most 4 decimal places.' : null
}

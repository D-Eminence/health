import { finerThan, hasComma, typedNumber } from './typedNumber'

/** A vital sign's box, as EHR accepts it: whole numbers or a number of decimal places, and a range. */
export interface VitalBox { readonly name: string; readonly step: string; readonly min: string; readonly max: string }

/** No measurement here reaches 1000, so a comma is always the decimal point: a baby's "3,255" kg is 3.255. */
export const typedVital = (typed: string): number | null => typedNumber(typed, true)

/** "120/80" typed in one of the two boxes. */
const ONE_PRESSURE: Readonly<Record<string, string>> = {
  systolicMmhg: 'Enter only the top number here. The bottom number goes in Diastolic BP.',
  diastolicMmhg: 'Enter only the bottom number here. The top number goes in Systolic BP.',
}

/** What is wrong with a measurement as typed, in plain words; null when nothing is, or nothing was typed. */
export function vitalProblem(box: VitalBox, typed: string): string | null {
  if (!typed.trim()) return null
  const number = typedVital(typed)
  if (number === null && /\d\s*\/\s*\d/.test(typed) && box.name in ONE_PRESSURE) return ONE_PRESSURE[box.name]!
  if (number === null) return hasComma(typed) && /^[\s\d.,+-]+$/.test(typed) ? 'Use a point for decimals, like 36.5, not a comma.' : /\d[^\d.]/.test(typed.trim()) ? 'Enter only the number, without spaces or the unit.' : 'Enter a number.'
  if (number < Number(box.min) || number > Number(box.max)) return `Enter a value from ${box.min} to ${box.max}.`
  const places = box.step.includes('.') ? box.step.split('.')[1]!.length : 0
  if (!finerThan(number, places)) return null
  return places === 0 ? 'Enter a whole number.' : `Enter a value with at most ${places} decimal ${places === 1 ? 'place' : 'places'}.`
}

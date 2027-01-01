import { lagosDay } from '@hid/ui/display'

/**
 * Whether the date or time box `id` holds something it can't give the page: a date typed by half, or a day that isn't
 * there (31 February). Its value is then empty, so without this the page would go on as if nothing had been typed.
 */
export function halfTypedDate(id: string): boolean {
  const box = document.getElementById(id)
  return box instanceof HTMLInputElement && box.validity.badInput
}

/**
 * What is wrong with the date of birth in the date box `id`, or ''. Nothing is wrong with an empty one: the form says
 * whether it is needed. A year typed as "90" is the year 90 to a browser.
 */
export function birthDateProblem(id: string, value: string): string {
  if (halfTypedDate(id)) return 'Type the whole date of birth: day, month and year.'
  if (!value) return ''
  if (!/^\d{4}-/.test(value) || value < '1900-01-01') return 'Type the year of birth in full, like 1990.'
  return value > lagosDay() ? 'The date of birth can’t be after today.' : ''
}

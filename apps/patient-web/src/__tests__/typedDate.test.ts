import { afterEach, describe, expect, it, vi } from 'vitest'
import { birthDateProblem, halfTypedDate } from '../typedDate'

/** A date box as the browser leaves it; `half`: with a date typed by half, which it can't give the page. */
function box(half = false) {
  document.body.innerHTML = '<input id="born" type="date">'
  if (half) Object.defineProperty(document.getElementById('born'), 'validity', { value: { badInput: true } })
}

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

describe('a date of birth as typed', () => {
  it('a date typed by half is not taken for none', () => {
    box(true)
    expect(halfTypedDate('born')).toBe(true)
    expect(birthDateProblem('born', '')).toBe('Type the whole date of birth: day, month and year.')
    box()
    expect(halfTypedDate('born')).toBe(false)
    expect(birthDateProblem('born', '')).toBe('')
    expect(halfTypedDate('not-there')).toBe(false)
  })

  it.each([['0090-05-06'], ['0026-01-01'], ['1899-12-31'], ['12026-01-01']])('asks for the year in full: %s', value => {
    box()
    expect(birthDateProblem('born', value)).toBe('Type the year of birth in full, like 1990.')
  })

  it('goes by the day in Lagos, not by the machine’s: born today is fine, tomorrow is not', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T23:30:00.000Z') })
    box()
    expect(birthDateProblem('born', '2027-01-01')).toBe('')
    expect(birthDateProblem('born', '2027-01-02')).toBe('The date of birth can’t be after today.')
    expect(birthDateProblem('born', '1900-01-01')).toBe('')
  })
})

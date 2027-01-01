import { describe, expect, it } from 'vitest'
import { amountWords, parseNaira } from '../../../../ehr-blue/departments/commerce/money'

/** What a money box reads: never "2,5" as ₦25.00. An amount it can't be sure of is refused, and the page says how to write it. */
const HOW = 'Write thousands like 1,250 and kobo after a point, like 1,250.50.'

describe('an amount as typed', () => {
  it.each([
    ['2.5', 250], ['1,250', 125_000], ['1,250.00', 125_000], ['1 250', 125_000], ['5,', 500], [' 7 ', 700], ['12500', 1_250_000], ['12,500', 1_250_000],
    ['₦12,500.50', 1_250_050], ['N 500', 50_000], ['NGN1,250', 125_000], ['.5', 50], ['5.', 500], ['0', 0], ['007', 700], ['1,000,000', 100_000_000],
    ['1250,000', 125_000_000], ['1, 250', 125_000], ['1 250 000.5', 125_000_050], ['1\u202f250', 125_000], ['1,250 .50', 125_050], ['\u200e1,250\u200e', 125_000],
  ])('reads %j as %i kobo', (typed, kobo) => { expect(parseNaira(typed)).toBe(kobo) })

  it.each(['2,5', '12,50', '1,25', ',5', '0,5', '0,500', ',500', '1,2,3', '1.250,00', '1.2,5', '1.250', '2 5', '12 50', '1,00,000', '1,2500'])(
    'refuses %j, and says how to write it', typed => {
      expect(parseNaira(typed)).toBeNull()
      expect(amountWords(typed, 'Type an amount.')).toBe(HOW)
    })

  it.each(['２５', '1e3', '-1', '+5', '7 tablets', '½', '', ' ', '₦'])('refuses %j in the page’s own words', typed => {
    expect(parseNaira(typed)).toBeNull()
    expect(amountWords(typed, 'Type an amount.')).toBe('Type an amount.')
  })
})

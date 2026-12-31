import { describe, expect, it } from 'vitest'
import { finerThan, typedNumber } from './typedNumber'

describe('typedNumber', () => {
  it('reads a number as typed, and nothing else', () => {
    for (const [typed, number] of [['7.1', 7.1], [' 7.10 ', 7.1], ['.5', 0.5], ['5.', 5], ['-2,5', -2.5], ['4,1', 4.1], ['4,10', 4.1], ['0,125', 0.125],
      ['12,3456', 12.3456], ['1.2e5', 120000], ['150000', 150000], ['+1', 1]] as const) expect(typedNumber(typed), typed).toBe(number)
    for (const typed of ['', ' ', '-', '.', ',', ',5', '4,', '4,100', '150,000', '1,500,000', '1,500.5', '1.500,5', '7.1.2', '12 000', '0x10', 'Infinity', 'NaN',
      '1e999', '<5', '5 g/dL', '١٢']) expect(typedNumber(typed), typed).toBeNull()
  })

  it('leaves out marks that can’t be seen, as copied from a message', () => {
    expect([typedNumber('\u200e7.1\u200f'), typedNumber('\u202a150000\u202c'), typedNumber('\ufeff4,1')]).toEqual([7.1, 150000, 4.1])
  })

  it('takes a comma before three figures as the decimal point only where no number reaches 1000', () => {
    expect([typedNumber('3,255', true), typedNumber('12,500', true), typedNumber('1,500,000', true), typedNumber('3,255')]).toEqual([3.255, 12.5, null, null])
  })

  it('counts decimal places by the number, not by how it was typed', () => {
    expect([finerThan(36.5, 1), finerThan(36.55, 1), finerThan(3.255, 3), finerThan(70.1255, 3), finerThan(72, 0), finerThan(72.5, 0), finerThan(0.07, 2)])
      .toEqual([false, true, false, true, false, true, false])
  })
})

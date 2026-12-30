import { describe, expect, it } from 'vitest'
import { HidApiError } from '@hid/http'
import { newPasswordProblem, newPasswordRefusal, passwordLength, PASSWORD_NOT_TAKEN_NOW, PASSWORD_TOO_COMMON } from '../authSteps'

/** The pages count a new password as Identity does (class-validator's length): one it would refuse is never sent. */
describe('the length of a new password', () => {
  it.each([
    ['plain letters', '8 chars.', 8],
    ['Yoruba letters with their own code points', 'ọ̀rẹ́ẹ̀', 'ọ̀rẹ́ẹ̀'.length],
    ['emoji, one each', '😀😀😀😀', 4],
    ['emoji drawn with a variation selector, one each', '❤️❤️❤️❤️', 4],
    ['nothing', '', 0],
  ])('counts %s', (_what, password, length) => {
    expect(passwordLength(password)).toBe(length)
  })

  it('takes 8 to 256 characters and says which end is wrong', () => {
    expect(newPasswordProblem('x'.repeat(7))).toBe('Use at least 8 characters.')
    expect(newPasswordProblem('😀'.repeat(7))).toBe('Use at least 8 characters.')
    for (const password of ['x'.repeat(8), '😀'.repeat(8), 'x'.repeat(256), '😀'.repeat(256)]) expect(newPasswordProblem(password)).toBeUndefined()
    expect(newPasswordProblem('x'.repeat(257))).toBe('Use at most 256 characters.')
  })
})

describe('a new password that was refused', () => {
  const refused = (status: number, code: string, details?: unknown) => new HidApiError(status, 'x', { code, details })
  const named = (...fields: string[]) => fields.map(field => ({ field, messages: ['x'] }))

  it.each([
    ['one of 8 characters', refused(400, 'VALIDATION_FAILED'), 8, PASSWORD_NOT_TAKEN_NOW],
    ['one of 11, named by the answer', refused(400, 'VALIDATION_FAILED', named('password')), 11, PASSWORD_NOT_TAKEN_NOW],
    ['one of 11, named with others', refused(400, 'VALIDATION_FAILED', named('licenceNumber', 'password')), 11, PASSWORD_NOT_TAKEN_NOW],
    ['one of 11 when only another field is named', refused(400, 'VALIDATION_FAILED', named('dateOfBirth')), 11, undefined],
    ['one of 12', refused(400, 'VALIDATION_FAILED'), 12, undefined],
    ['none sent', refused(400, 'VALIDATION_FAILED'), 0, undefined],
    ['a very common one', refused(400, 'PASSWORD_TOO_COMMON'), 9, PASSWORD_TOO_COMMON],
    ['another refusal', refused(409, 'CONFLICT'), 9, undefined],
    ['no answer', new TypeError('x'), 9, undefined],
  ])('%s', (_what, reason, length, words) => { expect(newPasswordRefusal(reason, 'x'.repeat(length))).toBe(words) })
})

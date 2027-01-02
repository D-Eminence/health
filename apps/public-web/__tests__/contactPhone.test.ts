import { describe, expect, it } from 'vitest'
import { validateDemoRequest } from '@/lib/demo-request'
import { EMPTY_REFERRAL, validateReferral } from '@/lib/referral'

/**
 * hid-system takes a contact phone of 7 to 32 characters, a "+" at the front counted (CreateDemoRequestDto contactPhone).
 * The site's check let a "+" and 32 more through, which came back as a refusal after sending.
 */
const inDemo = (phone: string) => validateDemoRequest({ service: 'general', facility: 'Lagos General Hospital', contactName: 'Ada Okafor',
  role: 'doctor', otherRole: '', email: 'ada@example.com', phone, notes: '' }).phone
const inReferral = (referrerPhone: string) => validateReferral({ ...EMPTY_REFERRAL, referrerPhone }).referrerPhone

describe('the phone number on the public forms, as long as hid-system takes it', () => {
  it.each(['', '+234 803 000 0000', '0803 000 0000', '1234567', `+${'2'.repeat(31)}`, '2'.repeat(32), `  +${'2'.repeat(31)}  `])('takes “%s”', phone => {
    expect(inDemo(phone)).toBeUndefined()
    expect(inReferral(phone)).toBeUndefined()
  })

  it.each([`+${'2'.repeat(32)}`, '2'.repeat(33), '+12345', '0803-ABC-0000'])('asks for another one for “%s”', phone => {
    expect(inDemo(phone)).toBe('Enter a valid phone number.')
    expect(inReferral(phone)).toBe('Enter a valid phone number.')
  })
})

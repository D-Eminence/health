import { describe, expect, it } from 'vitest'
import { parseSameMedicine } from '../../../staff/sameMedicine'

const MATCH = { prescriptionId: 'a0000000-0000-4000-8000-000000000001', encounterId: 'b0000000-0000-4000-8000-000000000001',
  medicationDisplay: 'Amoxicillin 250 mg capsules', status: 'active', startsOn: '2026-12-20', endsOn: null,
  createdAt: '2026-12-20T09:00:00.000Z', matchedBy: 'name' }
const ONE = 'This patient already has a current prescription for this medicine. Check it before you continue.'

describe('the same-medicine check as the EHR answers it (ORD-10)', () => {
  it('reads the matches in the EHR’s order, with its own words', () => {
    expect(parseSameMedicine({ checked: true, matches: [MATCH, { ...MATCH, status: 'on_hold', startsOn: null, endsOn: '2026-12-31' }], message: ONE })).toEqual({
      checked: true, message: ONE, matches: [
        { medicine: 'Amoxicillin 250 mg capsules', status: 'active', startsOn: '2026-12-20', endsOn: null, writtenAt: '2026-12-20T09:00:00.000Z' },
        { medicine: 'Amoxicillin 250 mg capsules', status: 'on_hold', startsOn: null, endsOn: '2026-12-31', writtenAt: '2026-12-20T09:00:00.000Z' }] })
    expect(parseSameMedicine({ checked: true, matches: [], message: null })).toEqual({ checked: true, message: null, matches: [] })
  })

  it('reads a check that could not run as that, never as nothing found', () => {
    expect(parseSameMedicine({ checked: false, matches: [], message: null })).toEqual({ checked: false, message: null, matches: [] })
  })

  it.each([
    ['nothing', undefined], ['a list', []], ['no matches', { checked: true, message: null }],
    ['no word on whether it ran', { matches: [], message: null }],
    ['a match with no medicine', { checked: true, matches: [{ ...MATCH, medicationDisplay: '' }], message: ONE }],
    ['a match with no status', { checked: true, matches: [{ ...MATCH, status: undefined }], message: ONE }],
    ['one match that can’t be read among others', { checked: true, matches: [MATCH, null], message: ONE }],
    ['matches with no message', { checked: true, matches: [MATCH], message: null }],
  ])('refuses %s: never shown in part, never taken for nothing found', (_what, answer) => {
    expect(() => parseSameMedicine(answer)).toThrow()
  })
})

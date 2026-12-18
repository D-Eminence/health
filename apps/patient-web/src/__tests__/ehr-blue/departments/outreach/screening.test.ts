import { describe, expect, it } from 'vitest'
import {
  bmiOf, bothChanged, checkScreening, fieldNamedIn, medicineRow, mergeOnto, NOTHING_RECORDED, parseNumber, rebaseInput, screeningForm, type ScreeningForm,
  withUnfinishedLeftOut,
} from '../../../../ehr-blue/departments/outreach/screening'

/* The health checks' own rules, as outreach-api 0118 checks them. Fictional values only. */

const empty = screeningForm(null)
const form = (changes: Partial<ScreeningForm>): ScreeningForm => ({ ...empty, ...changes })

describe('checkScreening', () => {
  it('sends null for everything not recorded, and says when nothing is', () => {
    const { input, errors, empty: nothing } = checkScreening(empty)
    expect(errors).toEqual({})
    expect(nothing).toBe(true)
    expect(Object.values(input).every(value => value === null)).toBe(true)
    expect(NOTHING_RECORDED).toBe('Enter at least one health check before saving.')
  })

  it('takes every field in range, as Outreach takes them', () => {
    const { input, errors, empty: nothing } = checkScreening(form({
      bpSystolic: '120', bpDiastolic: '80', pulseBpm: '72', temperatureC: '36,8', weightKg: '64.5', heightCm: '165',
      glucoseValue: '5.6', glucoseUnit: 'mmol/L', glucoseTiming: 'fasting', malariaRdt: 'negative', hearingLeft: 'pass', hearingRight: 'refer',
      mainComplaint: ' Headache ', seenByClinician: 'yes', clinicianName: 'Dr Demo', outcome: 'Rest and fluids.',
      medicines: [medicineRow('Paracetamol', '500 mg'), medicineRow('ORS', ''), medicineRow('', '')], referred: 'yes', referredTo: 'General Hospital',
    }))
    expect(errors).toEqual({})
    expect(nothing).toBe(false)
    expect(input).toEqual({
      bpSystolic: 120, bpDiastolic: 80, pulseBpm: 72, temperatureC: 36.8, weightKg: 64.5, heightCm: 165,
      glucoseValue: 5.6, glucoseUnit: 'mmol/L', glucoseTiming: 'fasting', malariaRdt: 'negative', hearingLeft: 'pass', hearingRight: 'refer',
      mainComplaint: 'Headache', seenByClinician: true, clinicianName: 'Dr Demo', outcome: 'Rest and fluids.',
      medicinesGiven: [{ name: 'Paracetamol', dose: '500 mg' }, { name: 'ORS', dose: null }], referred: true, referredTo: 'General Hospital',
    })
  })

  it('needs both blood pressure numbers or neither, the bottom below the top', () => {
    expect(checkScreening(form({ bpSystolic: '120' })).errors).toEqual({ bpDiastolic: 'Enter both blood pressure numbers, or neither.' })
    expect(checkScreening(form({ bpDiastolic: '80' })).errors).toEqual({ bpSystolic: 'Enter both blood pressure numbers, or neither.' })
    expect(checkScreening(form({ bpSystolic: '90', bpDiastolic: '90' })).errors.bpDiastolic).toBe('The bottom number must be lower than the top number.')
  })

  it.each([
    ['bpSystolic', '49'], ['bpSystolic', '301'], ['bpSystolic', '120.5'], ['bpDiastolic', '19'], ['bpDiastolic', '201'],
    ['pulseBpm', '19'], ['pulseBpm', '251'], ['temperatureC', '29.9'], ['temperatureC', '45.1'], ['temperatureC', '36.55'],
    ['weightKg', '0.4'], ['weightKg', '400.1'], ['weightKg', '60.25'], ['heightCm', '29'], ['heightCm', '251'], ['heightCm', 'abc'],
  ] as const)('refuses %s = %s', (field, value) => {
    const changes: Partial<ScreeningForm> = field === 'bpSystolic' ? { bpSystolic: value, bpDiastolic: '10' }
      : field === 'bpDiastolic' ? { bpSystolic: '250', bpDiastolic: value } : { [field]: value }
    expect(checkScreening(form(changes)).errors[field]).toBeTruthy()
  })

  it.each([['bpSystolic', '50'], ['bpSystolic', '300'], ['temperatureC', '30.0'], ['temperatureC', '45'], ['weightKg', '0.5'], ['heightCm', '250']] as const)(
    'takes the edge %s = %s', (field, value) => {
      const changes: Partial<ScreeningForm> = field === 'bpSystolic' ? { bpSystolic: value, bpDiastolic: '40' } : { [field]: value }
      expect(checkScreening(form(changes)).errors).toEqual({})
    })

  it('takes a blood sugar reading without fasting or random, in the unit chosen and its range, and sends neither without a reading', () => {
    // Owner, 17 Dec 2026: nothing left empty stops a save. The timing is then not known.
    expect(form({}).glucoseUnit).toBe('')
    expect(checkScreening(form({ glucoseValue: '5.6', glucoseUnit: 'mmol/L' })))
      .toMatchObject({ errors: {}, input: { glucoseValue: 5.6, glucoseUnit: 'mmol/L', glucoseTiming: null } })
    // No unit is preselected (the clinical lead, hid-system#258, 17 Dec 2026): a reading typed without one means nothing
    // alone (a mg/dL meter's 30 is a severe low, 30 mmol/L a very high), so only that part is marked, and Save leaves it
    // out (withUnfinishedLeftOut, on every save path).
    const noUnit = checkScreening(form({ glucoseValue: '30', pulseBpm: '72' }))
    expect(noUnit.errors).toEqual({ glucoseUnit: 'Choose the unit of the blood sugar reading.' })
    expect(withUnfinishedLeftOut(noUnit.input, noUnit.errors, null).input)
      .toMatchObject({ pulseBpm: 72, glucoseValue: null, glucoseUnit: null, glucoseTiming: null })
    expect(checkScreening(form({ glucoseValue: '41', glucoseUnit: 'mmol/L', glucoseTiming: 'random' })).errors.glucoseValue)
      .toBe('Enter a reading from 1.0 to 40.0 mmol/L.')
    expect(checkScreening(form({ glucoseValue: '17', glucoseUnit: 'mg/dL', glucoseTiming: 'random' })).errors.glucoseValue)
      .toBe('Enter a reading from 18 to 720 mg/dL.')
    expect(checkScreening(form({ glucoseValue: '720', glucoseUnit: 'mg/dL', glucoseTiming: 'random' })).errors).toEqual({})
    expect(checkScreening(form({ glucoseValue: '5.65', glucoseUnit: 'mmol/L', glucoseTiming: 'random' })).errors.glucoseValue).toBeTruthy()
    const unitOnly = checkScreening(form({ glucoseUnit: 'mmol/L', glucoseTiming: 'fasting', malariaRdt: 'not_done' }))
    expect(unitOnly.errors).toEqual({})
    expect(unitOnly.input).toMatchObject({ glucoseValue: null, glucoseUnit: null, glucoseTiming: null })
  })

  it('sends the clinician’s name only when seen, and where to only when referred', () => {
    const { input } = checkScreening(form({ seenByClinician: 'no', clinicianName: 'Dr Demo', referred: 'no', referredTo: 'Clinic' }))
    expect(input).toMatchObject({ seenByClinician: false, clinicianName: null, referred: false, referredTo: null })
  })

  it('keeps words to Outreach’s lengths, and a medicine needs its name', () => {
    const row = medicineRow('', '1 tablet')
    const { errors } = checkScreening(form({ mainComplaint: 'x'.repeat(201), outcome: 'x'.repeat(501), seenByClinician: 'yes',
      clinicianName: 'x'.repeat(101), referred: 'yes', referredTo: 'x'.repeat(201), medicines: [row] }))
    expect(errors).toEqual({ mainComplaint: 'Keep this to 200 characters.', outcome: 'Keep this to 500 characters.',
      clinicianName: 'Keep this to 100 characters.', referredTo: 'Keep this to 200 characters.',
      [`medicine-${row.key}-name`]: 'Enter the medicine’s name, as given.' })
  })
})

describe('text as Outreach keeps it', () => {
  it('sends text trimmed, each run of spaces and line breaks one space, medicines too', () => {
    const form = { ...screeningForm(null), mainComplaint: '  Headache\n\nfor  3 days ', outcome: 'Rest.\r\nFluids.',
      seenByClinician: 'yes' as const, clinicianName: 'Dr  Ada\tTestperson', referred: 'yes' as const, referredTo: 'General\nHospital  Ilorin',
      medicines: [medicineRow('  Paracetamol\n500 mg ', '1  tablet\nthree times a day')] }
    const { input } = checkScreening(form)
    expect(input).toMatchObject({ mainComplaint: 'Headache for 3 days', outcome: 'Rest. Fluids.', clinicianName: 'Dr Ada Testperson',
      referredTo: 'General Hospital Ilorin', medicinesGiven: [{ name: 'Paracetamol 500 mg', dose: '1 tablet three times a day' }] })
  })
})

describe('the helpers', () => {
  it('works out BMI from weight and height, for display only', () => {
    expect(bmiOf({ weightKg: '64.5', heightCm: '165' })).toBe('23.7')
    expect(bmiOf({ weightKg: '64.5', heightCm: '' })).toBeNull()
    expect(bmiOf({ weightKg: '1000', heightCm: '165' })).toBeNull()
  })

  it('reads numbers with at most the decimals allowed', () => {
    expect(parseNumber('36.8', 1)).toBe(36.8)
    expect(parseNumber('36,8', 1)).toBe(36.8)
    expect(parseNumber('36.85', 1)).toBeUndefined()
    expect(parseNumber('120.0', 0)).toBeUndefined()
    expect(parseNumber('-5', 1)).toBeUndefined()
  })

  it('finds the field a refusal names, the longest name first', () => {
    expect(fieldNamedIn('referredTo must be at most 200 characters')).toBe('referredTo')
    expect(fieldNamedIn('bpDiastolic must be below bpSystolic')).toBe('bpDiastolic')
    expect(fieldNamedIn('something else')).toBeNull()
    expect(fieldNamedIn(null)).toBeNull()
  })

  it('fills the form from a saved screening', () => {
    const saved = screeningForm({ bpSystolic: 130, bpDiastolic: 85, pulseBpm: null, temperatureC: 37.2, weightKg: null, heightCm: null,
      glucoseValue: null, glucoseUnit: null, glucoseTiming: null, malariaRdt: 'positive', hearingLeft: null, hearingRight: null,
      mainComplaint: null, seenByClinician: true, clinicianName: 'Dr Demo', outcome: null, medicinesGiven: [{ name: 'ACT', dose: null }],
      referred: false, referredTo: null, caseId: 'case-1', version: 2, recordedAt: '', recordedByMembershipId: 'm', updatedAt: '' })
    expect(saved).toMatchObject({ bpSystolic: '130', bpDiastolic: '85', temperatureC: '37.2', malariaRdt: 'positive', seenByClinician: 'yes',
      referred: 'no', clinicianName: 'Dr Demo' })
    expect(saved.medicines.map(row => [row.name, row.dose])).toEqual([['ACT', '']])
  })
})

/*
 * Several people saving the same registration (owner, 17 Dec 2026): what one station changed goes on top of another's
 * save by groups of fields saved together, never mixing a reading with the other station's unit or a top number with
 * their bottom one, and only a true clash is said or kept to check.
 */
describe('merging two stations’ checks', () => {
  it('keeps a blood sugar typed in mmol/L whole against another station’s mg/dL reading', () => {
    const theirs = form({ glucoseValue: '100', glucoseUnit: 'mg/dL' })
    const mine = form({ glucoseValue: '20.0', glucoseUnit: 'mmol/L' })
    const merged = mergeOnto(theirs, mine, empty).form
    expect([merged.glucoseValue, merged.glucoseUnit]).toEqual(['20.0', 'mmol/L'])
    expect(bothChanged(theirs, mine, empty)).toEqual(['glucoseValue'])
  })

  it('never puts a blood sugar typed without its unit over another station’s reading', () => {
    // The clinical lead, hid-system#258, 17 Dec 2026: with no unit chosen the reading is marked and left out of the
    // save, so their 100 mg/dL stays as Outreach holds it.
    const theirs = form({ glucoseValue: '100', glucoseUnit: 'mg/dL' })
    const mine = form({ glucoseValue: '30' })
    const merged = mergeOnto(theirs, mine, empty).form
    const checked = checkScreening(merged)
    expect(checked.errors).toEqual({ glucoseUnit: 'Choose the unit of the blood sugar reading.' })
    const theirsSaved = checkScreening(theirs).input
    expect(withUnfinishedLeftOut(checked.input, checked.errors, theirsSaved).input)
      .toMatchObject({ glucoseValue: 100, glucoseUnit: 'mg/dL' })
  })

  it('keeps a blood pressure pair whole when only one number was changed here', () => {
    const before = form({ bpSystolic: '120', bpDiastolic: '80' })
    const merged = mergeOnto(form({ bpSystolic: '160', bpDiastolic: '100' }), form({ bpSystolic: '140', bpDiastolic: '80' }), before).form
    expect([merged.bpSystolic, merged.bpDiastolic]).toEqual(['140', '80'])
  })

  it('leaves their reading alone when only a unit was chosen here, with nothing typed', () => {
    const theirs = form({ glucoseValue: '5.6', glucoseUnit: 'mmol/L', glucoseTiming: 'fasting' })
    const merged = mergeOnto(theirs, form({ glucoseUnit: 'mg/dL' }), empty).form
    expect([merged.glucoseValue, merged.glucoseUnit, merged.glucoseTiming]).toEqual(['5.6', 'mmol/L', 'fasting'])
    expect(bothChanged(theirs, form({ glucoseUnit: 'mg/dL' }), empty)).toEqual([])
  })

  it('keeps their timing added to the same reading, and says nothing', () => {
    const theirs = form({ glucoseValue: '5.0', glucoseTiming: 'fasting' })
    const mine = form({ glucoseValue: '5.0' })
    expect(mergeOnto(theirs, mine, empty).form.glucoseTiming).toBe('fasting')
    expect(bothChanged(theirs, mine, empty)).toEqual([])
  })

  it('names a field both changed to the same value as no clash', () => {
    expect(bothChanged(form({ pulseBpm: '80' }), form({ pulseBpm: '80' }), form({ pulseBpm: '70' }))).toEqual([])
    expect(bothChanged(form({ pulseBpm: '90' }), form({ pulseBpm: '80' }), form({ pulseBpm: '70' }))).toEqual(['pulseBpm'])
  })

  const NULLS = checkScreening(empty).input
  it('on this device, needs checking only when a group was changed differently by both', () => {
    // Their "referred" yes, and this device's yes with where to: no clash, this device's whole referral.
    const referred = rebaseInput({ ...NULLS, referred: true }, { ...NULLS, referred: true, referredTo: 'General Hospital' }, null)
    expect(referred.conflicts).toEqual([])
    expect([referred.input.referred, referred.input.referredTo]).toEqual([true, 'General Hospital'])
    // Their 5.0 fasting, and this device's 5.0 with no timing: no clash, their timing kept.
    const sugar = rebaseInput({ ...NULLS, glucoseValue: 5, glucoseUnit: 'mmol/L', glucoseTiming: 'fasting' },
      { ...NULLS, glucoseValue: 5, glucoseUnit: 'mmol/L' }, null)
    expect(sugar.conflicts).toEqual([])
    expect(sugar.input.glucoseTiming).toBe('fasting')
    // Different readings: a clash, kept to check.
    const clash = rebaseInput({ ...NULLS, glucoseValue: 100, glucoseUnit: 'mg/dL' }, { ...NULLS, glucoseValue: 20, glucoseUnit: 'mmol/L' }, null)
    expect(clash.conflicts.sort()).toEqual(['glucoseMeterLimit', 'glucoseTiming', 'glucoseUnit', 'glucoseValue'].filter(key => key in NULLS).sort())
    expect([clash.input.glucoseValue, clash.input.glucoseUnit]).toEqual([20, 'mmol/L'])
  })
})

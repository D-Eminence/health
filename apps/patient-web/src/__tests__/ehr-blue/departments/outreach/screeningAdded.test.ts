import { describe, expect, it } from 'vitest'
import type { OutreachScreening, OutreachScreeningInput } from '../../../../staff/api'
import {
  checkScreening, FIELD_LABELS, FIELD_ORDER, fieldNamedIn, formFromKept, knownOffers, OUTREACH_SCREENING_NEW_FIELDS, outsideUsualRange,
  readingsOf, keptForm, sameInput, screeningFindings, screeningForm, screeningInputOf, skippedFields, withUnfinishedLeftOut, type KeptScreeningForm,
  type ScreeningForm,
} from '../../../../ehr-blue/departments/outreach/screening'
import { CLINICAL_LINES, FINDING_TEXT } from '../../../../ehr-blue/departments/outreach/clinicalLines'

/*
 * The health checks outreach-api 0170 added (breathing rate, oxygen level, haemoglobin, PCV, urine protein and glucose,
 * cholesterol, and a meter's LO or HI for haemoglobin, cholesterol and blood sugar): on the form and sent only where
 * Outreach offers them, a key not sent left as Outreach holds it, and the two prompts (FLAG and REFER TODAY) with their
 * lines in one place (clinicalLines.ts; the clinical lead's review of 17 Dec 2026). Fictional values only.
 */

const empty = screeningForm(null)
const form = (changes: Partial<ScreeningForm>): ScreeningForm => ({ ...empty, ...changes })
const ALL = [...OUTREACH_SCREENING_NEW_FIELDS]

const OLD_NULLS: OutreachScreeningInput = {
  bpSystolic: null, bpDiastolic: null, pulseBpm: null, temperatureC: null, weightKg: null, heightCm: null, glucoseValue: null,
  glucoseUnit: null, glucoseTiming: null, malariaRdt: null, hearingLeft: null, hearingRight: null, mainComplaint: null,
  seenByClinician: null, clinicianName: null, outcome: null, medicinesGiven: null, referred: null, referredTo: null,
}

describe('the fields added since 0118', () => {
  it('are never sent while Outreach offers none of them (an older Outreach refuses keys it does not know)', () => {
    const typed = form({ pulseBpm: '72', respiratoryRate: '18', spo2Percent: '97', haemoglobinGDl: '12.5', pcvPercent: '38',
      urineProtein: 'trace', urineGlucose: 'negative', cholesterolValue: '5.2', cholesterolUnit: 'mmol/L' })
    const { input, errors } = checkScreening(typed)
    expect(errors).toEqual({})
    expect(Object.keys(input)).toEqual(Object.keys(OLD_NULLS))
    expect(input).toEqual({ ...OLD_NULLS, pulseBpm: 72 })
  })

  it('are sent, after 0118’s, only as offered; one not offered is left out', () => {
    const typed = form({ respiratoryRate: '18', spo2Percent: '97', haemoglobinGDl: '12,5', pcvPercent: '38',
      urineProtein: 'plus2', urineGlucose: 'not_done', cholesterolValue: '210', cholesterolUnit: 'mg/dL' })
    const all = checkScreening(typed, ALL)
    expect(all.errors).toEqual({})
    expect(Object.keys(all.input)).toEqual([...Object.keys(OLD_NULLS), ...ALL])
    expect(all.input).toEqual({ ...OLD_NULLS, respiratoryRate: 18, spo2Percent: 97, haemoglobinGDl: 12.5, haemoglobinMeterLimit: null, pcvPercent: 38,
      urineProtein: 'plus2', urineGlucose: 'not_done', cholesterolValue: 210, cholesterolUnit: 'mg/dL', cholesterolMeterLimit: null, glucoseMeterLimit: null })
    const some = checkScreening(typed, ['spo2Percent', 'respiratoryRate', 'somethingNew'])
    expect(some.input).toEqual({ ...OLD_NULLS, respiratoryRate: 18, spo2Percent: 97 })
    expect(knownOffers(['spo2Percent', 'respiratoryRate', 'somethingNew', 7])).toEqual(['respiratoryRate', 'spo2Percent'])
  })

  it('sends null for one offered and not recorded, so nothing is recorded yet', () => {
    const { input, empty: nothing } = checkScreening(empty, ALL)
    expect(nothing).toBe(true)
    expect(Object.values(input).every(value => value === null)).toBe(true)
    expect(Object.keys(input)).toHaveLength(Object.keys(OLD_NULLS).length + ALL.length)
  })

  it.each([
    ['respiratoryRate', '3'], ['respiratoryRate', '101'], ['respiratoryRate', '18.5'], ['spo2Percent', '49'], ['spo2Percent', '101'],
    ['haemoglobinGDl', '1.9'], ['haemoglobinGDl', '25.1'], ['haemoglobinGDl', '12.55'], ['pcvPercent', '5'], ['pcvPercent', '76'], ['pcvPercent', '36.5'],
  ] as const)('refuses %s = %s', (field, value) => {
    expect(checkScreening(form({ [field]: value }), ALL).errors[field]).toBeTruthy()
    // Not offered, it is not judged at all.
    expect(checkScreening(form({ [field]: value })).errors).toEqual({})
  })

  it.each([
    ['respiratoryRate', '4'], ['respiratoryRate', '100'], ['spo2Percent', '50'], ['spo2Percent', '100'], ['haemoglobinGDl', '2.0'], ['haemoglobinGDl', '25'],
    ['pcvPercent', '6'], ['pcvPercent', '75'],
  ] as const)('takes the edge %s = %s', (field, value) => {
    expect(checkScreening(form({ [field]: value }), ALL).errors).toEqual({})
  })

  it('takes a cholesterol reading in its unit (mmol/L until another is chosen), in the unit’s range', () => {
    expect(empty.cholesterolUnit).toBe('mmol/L')
    expect(checkScreening(form({ cholesterolValue: '5.2' }), ALL)).toMatchObject({ errors: {}, input: { cholesterolValue: 5.2, cholesterolUnit: 'mmol/L' } })
    // A unit left empty by an earlier build: only that part is marked.
    expect(checkScreening(form({ cholesterolValue: '5.2', cholesterolUnit: '' }), ALL).errors).toEqual({ cholesterolUnit: 'Choose the unit of the cholesterol reading.' })
    expect(checkScreening(form({ cholesterolValue: '20.1', cholesterolUnit: 'mmol/L' }), ALL).errors.cholesterolValue).toBe('Enter a reading from 1.0 to 20.0 mmol/L.')
    expect(checkScreening(form({ cholesterolValue: '38', cholesterolUnit: 'mg/dL' }), ALL).errors.cholesterolValue).toBe('Enter a reading from 39 to 770 mg/dL.')
    expect(checkScreening(form({ cholesterolValue: '771', cholesterolUnit: 'mg/dL' }), ALL).errors.cholesterolValue).toBeTruthy()
    expect(checkScreening(form({ cholesterolValue: '1.0', cholesterolUnit: 'mmol/L' }), ALL).errors).toEqual({})
    expect(checkScreening(form({ cholesterolValue: '770', cholesterolUnit: 'mg/dL' }), ALL).errors).toEqual({})
    expect(checkScreening(form({ cholesterolValue: '39', cholesterolUnit: 'mg/dL' }), ALL).errors).toEqual({})
    // A unit alone is not a reading: neither is sent.
    const unitOnly = checkScreening(form({ cholesterolUnit: 'mmol/L' }), ALL)
    expect(unitOnly.input.cholesterolUnit).toBeNull()
    expect(unitOnly.empty).toBe(true)
    // Saved together, left out together.
    expect(skippedFields('cholesterolUnit')).toEqual(['cholesterolValue', 'cholesterolUnit', 'cholesterolMeterLimit'])
  })

  it('takes a meter’s LO or HI instead of a reading, never with it (so nobody types a made-up number)', () => {
    // Haemoglobin LO: no value sent.
    const lowHb = checkScreening(form({ haemoglobinMeterLimit: 'below' }), ALL)
    expect(lowHb.errors).toEqual({})
    expect(lowHb.input).toMatchObject({ haemoglobinGDl: null, haemoglobinMeterLimit: 'below' })
    expect(lowHb.empty).toBe(false)
    expect(checkScreening(form({ haemoglobinMeterLimit: 'below', haemoglobinGDl: '5.0' }), ALL).errors.haemoglobinMeterLimit).toBeTruthy()
    // Cholesterol HI: its unit is not needed, and kept with it as chosen.
    expect(checkScreening(form({ cholesterolMeterLimit: 'above', cholesterolUnit: '' }), ALL)).toMatchObject({ errors: {}, input: { cholesterolValue: null, cholesterolUnit: null, cholesterolMeterLimit: 'above' } })
    expect(checkScreening(form({ cholesterolMeterLimit: 'above', cholesterolUnit: 'mg/dL' }), ALL).input).toMatchObject({ cholesterolUnit: 'mg/dL', cholesterolMeterLimit: 'above' })
    expect(checkScreening(form({ cholesterolMeterLimit: 'above', cholesterolValue: '6.0' }), ALL).errors.cholesterolMeterLimit).toBeTruthy()
    // Blood sugar LO: fasting or random is recorded when chosen, and never needed (owner, 17 Dec 2026).
    expect(checkScreening(form({ glucoseMeterLimit: 'below' }), ALL)).toMatchObject({ errors: {}, input: { glucoseValue: null, glucoseTiming: null, glucoseMeterLimit: 'below' } })
    expect(checkScreening(form({ glucoseMeterLimit: 'below', glucoseTiming: 'random', glucoseUnit: '' }), ALL).input)
      .toMatchObject({ glucoseValue: null, glucoseUnit: null, glucoseTiming: 'random', glucoseMeterLimit: 'below' })
    expect(checkScreening(form({ glucoseMeterLimit: 'above', glucoseValue: '20', glucoseUnit: 'mmol/L', glucoseTiming: 'random' }), ALL).errors.glucoseMeterLimit).toBeTruthy()
    // Not offered: never sent, and the reading is judged as before.
    expect('glucoseMeterLimit' in checkScreening(form({ glucoseMeterLimit: 'below', glucoseTiming: 'random' })).input).toBe(false)
  })

  it('reads a saved screening back, with the fields it carries, and is focused and named in order', () => {
    const saved = { ...OLD_NULLS, respiratoryRate: 22, spo2Percent: 95, haemoglobinGDl: 11.2, pcvPercent: 34, urineProtein: 'trace', urineGlucose: null,
      cholesterolValue: 4.9, cholesterolUnit: 'mmol/L', caseId: 'case-1', version: 2, recordedAt: '2026-12-17T09:00:00.000Z',
      recordedByMembershipId: 'membership-demo-1', updatedAt: '2026-12-17T09:00:00.000Z' } as OutreachScreening
    expect(screeningForm(saved)).toMatchObject({ respiratoryRate: '22', spo2Percent: '95', haemoglobinGDl: '11.2', pcvPercent: '34',
      urineProtein: 'trace', urineGlucose: '', cholesterolValue: '4.9', cholesterolUnit: 'mmol/L' })
    expect(screeningInputOf(saved)).toEqual({ ...OLD_NULLS, respiratoryRate: 22, spo2Percent: 95, haemoglobinGDl: 11.2, pcvPercent: 34,
      urineProtein: 'trace', urineGlucose: null, cholesterolValue: 4.9, cholesterolUnit: 'mmol/L' })
    // From an older Outreach (none of the keys): none are sent back.
    const older = { ...OLD_NULLS, pulseBpm: 70, caseId: 'case-1', version: 1, recordedAt: '', recordedByMembershipId: '', updatedAt: '' } as OutreachScreening
    expect(Object.keys(screeningInputOf(older))).toEqual(Object.keys(OLD_NULLS))
    expect(FIELD_ORDER.indexOf('respiratoryRate')).toBe(FIELD_ORDER.indexOf('pulseBpm') + 1)
    expect(FIELD_ORDER.indexOf('spo2Percent')).toBe(FIELD_ORDER.indexOf('pulseBpm') + 2)
    expect(FIELD_ORDER.indexOf('urineGlucose')).toBeLessThan(FIELD_ORDER.indexOf('outcome'))
    expect(FIELD_LABELS.respiratoryRate).toBe('Breathing rate')
    expect(fieldNamedIn('respiratoryRate must not be greater than 100')).toBe('respiratoryRate')
    expect(fieldNamedIn('cholesterolUnit must be one of')).toBe('cholesterolUnit')
  })

  it('lists the readings kept on this device in the form’s words', () => {
    const readings = readingsOf(keptForm(form({ respiratoryRate: '18', spo2Percent: '97', haemoglobinGDl: '12.5', pcvPercent: '38',
      urineProtein: 'plus1', urineGlucose: 'negative', cholesterolValue: '5.2', cholesterolUnit: 'mmol/L' })))
    expect(readings).toEqual([
      { label: 'Breathing rate', value: '18 breaths a minute' }, { label: 'Oxygen level', value: '97 %' },
      { label: 'Cholesterol', value: '5.2 mmol/L' }, { label: 'Haemoglobin', value: '12.5 g/dL' }, { label: 'PCV', value: '38 %' },
      { label: 'Urine protein', value: '+' }, { label: 'Urine glucose', value: 'Negative' },
    ])
    expect(readingsOf(keptForm(form({ haemoglobinMeterLimit: 'below', glucoseMeterLimit: 'above', glucoseTiming: 'random' })))).toEqual([
      { label: 'Blood sugar', value: 'HI (above the meter’s range) random' }, { label: 'Haemoglobin', value: 'LO (below the meter’s range)' },
    ])
  })
})

describe('Save anyway, with a field added since 0118', () => {
  it('leaves an unfinished one out, as Outreach holds it, or as null when it never held it', () => {
    const typed = form({ pulseBpm: '72', respiratoryRate: '150' })
    const { input, errors } = checkScreening(typed, ALL)
    expect(errors.respiratoryRate).toBeTruthy()
    const savedBefore = { ...OLD_NULLS, respiratoryRate: 20 }
    expect(withUnfinishedLeftOut(input, errors, savedBefore).input.respiratoryRate).toBe(20)
    expect(withUnfinishedLeftOut(input, errors, null).input.respiratoryRate).toBeNull()
    // Outreach's last answer did not carry it: the key is left out, so Outreach keeps what it holds.
    expect('respiratoryRate' in withUnfinishedLeftOut(input, errors, OLD_NULLS).input).toBe(false)
  })
})

describe('sameInput', () => {
  const checked = { ...OLD_NULLS, pulseBpm: 72, medicinesGiven: [{ name: 'ORS', dose: null }] }

  it('compares field by field, whatever order the keys came in', () => {
    const reordered = Object.fromEntries(Object.entries(checked).reverse()) as unknown as OutreachScreeningInput
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(checked))
    expect(sameInput(reordered, checked)).toBe(true)
    expect(sameInput(checked, { ...checked, pulseBpm: 73 })).toBe(false)
    expect(sameInput(null, null)).toBe(true)
    expect(sameInput(checked, null)).toBe(false)
  })

  it('takes checks saved by an older page (none of the new keys) as the same as what Outreach holds with them', () => {
    // Kept on this device before the release, sent byte for byte: Outreach keeps its breathing rate, so it is not a clash.
    expect(sameInput({ ...checked, respiratoryRate: 18, spo2Percent: null }, checked)).toBe(true)
    expect(sameInput(checked, { ...checked, respiratoryRate: 18 })).toBe(true)
    // Both carry it: compared.
    expect(sameInput({ ...checked, respiratoryRate: 18 }, { ...checked, respiratoryRate: 19 })).toBe(false)
    expect(sameInput({ ...checked, respiratoryRate: null }, { ...checked, respiratoryRate: 18 })).toBe(false)
    // A 0118 field missing is null.
    const { referredTo: _gone, ...withoutReferredTo } = checked
    expect(sameInput(withoutReferredTo as OutreachScreeningInput, checked)).toBe(true)
  })
})

describe('genotype: a sensitive test since 0171, never in Outcome or advice', () => {
  it('is not on the form, and a genotype written before this release stays in Outcome or advice as text', () => {
    expect('genotype' in screeningForm(null)).toBe(false)
    const legacy = { ...OLD_NULLS, outcome: 'Genotype: SS. Blood group: O+. Drink water.', caseId: 'case-1', version: 1, recordedAt: '',
      recordedByMembershipId: '', updatedAt: '' } as OutreachScreening
    expect(screeningForm(legacy)).toMatchObject({ bloodGroup: 'O+', outcome: 'Genotype: SS. Drink water.' })
    // Saved again unchanged: the same text, in the same order.
    expect(screeningInputOf(legacy).outcome).toBe('Genotype: SS. Blood group: O+. Drink water.')
    expect(checkScreening(form({ bloodGroup: 'A+', outcome: 'Drink water.' })).input.outcome).toBe('Blood group: A+. Drink water.')
    expect(checkScreening(form({ outcome: 'Genotype: AS.' })).input.outcome).toBe('Genotype: AS.')
  })

  it('shows a genotype kept on this device by an earlier build in Outcome or advice, as it was sent', () => {
    const kept = { ...keptForm(form({ outcome: 'Drink water.' })), genotype: 'AS' } as unknown as KeptScreeningForm
    expect(formFromKept(kept).outcome).toBe('Genotype: AS. Drink water.')
    expect(formFromKept({ ...keptForm(empty), genotype: 'not a genotype' } as unknown as KeptScreeningForm).outcome).toBe('')
    expect(readingsOf(kept).map(row => row.label)).not.toContain('Genotype')
  })

  it('brings back a kept blood sugar unit only with its reading or LO or HI, never preselected (hid-system#258, 17 Dec 2026)', () => {
    // A form kept by the build that preselected mmol/L: no reading, so the unit comes back not chosen.
    expect(formFromKept({ ...keptForm(empty), pulseBpm: '72', glucoseUnit: 'mmol/L' }).glucoseUnit).toBe('')
    expect(formFromKept({ ...keptForm(empty), glucoseValue: '5.6', glucoseUnit: 'mmol/L' }).glucoseUnit).toBe('mmol/L')
    expect(formFromKept({ ...keptForm(empty), glucoseMeterLimit: 'below', glucoseUnit: 'mg/dL' }).glucoseUnit).toBe('mg/dL')
    // Cholesterol's preselected unit is kept as it was.
    expect(formFromKept({ ...keptForm(empty), cholesterolUnit: 'mmol/L' }).cholesterolUnit).toBe('mmol/L')
  })
})

describe('the prompts: FLAG and REFER TODAY (clinical lead review 17 Dec 2026)', () => {
  const levels = (changes: Partial<ScreeningForm>, person: { ageYears?: number; sex?: string } = {}) =>
    Object.fromEntries(screeningFindings(form(changes), person).map(finding => [finding.check, finding.level]))
  const prompts = (changes: Partial<ScreeningForm>, age?: number) => outsideUsualRange(form(changes), age)

  it('keeps 0118’s lines, as a flag', () => {
    expect(levels({ bpSystolic: '180', bpDiastolic: '90' })).toEqual({ bloodPressure: 'flag' })
    expect(prompts({ bpSystolic: '179', bpDiastolic: '90' })).toBe(false)
    expect(levels({ pulseBpm: '121' })).toEqual({ pulse: 'flag' })
    expect(prompts({ pulseBpm: '120' })).toBe(false)
    expect(prompts({ temperatureC: '38.0' })).toBe(true)
    expect(prompts({ glucoseValue: '11.1', glucoseUnit: 'mmol/L' })).toBe(true)
    expect(prompts({ glucoseValue: '199', glucoseUnit: 'mg/dL' })).toBe(false)
    expect(levels({ glucoseValue: '3.5', glucoseUnit: 'mmol/L' })).toEqual({ glucose: 'flag' })
    expect(levels({ glucoseValue: '19.9', glucoseUnit: 'mmol/L' })).toEqual({ glucose: 'flag' })
  })

  it('gives a typed blood sugar under 3.0 mmol/L (54 mg/dL) the LO advice and 20.0 mmol/L (360 mg/dL) or more the HI advice (final check of #399)', () => {
    const texts = (fields: Partial<ScreeningForm>) => screeningFindings(form(fields)).map(finding => [finding.level, finding.text])
    expect(texts({ glucoseValue: '2.9', glucoseUnit: 'mmol/L' })).toEqual([['refer', FINDING_TEXT.glucoseLow]])
    expect(texts({ glucoseValue: '1.0', glucoseUnit: 'mmol/L' })).toEqual([['refer', FINDING_TEXT.glucoseLow]])
    expect(texts({ glucoseValue: '3.0', glucoseUnit: 'mmol/L' })).toEqual([['flag', FINDING_TEXT.glucose]])
    expect(texts({ glucoseValue: '53', glucoseUnit: 'mg/dL' })).toEqual([['refer', FINDING_TEXT.glucoseLow]])
    expect(texts({ glucoseValue: '54', glucoseUnit: 'mg/dL' })).toEqual([['flag', FINDING_TEXT.glucose]])
    expect(texts({ glucoseValue: '20.0', glucoseUnit: 'mmol/L' })).toEqual([['refer', FINDING_TEXT.glucoseHigh]])
    expect(texts({ glucoseValue: '360', glucoseUnit: 'mg/dL' })).toEqual([['refer', FINDING_TEXT.glucoseHigh]])
    expect(texts({ glucoseValue: '359', glucoseUnit: 'mg/dL' })).toEqual([['flag', FINDING_TEXT.glucose]])
    // Her words, the same as the meter's LO and HI.
    expect(FINDING_TEXT.glucoseLow).toContain('If they\u2019re awake and can swallow, give sugar by mouth now (a sugary drink or glucose), check again in 15 minutes, and send them to hospital now. If they\u2019re drowsy or can\u2019t swallow, it\u2019s an emergency.')
    expect(FINDING_TEXT.glucoseHigh).toContain('To hospital today, sooner if vomiting, drowsy or breathing fast.')
  })

  it('refers today for a blood sugar meter’s LO or HI (severe hypo- or hyperglycaemia), as for a haemoglobin meter’s LO', () => {
    expect(levels({ glucoseMeterLimit: 'below', glucoseTiming: 'random' })).toEqual({ glucose: 'refer' })
    expect(levels({ glucoseMeterLimit: 'above', glucoseTiming: 'fasting' })).toEqual({ glucose: 'refer' })
    expect(levels({ haemoglobinMeterLimit: 'below' }, { ageYears: 30 })).toEqual({ haemoglobin: 'refer' })
    expect(levels({ haemoglobinMeterLimit: 'above' }, { ageYears: 30 })).toEqual({ haemoglobin: 'flag' })
  })

  it('gives the clinical lead’s advice for each meter LO and HI (17 Dec 2026)', () => {
    const texts = (fields: Parameters<typeof form>[0]) => screeningFindings(form(fields)).map(finding => finding.text)
    expect(texts({ glucoseMeterLimit: 'below' })).toEqual([FINDING_TEXT.glucoseMeterLow])
    expect(FINDING_TEXT.glucoseMeterLow).toMatch(/give sugar by mouth now/)
    expect(FINDING_TEXT.glucoseMeterLow).toMatch(/check again in 15 minutes, and send them to hospital now/)
    expect(FINDING_TEXT.glucoseMeterLow).toMatch(/drowsy or can.t swallow, it.s an emergency/)
    expect(texts({ glucoseMeterLimit: 'above' })).toEqual([FINDING_TEXT.glucoseMeterHigh])
    expect(FINDING_TEXT.glucoseMeterHigh).toMatch(/To hospital today, sooner if vomiting, drowsy or breathing fast/)
    expect(texts({ haemoglobinMeterLimit: 'above' })).toEqual([FINDING_TEXT.haemoglobinMeterHigh])
    expect(FINDING_TEXT.haemoglobinMeterHigh).toMatch(/Repeat it/)
    expect(levels({ cholesterolMeterLimit: 'above' })).toEqual({ cholesterol: 'flag' })
    expect(texts({ cholesterolMeterLimit: 'above' })).toEqual([FINDING_TEXT.cholesterolMeter])
    expect(FINDING_TEXT.cholesterolMeter).toMatch(/a clinician should see them/)
    expect(levels({ cholesterolMeterLimit: 'below' })).toEqual({})
  })

  it('judges an adult’s breathing rate (12 and over, or age not known): flag under 12 or over 20, refer 8 or under, or 25 or more', () => {
    for (const age of [undefined, 12, 40]) {
      expect(levels({ respiratoryRate: '20' }, { ageYears: age })).toEqual({})
      expect(levels({ respiratoryRate: '12' }, { ageYears: age })).toEqual({})
      expect(levels({ respiratoryRate: '21' }, { ageYears: age })).toEqual({ breathing: 'flag' })
      expect(levels({ respiratoryRate: '11' }, { ageYears: age })).toEqual({ breathing: 'flag' })
      expect(levels({ respiratoryRate: '24' }, { ageYears: age })).toEqual({ breathing: 'flag' })
      expect(levels({ respiratoryRate: '25' }, { ageYears: age })).toEqual({ breathing: 'refer' })
      expect(levels({ respiratoryRate: '9' }, { ageYears: age })).toEqual({ breathing: 'flag' })
      expect(levels({ respiratoryRate: '8' }, { ageYears: age })).toEqual({ breathing: 'refer' })
    }
  })

  it.each([
    // age, flags at or above (WHO fast breathing), flags under (6 to 11 confirmed in the sign-off; 1 to 5 and under 1 year
    // from the clinical lead's final check of #399)
    [0, 50, 25], [1, 40, 20], [5, 40, 20], [6, 30, 15], [11, 30, 15],
  ] as const)('judges a child’s breathing rate (age %s): %s or more flags, under %s flags, 8 or under refers', (age, high, low) => {
    expect(levels({ respiratoryRate: String(high) }, { ageYears: age })).toEqual({ breathing: 'flag' })
    expect(levels({ respiratoryRate: String(high - 1) }, { ageYears: age })).toEqual({})
    expect(levels({ respiratoryRate: String(low) }, { ageYears: age })).toEqual({})
    expect(screeningFindings(form({ respiratoryRate: String(low - 1) }), { ageYears: age }).map(finding => finding.text)).toEqual([FINDING_TEXT.breathing])
    expect(levels({ respiratoryRate: '9' }, { ageYears: age })).toEqual({ breathing: 'flag' })
    // 8 or under is REFER TODAY at any age (the clinical lead's final check of #399).
    expect(screeningFindings(form({ respiratoryRate: '8' }), { ageYears: age }).map(finding => [finding.level, finding.text]))
      .toEqual([['refer', FINDING_TEXT.breathingReferLow]])
    expect(levels({ respiratoryRate: '4' }, { ageYears: age })).toEqual({ breathing: 'refer' })
  })

  it('flags oxygen under 94 % and refers at 91 % or under', () => {
    expect(levels({ spo2Percent: '94' })).toEqual({})
    expect(levels({ spo2Percent: '93' })).toEqual({ oxygen: 'flag' })
    expect(levels({ spo2Percent: '92' })).toEqual({ oxygen: 'flag' })
    expect(levels({ spo2Percent: '91' })).toEqual({ oxygen: 'refer' })
  })

  it('judges anaemia by sex and age (WHO), refers a very low haemoglobin, and at age 0 refers severe anaemia and flags any other reading', () => {
    expect(levels({ haemoglobinGDl: '12.9' }, { ageYears: 30, sex: 'male' })).toEqual({ haemoglobin: 'flag' })
    expect(levels({ haemoglobinGDl: '13.0' }, { ageYears: 30, sex: 'male' })).toEqual({})
    expect(levels({ haemoglobinGDl: '12.9' }, { ageYears: 30, sex: 'female' })).toEqual({})
    expect(levels({ haemoglobinGDl: '11.9' }, { ageYears: 30, sex: 'female' })).toEqual({ haemoglobin: 'flag' })
    expect(levels({ haemoglobinGDl: '11.9' }, { ageYears: 13, sex: 'male' })).toEqual({ haemoglobin: 'flag' })
    expect(levels({ haemoglobinGDl: '11.4' }, { ageYears: 8 })).toEqual({ haemoglobin: 'flag' })
    expect(levels({ haemoglobinGDl: '11.5' }, { ageYears: 8 })).toEqual({})
    expect(levels({ haemoglobinGDl: '10.9' }, { ageYears: 2 })).toEqual({ haemoglobin: 'flag' })
    expect(levels({ haemoglobinGDl: '7.9' }, { ageYears: 30, sex: 'female' })).toEqual({ haemoglobin: 'refer' })
    expect(levels({ haemoglobinGDl: '7.5' }, { ageYears: 3 })).toEqual({ haemoglobin: 'flag' })
    expect(levels({ haemoglobinGDl: '6.9' }, { ageYears: 3 })).toEqual({ haemoglobin: 'refer' })
    expect(levels({ haemoglobinGDl: '18.6' }, { ageYears: 30 })).toEqual({ haemoglobin: 'flag' })
    expect(levels({ haemoglobinMeterLimit: 'below' }, { ageYears: 30 })).toEqual({ haemoglobin: 'refer' })
    // Age 0 (under 1 year; the clinical lead's final check of #399): the meter's LO, a haemoglobin under 7.0 or a PCV under
    // 24 is REFER TODAY; any other reading gets her flag, once.
    expect(levels({ haemoglobinGDl: '6.0', pcvPercent: '20' }, { ageYears: 0 })).toEqual({ haemoglobin: 'refer', pcv: 'refer' })
    expect(levels({ haemoglobinGDl: '3.0' }, { ageYears: 0 })).toEqual({ haemoglobin: 'refer' })
    expect(levels({ haemoglobinGDl: '6.9' }, { ageYears: 0 })).toEqual({ haemoglobin: 'refer' })
    expect(levels({ haemoglobinMeterLimit: 'below' }, { ageYears: 0 })).toEqual({ haemoglobin: 'refer' })
    expect(levels({ pcvPercent: '23' }, { ageYears: 0 })).toEqual({ pcv: 'refer' })
    const infant = (fields: Partial<ScreeningForm>) => screeningFindings(form(fields), { ageYears: 0 }).map(finding => [finding.check, finding.level, finding.text])
    expect(infant({ haemoglobinGDl: '7.0' })).toEqual([['haemoglobin', 'flag', FINDING_TEXT.infantBloodCount]])
    expect(infant({ haemoglobinGDl: '12.0' })).toEqual([['haemoglobin', 'flag', FINDING_TEXT.infantBloodCount]])
    expect(infant({ haemoglobinMeterLimit: 'above' })).toEqual([['haemoglobin', 'flag', FINDING_TEXT.infantBloodCount]])
    expect(infant({ pcvPercent: '24' })).toEqual([['pcv', 'flag', FINDING_TEXT.infantBloodCount]])
    expect(infant({ haemoglobinGDl: '10.0', pcvPercent: '30' })).toEqual([['haemoglobin', 'flag', FINDING_TEXT.infantBloodCount]])
    expect(infant({ haemoglobinGDl: '6.5', pcvPercent: '30' })).toEqual([['haemoglobin', 'refer', FINDING_TEXT.haemoglobinReferUnder5],
      ['pcv', 'flag', FINDING_TEXT.infantBloodCount]])
    expect(FINDING_TEXT.infantBloodCount).toBe('Under 1 year: haemoglobin and PCV aren\u2019t judged automatically. A clinician should look at this reading before they leave.')
    // PCV: men under 39, women under 36, refer under 24, high over 55; never worked out from haemoglobin.
    expect(levels({ pcvPercent: '38' }, { ageYears: 30, sex: 'male' })).toEqual({ pcv: 'flag' })
    expect(levels({ pcvPercent: '38' }, { ageYears: 30, sex: 'female' })).toEqual({})
    expect(levels({ pcvPercent: '23' }, { ageYears: 30, sex: 'female' })).toEqual({ pcv: 'refer' })
    expect(levels({ pcvPercent: '56' }, { ageYears: 30, sex: 'female' })).toEqual({ pcv: 'flag' })
  })

  it('flags a child’s low PCV by age (WHO; the clinical lead’s final check of #399)', () => {
    const pcv = (value: string, ageYears: number) => screeningFindings(form({ pcvPercent: value }), { ageYears }).map(finding => [finding.level, finding.text])
    for (const [age, line] of [[1, 33], [4, 33], [5, 34], [11, 34], [12, 36], [14, 36]] as const) {
      expect(pcv(String(line - 1), age)).toEqual([['flag', FINDING_TEXT.pcvLowChild]])
      expect(pcv(String(line), age)).toEqual([])
    }
    expect(levels({ pcvPercent: '38' }, { ageYears: 15, sex: 'female' })).toEqual({})
    expect(levels({ pcvPercent: '38' }, { ageYears: 15, sex: 'male' })).toEqual({ pcv: 'flag' })
    expect(pcv('23', 3)).toEqual([['refer', FINDING_TEXT.pcvRefer]])
  })

  it('flags urine protein at + or more, and urine glucose at trace or more (check their blood sugar)', () => {
    for (const reading of ['plus1', 'plus2', 'plus3', 'plus4'] as const) expect(levels({ urineProtein: reading })).toEqual({ urineProtein: 'flag' })
    for (const reading of ['negative', 'trace', 'not_done'] as const) expect(levels({ urineProtein: reading })).toEqual({})
    for (const reading of ['trace', 'plus1', 'plus4'] as const) expect(screeningFindings(form({ urineGlucose: reading })).map(f => f.text)).toEqual([FINDING_TEXT.urineGlucose])
    expect(levels({ urineGlucose: 'negative' })).toEqual({})
    expect(FINDING_TEXT.urineGlucose).toMatch(/check their blood sugar/)
  })

  it('refers protein with blood pressure 140/90 or more in a female aged 10 to 55 today (possible pre-eclampsia)', () => {
    const preEclampsia = { urineProtein: 'plus1', bpSystolic: '140', bpDiastolic: '85' } as const
    expect(levels(preEclampsia, { ageYears: 25, sex: 'female' })).toEqual({ urineProtein: 'refer' })
    expect(levels({ urineProtein: 'plus2', bpSystolic: '130', bpDiastolic: '90' }, { ageYears: 10, sex: 'female' })).toEqual({ urineProtein: 'refer' })
    expect(screeningFindings(form(preEclampsia), { ageYears: 55, sex: 'female' }).map(f => f.text)).toEqual([FINDING_TEXT.preEclampsia])
    expect(levels(preEclampsia, { ageYears: 56, sex: 'female' })).toEqual({ urineProtein: 'flag' })
    expect(levels(preEclampsia, { ageYears: 25, sex: 'male' })).toEqual({ urineProtein: 'flag' })
    // Sex not known: a flag only (a clinician sees them), never the pre-eclampsia referral (review nit).
    expect(levels(preEclampsia, { ageYears: 25 })).toEqual({ urineProtein: 'flag' })
    expect(levels(preEclampsia, { ageYears: 25, sex: 'unknown' })).toEqual({ urineProtein: 'flag' })
    expect(levels({ urineProtein: 'plus1', bpSystolic: '139', bpDiastolic: '89' }, { ageYears: 25, sex: 'female' })).toEqual({ urineProtein: 'flag' })
  })

  it('flags cholesterol of 6.2 mmol/L (240 mg/dL) or more, and the meter’s HI', () => {
    expect(levels({ cholesterolValue: '6.2', cholesterolUnit: 'mmol/L' })).toEqual({ cholesterol: 'flag' })
    expect(levels({ cholesterolValue: '6.1', cholesterolUnit: 'mmol/L' })).toEqual({})
    expect(levels({ cholesterolValue: '240', cholesterolUnit: 'mg/dL' })).toEqual({ cholesterol: 'flag' })
    expect(levels({ cholesterolValue: '239', cholesterolUnit: 'mg/dL' })).toEqual({})
    expect(levels({ cholesterolMeterLimit: 'above' })).toEqual({ cholesterol: 'flag' })
    // Part-typed or out of Outreach's range: no prompt.
    expect(prompts({ spo2Percent: '9' })).toBe(false)
    expect(prompts({ cholesterolValue: '6.2', cholesterolUnit: '' })).toBe(false)
    // In the unit chosen until another is (mmol/L): judged.
    expect(prompts({ cholesterolValue: '6.2' })).toBe(true)
  })

  it('keeps every line in one place (clinicalLines.ts)', () => {
    expect(CLINICAL_LINES.spo2Percent).toEqual({ flagBelow: 94, referAtOrBelow: 91 })
    expect(CLINICAL_LINES.cholesterol).toEqual({ 'mmol/L': { atOrAbove: 6.2 }, 'mg/dL': { atOrAbove: 240 } })
    expect(CLINICAL_LINES.respiratoryRate.map(band => band.fromAge)).toEqual([12, 6, 1, 0])
    expect(CLINICAL_LINES.respiratoryRate.find(band => band.fromAge === 6)).toEqual({ fromAge: 6, flagBelow: 15, flagAtOrAbove: 30, referAtOrBelow: 8 })
    expect(CLINICAL_LINES.glucoseRefer).toEqual({ 'mmol/L': { below: 3.0, atOrAbove: 20.0 }, 'mg/dL': { below: 54, atOrAbove: 360 } })
    expect(CLINICAL_LINES.pcvPercent.low.map(band => band.fromAge)).toEqual([15, 12, 5, 1])
  })
})

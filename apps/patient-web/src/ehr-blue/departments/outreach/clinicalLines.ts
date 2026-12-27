import type { OutreachCholesterolUnit, OutreachGlucoseUnit, OutreachMeterLimit, OutreachUrineDipstick } from '../../../staff/api'

/*
 * Where a health check reading prompts the team at an outreach event: every line in one place, so that a line the
 * clinical lead changes is changed here only.
 *
 * clinical lead review 17 Dec 2026 ("approve with changes"): two levels for each check. FLAG: a clinician should see
 * this person before they leave. REFER TODAY: a stronger, same-day referral. A prompt only: never saved, never a
 * diagnosis, never sent anywhere. The lines for blood pressure, pulse, temperature and blood sugar are the clinical
 * owner's of 13 Nov 2026 (a flag); the rest are the clinical lead's of 17 Dec 2026. The breathing rate line at 6 to 11
 * years (30 or more, or under 15) was confirmed in the clinical lead's sign-off of 17 Dec 2026.
 *
 * Meter LO and HI, confirmed by the clinical lead on 17 Dec 2026 (04:38 UTC): a haemoglobin meter's LO is a REFER TODAY
 * (below the refer line); its HI is a FLAG (usually a sampling or meter error: repeat it). A blood sugar meter's LO is a
 * REFER TODAY with emergency advice (severe hypoglycaemia: sugar by mouth now if awake and able to swallow, recheck in
 * 15 minutes, hospital now); its HI is a REFER TODAY (hospital today, sooner if vomiting, drowsy or breathing fast). A
 * cholesterol meter's HI is a FLAG (see a clinician); its LO is no prompt. A blood sugar value keeps the 13 Nov 2026
 * flag lines.
 *
 * The clinical lead's final check of health#399 (17 Dec 2026, 06:44 UTC, "release after these small website fixes"):
 * - A typed blood sugar under 3.0 mmol/L (54 mg/dL) gets the same REFER TODAY advice as the meter's LO, and 20.0 mmol/L
 *   (360 mg/dL) or more the meter's HI advice, in her words.
 * - At age 0 (under 1 year), the haemoglobin meter's LO, a haemoglobin under 7.0 g/dL or a PCV under 24 % is REFER TODAY
 *   (severe anaemia is severe at any infant age); any other haemoglobin or PCV reading gets her FLAG: "Under 1 year:
 *   haemoglobin and PCV aren't judged automatically. A clinician should look at this reading before they leave."
 * - Breathing (her "can follow"): 8 or under is REFER TODAY at any age; FLAG under 20 at 1 to 5 years and under 25
 *   under 1 year, beside the fast-breathing lines.
 * - PCV for children (her "can follow", WHO): 6 to 59 months under 33 %, 5 to 11 years under 34 %, 12 to 14 years
 *   under 36 %.
 * - The pregnancy test is offered at ages 10 to 55 (her "can follow"; SensitiveTests.tsx), unless registered as male.
 * - Her other fixes are not reading lines: the sensitive-test advice (syphilis reactive in pregnancy, HIV reactive under 2
 *   years) is in SensitiveTests.tsx, "More results waiting to send" beside a name in sensitiveQueue.ts, the notice's
 *   words in outreachTerms.ts, and the export's genotype in outreachExport.ts.
 *
 * A cholesterol reading is judged in the unit the form preselects (mmol/L) until another is chosen (owner, 17 Dec 2026:
 * nothing left empty stops a save, so a reading never lacks its unit). A blood sugar is judged only in the unit chosen for
 * it: none is preselected (the clinical lead, hid-system#258, 17 Dec 2026), so a reading typed without one gets no
 * advice. Both are judged without fasting or random.
 *
 * Age is the registration's, in whole years (0 is under 1 year: months are not known). An age not known is taken as an
 * adult's. Sex is the registration's: a line that differs by sex uses the man's (the higher) when sex is not known, so
 * the prompt errs towards a clinician seeing the person.
 */
/** A band of breathing rates for an age: flag and refer lines, each only where given. */
export interface BreathingBand {
  readonly fromAge: number
  readonly flagBelow?: number
  readonly flagAbove?: number
  readonly flagAtOrAbove?: number
  readonly referAtOrBelow?: number
  readonly referAtOrAbove?: number
}

export const CLINICAL_LINES = {
  /** 13 Nov 2026 (flag). */
  bpSystolic: { atOrAbove: 180, below: 90 },
  bpDiastolic: { atOrAbove: 110 },
  pulseBpm: { above: 120, below: 50 },
  temperatureC: { atOrAbove: 38, below: 35.5 },
  glucose: { 'mmol/L': { below: 3.9, atOrAbove: 11.1 }, 'mg/dL': { below: 70, atOrAbove: 200 } },
  /** A typed blood sugar that gets the meter's LO or HI advice (REFER TODAY; the clinical lead's final check of #399). */
  glucoseRefer: { 'mmol/L': { below: 3.0, atOrAbove: 20.0 }, 'mg/dL': { below: 54, atOrAbove: 360 } },
  /**
   * Breaths a minute, by age: the first band whose `fromAge` the person's age reaches. Children (WHO fast breathing):
   * 2 to 11 months 50 or more (age 0 is under 1 year, so under 2 months' 60 can't be told apart: 50 is used), or under 25;
   * 1 to 5 years 40 or more, or under 20. 6 to 11 years: 30 or more, or under 15 (confirmed in the sign-off). 12 and
   * over: flag under 12 or over 20, refer 25 or more. 8 or under is REFER TODAY at any age (the clinical lead's final
   * check of #399).
   */
  respiratoryRate: [
    { fromAge: 12, flagBelow: 12, flagAbove: 20, referAtOrBelow: 8, referAtOrAbove: 25 },
    { fromAge: 6, flagBelow: 15, flagAtOrAbove: 30, referAtOrBelow: 8 },
    { fromAge: 1, flagBelow: 20, flagAtOrAbove: 40, referAtOrBelow: 8 },
    { fromAge: 0, flagBelow: 25, flagAtOrAbove: 50, referAtOrBelow: 8 },
  ] as readonly BreathingBand[],
  /** SpO2 at rest on room air: flag under 94 %, refer 91 % or under. */
  spo2Percent: { flagBelow: 94, referAtOrBelow: 91 },
  /**
   * Haemoglobin, g/dL (WHO anaemia): 6 to 59 months under 11.0, 5 to 11 years under 11.5, 12 to 14 years under 12.0,
   * then men under 13.0 and women under 12.0. High over 18.5. Refer under 8.0 (7.0 for children under 5). At age 0 (whole
   * years can't tell 6 to 11 months from under 6 months): the meter's LO or under 7.0 is REFER TODAY, and any other
   * reading gets the infant FLAG (the clinical lead's final check of #399).
   */
  haemoglobinGDl: {
    low: [
      { fromAge: 15, male: 13.0, female: 12.0 },
      { fromAge: 12, male: 12.0, female: 12.0 },
      { fromAge: 5, male: 11.5, female: 11.5 },
      { fromAge: 1, male: 11.0, female: 11.0 },
    ],
    flagAbove: 18.5,
    referBelow: 8.0,
    referBelowUnder5: 7.0,
  },
  /**
   * PCV, %: men under 39, women under 36 from 15 years; children (WHO, the clinical lead's final check of #399): 6 to 59
   * months (ages 1 to 4) under 33, 5 to 11 years under 34, 12 to 14 years under 36. High over 55. Refer under 24, at
   * age 0 too; any other reading at age 0 gets the infant FLAG. Never converted from or to haemoglobin.
   */
  pcvPercent: {
    low: [
      { fromAge: 15, male: 39, female: 36 },
      { fromAge: 12, male: 36, female: 36 },
      { fromAge: 5, male: 34, female: 34 },
      { fromAge: 1, male: 33, female: 33 },
    ],
    flagAbove: 55,
    referBelow: 24,
  },
  /** A urine dipstick: protein + or more flags; glucose trace or more flags (check blood sugar: it doesn't diagnose diabetes). */
  urineProteinFlag: ['plus1', 'plus2', 'plus3', 'plus4'] as readonly OutreachUrineDipstick[],
  urineGlucoseFlag: ['trace', 'plus1', 'plus2', 'plus3', 'plus4'] as readonly OutreachUrineDipstick[],
  /** Protein + or more with blood pressure 140/90 or more in a woman who could be pregnant (10 to 55): refer (pre-eclampsia). */
  preEclampsia: { systolicAtOrAbove: 140, diastolicAtOrAbove: 90, fromAge: 10, toAge: 55 },
  /** Total cholesterol (no fasting needed): flag 6.2 mmol/L (240 mg/dL) or more. */
  cholesterol: { 'mmol/L': { atOrAbove: 6.2 }, 'mg/dL': { atOrAbove: 240 } },
} as const

export type CheckLevel = 'flag' | 'refer'

/** One check's prompt: its level and what the page says (fixed words, never a value). */
export interface CheckFinding {
  readonly check: string
  readonly level: CheckLevel
  readonly text: string
}

/** The readings the lines judge: each only when it is a reading Outreach takes. */
export interface CheckReadings {
  readonly bpSystolic?: number
  readonly bpDiastolic?: number
  readonly pulseBpm?: number
  readonly temperatureC?: number
  readonly glucose?: { readonly value?: number; readonly unit?: OutreachGlucoseUnit; readonly limit?: OutreachMeterLimit }
  readonly respiratoryRate?: number
  readonly spo2Percent?: number
  readonly haemoglobin?: { readonly value?: number; readonly limit?: OutreachMeterLimit }
  readonly pcvPercent?: number
  readonly urineProtein?: OutreachUrineDipstick
  readonly urineGlucose?: OutreachUrineDipstick
  readonly cholesterol?: { readonly value?: number; readonly unit?: OutreachCholesterolUnit; readonly limit?: OutreachMeterLimit }
}

/** The person as registered: age in whole years, and sex. */
export interface CheckPerson {
  readonly ageYears?: number
  readonly sex?: string
}

/**
 * The clinical lead's advice for severe low and very high blood sugar (her words, 17 Dec 2026: the meter's LO and HI,
 * and since her final check of #399 a typed reading under 3.0 mmol/L or 20.0 mmol/L or more too).
 */
export const GLUCOSE_LOW_ADVICE = 'If they\u2019re awake and can swallow, give sugar by mouth now (a sugary drink or glucose), check again in 15 minutes, and send them to hospital now. If they\u2019re drowsy or can\u2019t swallow, it\u2019s an emergency.'
export const GLUCOSE_HIGH_ADVICE = 'To hospital today, sooner if vomiting, drowsy or breathing fast.'

export const FINDING_TEXT = {
  bloodPressure: 'Blood pressure is outside the usual range.',
  pulse: 'Pulse is outside the usual range.',
  temperature: 'Temperature is outside the usual range.',
  glucose: 'Blood sugar is outside the usual range.',
  glucoseMeterLow: `The blood sugar meter showed LO: possible severe low blood sugar. ${GLUCOSE_LOW_ADVICE}`,
  glucoseMeterHigh: `The blood sugar meter showed HI: possible very high blood sugar. ${GLUCOSE_HIGH_ADVICE}`,
  glucoseLow: `Blood sugar is under 3.0 mmol/L (54 mg/dL): possible severe low blood sugar. ${GLUCOSE_LOW_ADVICE}`,
  glucoseHigh: `Blood sugar is 20.0 mmol/L (360 mg/dL) or more: possible very high blood sugar. ${GLUCOSE_HIGH_ADVICE}`,
  breathing: 'Breathing rate is outside the usual range for their age.',
  breathingRefer: 'Breathing rate is 8 or under, or 25 or more.',
  breathingReferLow: 'Breathing rate is 8 or under.',
  oxygen: 'Oxygen level is under 94 %.',
  oxygenRefer: 'Oxygen level is 91 % or under.',
  haemoglobinLow: 'Haemoglobin is low for their age and sex (anaemia).',
  haemoglobinHigh: 'Haemoglobin is over 18.5 g/dL.',
  haemoglobinRefer: 'Haemoglobin is under 8.0 g/dL.',
  haemoglobinReferUnder5: 'Haemoglobin is under 7.0 g/dL in a child under 5.',
  haemoglobinMeterLow: 'The haemoglobin meter showed LO (below its range).',
  haemoglobinMeterHigh: 'The haemoglobin meter showed HI: usually a sampling or meter error. Repeat it; if it still shows HI, a clinician should see them.',
  pcvLow: 'PCV is low for their sex (anaemia).',
  pcvLowChild: 'PCV is low for their age (anaemia).',
  /** Any haemoglobin or PCV reading at age 0 that isn't REFER TODAY (the clinical lead's own words). */
  infantBloodCount: 'Under 1 year: haemoglobin and PCV aren\u2019t judged automatically. A clinician should look at this reading before they leave.',
  pcvHigh: 'PCV is over 55 %.',
  pcvRefer: 'PCV is under 24 %.',
  urineProtein: 'Protein in the urine (+ or more).',
  urineGlucose: 'Glucose in the urine: check their blood sugar.',
  preEclampsia: 'Protein in the urine and blood pressure 140/90 or more in a woman who could be pregnant: possible pre-eclampsia.',
  cholesterol: 'Cholesterol is 6.2 mmol/L (240 mg/dL) or more.',
  cholesterolMeter: 'The cholesterol meter showed HI: a clinician should see them.',
} as const

type Sex = 'male' | 'female' | 'unknown'
function sexOf(sex: string | undefined): Sex {
  const value = String(sex ?? '').trim().toLowerCase()
  return value === 'male' || value === 'female' ? value : 'unknown'
}
/** Whole years, or undefined when not known. */
function ageOf(ageYears: number | undefined): number | undefined {
  return ageYears !== undefined && Number.isFinite(ageYears) && ageYears >= 0 ? Math.floor(ageYears) : undefined
}

/**
 * Each check's prompt, at most one a check (REFER TODAY over FLAG), in the form's order. Nothing for a check not read,
 * or with no line for this person's age.
 */
export function checkFindings(readings: CheckReadings, person: CheckPerson = {}): CheckFinding[] {
  const lines = CLINICAL_LINES
  const age = ageOf(person.ageYears)
  const sex = sexOf(person.sex)
  const findings: CheckFinding[] = []
  const add = (check: string, level: CheckLevel, text: string) => findings.push({ check, level, text })

  const { bpSystolic: top, bpDiastolic: bottom } = readings
  const preEclampsia = sex === 'female' && (age === undefined || (age >= lines.preEclampsia.fromAge && age <= lines.preEclampsia.toAge))
    && readings.urineProtein !== undefined && lines.urineProteinFlag.includes(readings.urineProtein)
    && ((top !== undefined && top >= lines.preEclampsia.systolicAtOrAbove) || (bottom !== undefined && bottom >= lines.preEclampsia.diastolicAtOrAbove))
  if ((top !== undefined && (top >= lines.bpSystolic.atOrAbove || top < lines.bpSystolic.below))
    || (bottom !== undefined && bottom >= lines.bpDiastolic.atOrAbove)) add('bloodPressure', 'flag', FINDING_TEXT.bloodPressure)
  const pulse = readings.pulseBpm
  if (pulse !== undefined && (pulse > lines.pulseBpm.above || pulse < lines.pulseBpm.below)) add('pulse', 'flag', FINDING_TEXT.pulse)

  const breathing = readings.respiratoryRate
  if (breathing !== undefined) {
    const band = lines.respiratoryRate.find(row => age === undefined || age >= row.fromAge) ?? lines.respiratoryRate[lines.respiratoryRate.length - 1]!
    const { referAtOrBelow, referAtOrAbove, flagBelow, flagAbove, flagAtOrAbove } = band
    if ((referAtOrBelow !== undefined && breathing <= referAtOrBelow) || (referAtOrAbove !== undefined && breathing >= referAtOrAbove)) {
      add('breathing', 'refer', referAtOrAbove !== undefined ? FINDING_TEXT.breathingRefer : FINDING_TEXT.breathingReferLow)
    } else if ((flagBelow !== undefined && breathing < flagBelow) || (flagAbove !== undefined && breathing > flagAbove)
      || (flagAtOrAbove !== undefined && breathing >= flagAtOrAbove)) {
      add('breathing', 'flag', FINDING_TEXT.breathing)
    }
  }

  const oxygen = readings.spo2Percent
  if (oxygen !== undefined) {
    if (oxygen <= lines.spo2Percent.referAtOrBelow) add('oxygen', 'refer', FINDING_TEXT.oxygenRefer)
    else if (oxygen < lines.spo2Percent.flagBelow) add('oxygen', 'flag', FINDING_TEXT.oxygen)
  }

  const temperature = readings.temperatureC
  if (temperature !== undefined && (temperature >= lines.temperatureC.atOrAbove || temperature < lines.temperatureC.below)) {
    add('temperature', 'flag', FINDING_TEXT.temperature)
  }

  const glucose = readings.glucose
  // A meter's LO or HI: REFER TODAY (the clinical lead, 17 Dec 2026 04:38 UTC): LO is severe hypoglycaemia (sugar by mouth
  // now and hospital now), HI a possible DKA or HHS (hospital today).
  if (glucose?.limit === 'below') add('glucose', 'refer', FINDING_TEXT.glucoseMeterLow)
  else if (glucose?.limit === 'above') add('glucose', 'refer', FINDING_TEXT.glucoseMeterHigh)
  else if (glucose?.value !== undefined && glucose.unit) {
    const line = lines.glucose[glucose.unit]
    const refer = lines.glucoseRefer[glucose.unit]
    // Typed as low or as high as the meter's LO or HI: the same advice (the clinical lead's final check of #399).
    if (glucose.value < refer.below) add('glucose', 'refer', FINDING_TEXT.glucoseLow)
    else if (glucose.value >= refer.atOrAbove) add('glucose', 'refer', FINDING_TEXT.glucoseHigh)
    else if (glucose.value < line.below || glucose.value >= line.atOrAbove) add('glucose', 'flag', FINDING_TEXT.glucose)
  }

  const cholesterol = readings.cholesterol
  if (cholesterol?.limit === 'above') add('cholesterol', 'flag', FINDING_TEXT.cholesterolMeter)
  else if (cholesterol?.value !== undefined && cholesterol.unit && cholesterol.value >= lines.cholesterol[cholesterol.unit].atOrAbove) {
    add('cholesterol', 'flag', FINDING_TEXT.cholesterol)
  }

  // Haemoglobin and PCV. At age 0 only the refer lines are judged; any other reading gets the infant flag, once.
  const infant = age === 0
  const infantFlag = (check: string) => {
    if (!findings.some(finding => finding.text === FINDING_TEXT.infantBloodCount)) add(check, 'flag', FINDING_TEXT.infantBloodCount)
  }
  const haemoglobin = readings.haemoglobin
  if (haemoglobin && (haemoglobin.limit !== undefined || haemoglobin.value !== undefined)) {
    const hb = lines.haemoglobinGDl
    const under5 = age !== undefined && age < 5
    const referLine = under5 ? hb.referBelowUnder5 : hb.referBelow
    const band = hb.low.find(row => age === undefined || age >= row.fromAge)
    const lowLine = band ? (sex === 'female' ? band.female : band.male) : undefined
    // A meter's LO: REFER TODAY (below the refer line); HI: usually an error, repeat it (FLAG). Confirmed by the clinical
    // lead, 17 Dec 2026 04:38 UTC.
    if (haemoglobin.limit === 'below') add('haemoglobin', 'refer', FINDING_TEXT.haemoglobinMeterLow)
    else if (haemoglobin.value !== undefined && haemoglobin.value < referLine) {
      add('haemoglobin', 'refer', under5 ? FINDING_TEXT.haemoglobinReferUnder5 : FINDING_TEXT.haemoglobinRefer)
    } else if (infant) infantFlag('haemoglobin')
    else if (haemoglobin.limit === 'above') add('haemoglobin', 'flag', FINDING_TEXT.haemoglobinMeterHigh)
    else if (haemoglobin.value !== undefined) {
      if (lowLine !== undefined && haemoglobin.value < lowLine) add('haemoglobin', 'flag', FINDING_TEXT.haemoglobinLow)
      else if (haemoglobin.value > hb.flagAbove) add('haemoglobin', 'flag', FINDING_TEXT.haemoglobinHigh)
    }
  }
  const pcv = readings.pcvPercent
  if (pcv !== undefined) {
    const line = lines.pcvPercent
    const band = line.low.find(row => age === undefined || age >= row.fromAge)
    const lowLine = band ? (sex === 'female' ? band.female : band.male) : undefined
    const child = age !== undefined && age < 15
    if (pcv < line.referBelow) add('pcv', 'refer', FINDING_TEXT.pcvRefer)
    else if (infant) infantFlag('pcv')
    else if (lowLine !== undefined && pcv < lowLine) add('pcv', 'flag', child ? FINDING_TEXT.pcvLowChild : FINDING_TEXT.pcvLow)
    else if (pcv > line.flagAbove) add('pcv', 'flag', FINDING_TEXT.pcvHigh)
  }

  if (preEclampsia) add('urineProtein', 'refer', FINDING_TEXT.preEclampsia)
  else if (readings.urineProtein !== undefined && lines.urineProteinFlag.includes(readings.urineProtein)) add('urineProtein', 'flag', FINDING_TEXT.urineProtein)
  if (readings.urineGlucose !== undefined && lines.urineGlucoseFlag.includes(readings.urineGlucose)) add('urineGlucose', 'flag', FINDING_TEXT.urineGlucose)

  return findings
}

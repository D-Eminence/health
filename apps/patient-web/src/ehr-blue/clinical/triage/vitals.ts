import { createElement, useEffect, useState } from 'react'
import { Value, type FlagLevel } from '../../../kasuwa/parts'
import { staffApi, type ClinicalRecord, type VitalCorrection, type VitalMeasurement, type VitalMeasurements } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import type { Chart } from '../parts/chart'
import { decimalText, formatWhen } from '../parts/format'
import type { KeyValue } from '../parts/KeyValueList'
import { vitalFlag, vitalsAge, worstFlag, type VitalsAge } from './ranges'

/** The sidebar label, the list's heading; the create page's heading ("New " + the label, lower case). */
export const TITLE = 'Triage & Vitals'

/** A vitals entry named by when it was taken ("Vitals · 2 Nov 2026, 09:14"), never by its id. */
export function vitalName(record: Pick<ClinicalRecord, 'createdAt'>): string {
  const when = formatWhen(record.createdAt)
  return when ? `Vitals · ${when}` : 'Vitals'
}
export const NEW_TITLE = 'New triage & vitals'
/** Today's correction button, open and closed, and its form's submit (staff/routes/Clinical.tsx:792, :748). */
export const CORRECT_LABEL = 'Correct these vitals'
export const CLOSE_CORRECTION = 'Close correction'
export const SAVE_CORRECTION = 'Save correction'

/**
 * Today's vital measurements, each as EHR's VitalMeasurementsDto accepts it (hid-system ehr/shared/clinical.dto.ts;
 * staff/routes/Clinical.tsx:35-48, classic's VITAL_FIELDS): a plain label, its unit, the input step (whole numbers or a
 * number of decimal places) and the range. The form refuses anything else before it is sent, and nothing EHR accepts
 * is refused: temperature to one decimal place, SpO₂ to two, weight to three (a newborn's 3.255 kg) and height to two,
 * so a reading classic saved can be corrected as it stands.
 */
export interface VitalField {
  readonly name: VitalMeasurement
  readonly label: string
  /** Today's form label, where it is not the label with its unit (Clinical.tsx:44). */
  readonly formLabel?: string
  readonly unit: string
  readonly step: string
  readonly min: string
  readonly max: string
}

export const VITAL_FIELDS: readonly VitalField[] = [
  { name: 'systolicMmhg', label: 'Systolic BP', unit: 'mmHg', step: '1', min: '30', max: '350' },
  { name: 'diastolicMmhg', label: 'Diastolic BP', unit: 'mmHg', step: '1', min: '10', max: '250' },
  { name: 'pulseBpm', label: 'Pulse', unit: 'bpm', step: '1', min: '10', max: '350' },
  { name: 'temperatureC', label: 'Temperature', unit: '°C', step: '0.1', min: '20', max: '50' },
  { name: 'respiratoryRate', label: 'Respiratory rate', formLabel: 'Respirations / min', unit: 'breaths/min', step: '1', min: '1', max: '100' },
  { name: 'oxygenSaturationPercent', label: 'SpO₂', unit: '%', step: '0.01', min: '0', max: '100' },
  { name: 'weightKg', label: 'Weight', unit: 'kg', step: '0.001', min: '0.2', max: '700' },
  { name: 'heightCm', label: 'Height', unit: 'cm', step: '0.01', min: '20', max: '300' },
]

/** "Pulse (bpm)": a field's label with its unit, as today's form names it (Clinical.tsx:40-47). */
export function fieldLabel(field: VitalField): string {
  return field.formLabel ?? `${field.label} (${field.unit})`
}

/** The order today's create sends the measurements in. */
export const BODY_ORDER: readonly VitalMeasurement[] = [
  'heightCm', 'weightKg', 'temperatureC', 'pulseBpm', 'respiratoryRate', 'systolicMmhg', 'diastolicMmhg', 'oxygenSaturationPercent',
]

/** Today's vitals wording, word for word. */
export const ENTER_ONE = 'Enter at least one vital measurement.'
export const BOTH_BP = 'Enter both systolic and diastolic blood pressure, or leave both blank.'
export const CHANGE_ONE = 'Change at least one value before saving a correction.'
export const CORRECTION_HINT = 'The values below become the current vitals; what was recorded is kept. A measurement left blank is not part of the corrected vitals.'
export const RETRACTED_TEXT = 'Recorded in error: do not use these values. They can no longer be corrected.'
export const CORRECTION_MISSING = 'The current correction was not returned.'
export const CORRECTIONS_FAILED = 'Corrections could not be loaded.'
export const CORRECTION_UNREAD = 'These vitals were corrected, but the correction could not be loaded, so the values below are as first recorded and may not be current.'
export const LOADING_CORRECTION = 'Loading the correction…'
export const CORRECTION_SAVED = 'Vital correction saved.'
export const CORRECTION_FAILED = 'The correction could not be saved.'
export const RELOAD_FIRST = 'Reload the vitals before correcting them.'
export const RETRACTED_SINCE = 'These vitals were marked entered in error since they were loaded, so the correction was not saved.'
export const CHANGED_SINCE = 'These vitals changed since they were loaded, so the correction was not saved: check them, and correct them again if it is still needed.'

/**
 * EHR-C8b, marking one whole reading entered in error (Novu, hid-system 0142): the action and the button that closes
 * its form, what it does (said beside the button that sends it in one press), and each outcome in plain words. The
 * refusals with their own reason (not found, unavailable, no role, consent, purpose) open "Nothing was changed.", the
 * route's own sentence following where it is plain (VITALS_STATUS_UNAVAILABLE's); a changed row, a reload and any other
 * refusal say so in their own words (EIE_CHANGED, EIE_RELOAD_FIRST, EIE_FAILED). No code is ever shown.
 */
export const EIE_LABEL = 'Mark as entered in error'
export const EIE_CLOSE = 'Close entered in error'
export const EIE_WARNING = 'Use this only for a reading recorded by mistake, for example on the wrong patient. These readings will be withdrawn for good and left out of Latest vitals, and this can’t be undone. To fix a wrong value, use Correct these vitals instead.'
export const EIE_DONE = 'Vitals marked as entered in error.'
export const EIE_ALREADY = 'These vitals were already marked as entered in error.'
export const EIE_CHANGED = 'These vitals changed since they were loaded, so they were not marked as entered in error: check them, and try again if it is still needed.'
export const EIE_RELOAD_FIRST = 'Reload the vitals before marking them as entered in error.'
export const EIE_FAILED = 'The vitals could not be marked as entered in error.'
export const EIE_NOT_FOUND = 'Nothing was changed. These vitals were not found. Go back to the list and open them again.'
export const EIE_UNAVAILABLE = 'Nothing was changed. This cannot be done right now. Please try again.'
export const EIE_NO_ROLE = 'Nothing was changed. Your role at this facility can’t change vitals. Ask your facility administrator.'
/** Said after a correction refused because the reading was withdrawn (409 VITAL_ENTERED_IN_ERROR, or main's VITAL_NOT_AMENDABLE). */
export const WITHDRAWN_CODES: ReadonlySet<string> = new Set(['VITAL_NOT_AMENDABLE', 'VITAL_ENTERED_IN_ERROR'])

/** Today's sentence after a change, on the list read again: it could not be read, or (the record changed) it was. */
export function reloadSentence(reload: { readonly failed: string } | { readonly items: readonly unknown[] }, what: string, listChanged: boolean) {
  if ('failed' in reload) return ` The list could not be reloaded; refresh it to see the ${what}.`
  return listChanged ? ' The list was reloaded.' : ''
}

export type VitalValues = Readonly<Record<string, unknown>>

/**
 * A vital's value as every vitals screen shows it (QA, 1 Dec 2026): the EHR answers its decimals padded ("94.00",
 * "70.000", "165.00"), and the padding goes ("94", "70", "165") while a real decimal stays ("37.5", "70.5"). Worked on
 * the text, never through a float (decimalText), so a value is never rounded. Display only; '' when not recorded.
 */
export function vitalNumber(value: unknown): string {
  return decimalText(value)
}

/**
 * The age a saved reading goes by (vitalsAge): the patient's when it was taken, as its form said (`recordedAt`), or,
 * without that, when the EHR saved it. A corrected reading keeps the time it was taken, whenever it was corrected.
 */
export function readingAge(facts: Chart['facts'], vital: ClinicalRecord): VitalsAge {
  const { recordedAt } = vital
  return vitalsAge(facts, typeof recordedAt === 'string' && Number.isFinite(Date.parse(recordedAt)) ? recordedAt : vital.createdAt)
}

/**
 * Body mass index to one decimal place, from kilograms and centimetres within the vitals form's own limits; null
 * otherwise, and for a child, whose BMI is read against charts by age and sex. Worked out for display only, never sent
 * (QA P1-11).
 */
export function bodyMassIndex(weightKg: unknown, heightCm: unknown, age: VitalsAge): string | null {
  if (age.group === 'child') return null
  const number = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN
  const weight = number(weightKg)
  const height = number(heightCm) / 100
  if (!Number.isFinite(weight) || !Number.isFinite(height) || weight < 0.2 || weight > 700 || height < 0.2 || height > 3) return null
  return (weight / (height * height)).toFixed(1)
}

/** One part of a reading's one-line summary ("SpO₂ 92%"), with its flag outside the range for its age (ranges.ts). */
export interface VitalPart {
  readonly key: string
  readonly text: string
  readonly flag: FlagLevel | null
}

/**
 * A reading's parts, in today's order ("BP 120/80 mmHg", "36.6 °C", "72 bpm", …), each value through vitalNumber and
 * flagged as the vitals entry flags it (measurementItems); then the BMI from its weight and height, as the form works it
 * out. Only what was recorded, and flags and the BMI only for `age`, the patient's when it was taken (readingAge).
 */
export function vitalParts(values: VitalValues, age: VitalsAge): VitalPart[] {
  const parts: VitalPart[] = []
  const add = (key: string, value: string, text: string, flag: FlagLevel | null = null) => {
    if (value) parts.push({ key, text, flag })
  }
  const systolic = vitalNumber(values.systolicMmhg)
  const diastolic = vitalNumber(values.diastolicMmhg)
  add('bp', systolic && diastolic, `BP ${systolic}/${diastolic} mmHg`,
    worstFlag(vitalFlag('systolicMmhg', values.systolicMmhg, age), vitalFlag('diastolicMmhg', values.diastolicMmhg, age)))
  const temperature = vitalNumber(values.temperatureC)
  add('temperatureC', temperature, `${temperature} °C`, vitalFlag('temperatureC', values.temperatureC, age))
  const pulse = vitalNumber(values.pulseBpm)
  add('pulseBpm', pulse, `${pulse} bpm`, vitalFlag('pulseBpm', values.pulseBpm, age))
  const respirations = vitalNumber(values.respiratoryRate)
  add('respiratoryRate', respirations, `${respirations} breaths/min`, vitalFlag('respiratoryRate', values.respiratoryRate, age))
  const saturation = vitalNumber(values.oxygenSaturationPercent)
  add('oxygenSaturationPercent', saturation, `SpO₂ ${saturation}%`, vitalFlag('oxygenSaturationPercent', values.oxygenSaturationPercent, age))
  const weight = vitalNumber(values.weightKg)
  add('weightKg', weight, `${weight} kg`)
  const height = vitalNumber(values.heightCm)
  add('heightCm', height, `${height} cm`)
  const bmi = bodyMassIndex(values.weightKg, values.heightCm, age)
  add('bmi', bmi ?? '', `BMI ${bmi} kg/m²`)
  return parts
}

/** Today's one-line summary ("BP 120/80 mmHg · 36.6 °C · 72 bpm"), as plain text: the parts of vitalParts. */
export function vitalSummary(values: VitalValues, age: VitalsAge) {
  return vitalParts(values, age).map(part => part.text).join(' · ')
}

/**
 * The measurements as a saved record lists them: "BP 120/80 mmHg", "Pulse 80 bpm", "Temperature 37.2 °C", each with
 * its unit and, outside the range for its age (ranges.ts), its flag; only those recorded. Then the BMI, when the weight and
 * height give one (bodyMassIndex), as the reading's one-line summary has it. Both go by `age`, the patient's when the
 * reading was taken (readingAge).
 */
export function measurementItems(values: VitalValues, age: VitalsAge): KeyValue[] {
  const items: KeyValue[] = []
  const add = (label: string, value: string, unit: string, flag: ReturnType<typeof vitalFlag>) => {
    if (value) items.push({ label, value: createElement(Value, { value, unit, flag }) })
  }
  const systolic = vitalNumber(values.systolicMmhg)
  const diastolic = vitalNumber(values.diastolicMmhg)
  add('BP', systolic && diastolic ? `${systolic}/${diastolic}` : '', 'mmHg',
    worstFlag(vitalFlag('systolicMmhg', values.systolicMmhg, age), vitalFlag('diastolicMmhg', values.diastolicMmhg, age)))
  for (const name of ['pulseBpm', 'temperatureC', 'oxygenSaturationPercent', 'respiratoryRate', 'weightKg', 'heightCm'] as const) {
    const field = VITAL_FIELDS.find(item => item.name === name)!
    add(field.label, vitalNumber(values[name]), field.unit, vitalFlag(name, values[name], age))
  }
  // The BMI from this reading's weight and height, as vitalParts (the row's search text) and the form work it out.
  add('BMI', bodyMassIndex(values.weightKg, values.heightCm, age) ?? '', 'kg/m²', null)
  return items
}

/** A measurement as a number, or undefined when it was not recorded. */
export function measured(values: VitalValues, name: VitalMeasurement): number | undefined {
  const value = values[name]
  return value == null || value === '' ? undefined : Number(value)
}

/** A vital's status: EHR before hid-system #74 sends none, and then every vital is final. */
export function vitalStatus(vital: ClinicalRecord): string {
  return typeof vital.status === 'string' && vital.status ? vital.status : 'final'
}

export function correctionNumber(vital: ClinicalRecord): number {
  const value = Number(vital.currentCorrectionNo ?? 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

export function isRetracted(vital: ClinicalRecord) {
  return vital.status === 'entered_in_error'
}

/** The measurements in today's body order, numbers only. */
export function orderedMeasurements(values: VitalMeasurements): VitalMeasurements {
  const body: VitalMeasurements = {}
  for (const name of BODY_ORDER) if (values[name] !== undefined) body[name] = values[name]
  return body
}

export type Corrections =
  | { readonly state: 'none' }
  | { readonly state: 'loading' }
  | { readonly state: 'failed'; readonly message: string }
  | { readonly state: 'shown'; readonly latest: VitalCorrection; readonly items: readonly VitalCorrection[] }

/** A vital's corrections, today's read (no re-check), and the one EHR names current. */
export async function readCorrections(chart: Pick<Chart, 'facilityId' | 'patientId'>, encounterId: string, vitalId: string, number: number): Promise<Corrections> {
  if (number === 0) return { state: 'none' }
  try {
    const items = await staffApi.vitalCorrections(chart.facilityId, chart.patientId, encounterId, vitalId)
    const latest = items.find(item => item.correctionNo === number)
    if (!latest) return { state: 'failed', message: CORRECTION_MISSING }
    const kept = items.filter(item => item.correctionNo <= number).sort((a, b) => a.correctionNo - b.correctionNo)
    return { state: 'shown', latest, items: kept }
  } catch (caught) {
    return { state: 'failed', message: refusalText(caught, CORRECTIONS_FAILED) }
  }
}

/** The corrections of the given vitals, read for each corrected one (as each of today's rows does). */
export function useCorrections(chart: Chart, vitals: readonly { readonly encounterId: string; readonly vital: ClinicalRecord }[] | null) {
  const { facilityId, patientId } = chart
  const [read, setRead] = useState<ReadonlyMap<string, Corrections>>(new Map())
  const wanted = (vitals ?? []).filter(item => correctionNumber(item.vital) > 0)
  const signature = JSON.stringify(wanted.map(item => [item.encounterId, item.vital.id, correctionNumber(item.vital), String(item.vital.rowVersion)]))

  useEffect(() => {
    let current = true
    const list = JSON.parse(signature) as [string, string, number, string][]
    for (const [encounterId, id, number] of list) {
      const key = `${id}-${number}`
      void readCorrections({ facilityId, patientId }, encounterId, id, number).then(result => {
        if (current) setRead(map => new Map(map).set(key, result))
      })
    }
    return () => { current = false }
  }, [facilityId, patientId, signature])

  return (vital: ClinicalRecord): Corrections => {
    const number = correctionNumber(vital)
    if (number === 0) return { state: 'none' }
    return read.get(`${vital.id}-${number}`) ?? { state: 'loading' }
  }
}

/** The values a vital holds now: the current correction's, the recorded ones, or null while that is not known. */
export function currentValues(vital: ClinicalRecord, corrections: Corrections): VitalValues | null {
  if (corrections.state === 'none') return vital
  return corrections.state === 'shown' ? corrections.latest.replacementValues : null
}

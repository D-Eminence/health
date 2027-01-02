import type {
  OutreachCholesterolUnit, OutreachGlucoseTiming, OutreachGlucoseUnit, OutreachHearing, OutreachMalariaRdt, OutreachMedicineGiven, OutreachMeterLimit,
  OutreachScreening, OutreachScreeningInput, OutreachScreeningNewField, OutreachUrineDipstick,
} from '../../../staff/api'
import { checkFindings, type CheckFinding } from './clinicalLines'

/*
 * Health checks at an outreach event (outreach-api 0118): the form's words and checks, apart from the page so they can be
 * tested alone. The form checks every range Outreach checks, so a volunteer hears what to fix before anything is sent.
 */

/** The most medicines one screening lists. */
export const MEDICINES_LIMIT = 10

type YesNo = '' | 'yes' | 'no'

export interface MedicineRow {
  /** A key for the row while it is on the page, never sent. */
  readonly key: string
  readonly name: string
  readonly dose: string
}

/** The form as typed: text for numbers, '' for a choice not made. */
export interface ScreeningForm {
  readonly bpSystolic: string
  readonly bpDiastolic: string
  readonly pulseBpm: string
  /** Breaths a minute (0170; on the page only where Outreach offers it, as each field added since 0118). */
  readonly respiratoryRate: string
  readonly spo2Percent: string
  readonly temperatureC: string
  readonly weightKg: string
  readonly heightCm: string
  readonly glucoseValue: string
  readonly glucoseUnit: '' | OutreachGlucoseUnit
  readonly glucoseTiming: '' | OutreachGlucoseTiming
  /** The meter showed LO or HI instead of a reading (0170): '' when it showed a number. */
  readonly glucoseMeterLimit: '' | OutreachMeterLimit
  readonly cholesterolValue: string
  readonly cholesterolUnit: '' | OutreachCholesterolUnit
  readonly cholesterolMeterLimit: '' | OutreachMeterLimit
  readonly haemoglobinGDl: string
  readonly haemoglobinMeterLimit: '' | OutreachMeterLimit
  readonly pcvPercent: string
  readonly urineProtein: '' | OutreachUrineDipstick
  readonly urineGlucose: '' | OutreachUrineDipstick
  readonly malariaRdt: '' | OutreachMalariaRdt
  readonly hearingLeft: '' | OutreachHearing
  readonly hearingRight: '' | OutreachHearing
  /**
   * Blood group (owner, 14 Nov 2026), kept at the start of "Outcome or advice" until Outreach has its own field. Not
   * genotype: since 0171 a genotype is a sensitive test of its own (SensitiveTests.tsx; owner, 17 Dec 2026: "give
   * genotype its own protected field"), never written into "Outcome or advice" again.
   */
  readonly bloodGroup: '' | BloodGroup
  readonly mainComplaint: string
  readonly seenByClinician: YesNo
  readonly clinicianName: string
  readonly outcome: string
  readonly medicines: readonly MedicineRow[]
  readonly referred: YesNo
  readonly referredTo: string
}

/** The choices the Health checks form gives, in its words (the export writes the same words). */
export const GLUCOSE_TIMINGS = [{ value: 'fasting', label: 'Fasting' }, { value: 'random', label: 'Random' }] as const
export const MALARIA = [{ value: 'positive', label: 'Positive' }, { value: 'negative', label: 'Negative' }, { value: 'not_done', label: 'Not done' }] as const
export const HEARING = [{ value: 'pass', label: 'Passed' }, { value: 'refer', label: 'Didn’t pass (needs a full hearing test)' }, { value: 'not_done', label: 'Not done' }] as const
/** A urine dipstick's readings for protein and for glucose (0170), graded up to ++++ as the dipstick shows them. */
export const URINE_DIPSTICK = [
  { value: 'negative', label: 'Negative' }, { value: 'trace', label: 'Trace' }, { value: 'plus1', label: '+' }, { value: 'plus2', label: '++' },
  { value: 'plus3', label: '+++' }, { value: 'plus4', label: '++++' }, { value: 'not_done', label: 'Not done' },
] as const
export const CHOLESTEROL_UNITS = [{ value: 'mmol/L', label: 'mmol/L' }, { value: 'mg/dL', label: 'mg/dL' }] as const
/**
 * A meter that showed LO or HI (0170; the clinical lead, 17 Dec 2026: "so nobody types a made-up number"). The choice
 * left empty means the meter showed a number.
 */
export const METER_LIMITS = [
  { value: 'below', label: 'LO: below the meter’s range' }, { value: 'above', label: 'HI: above the meter’s range' },
] as const

/** The health check fields outreach-api 0170 added (staff/api.ts OutreachScreeningNewField), in one fixed order. */
export const OUTREACH_SCREENING_NEW_FIELDS: readonly OutreachScreeningNewField[] = [
  'respiratoryRate', 'spo2Percent', 'haemoglobinGDl', 'haemoglobinMeterLimit', 'pcvPercent', 'urineProtein', 'urineGlucose', 'cholesterolValue',
  'cholesterolUnit', 'cholesterolMeterLimit', 'glucoseMeterLimit',
]

/**
 * The health check fields Outreach offers (the screening read's `offers.fields`, 0170): a field not offered is not on
 * the page and its key is never sent, so an older Outreach (which refuses keys it does not know) is never sent one.
 */
export type ScreeningOffers = readonly string[]
/** The fields of `offers` this page knows, in a fixed order; none for anything else. */
export function knownOffers(offers: readonly unknown[] | null | undefined): OutreachScreeningNewField[] {
  const given = new Set(Array.isArray(offers) ? offers : [])
  return OUTREACH_SCREENING_NEW_FIELDS.filter(field => given.has(field))
}
/** The fields added since 0118 that a saved screening carries: Outreach holds them, so it offers them. */
export function offersOf(screening: OutreachScreeningInput | null | undefined): OutreachScreeningNewField[] {
  return screening ? OUTREACH_SCREENING_NEW_FIELDS.filter(field => field in screening) : []
}

/** What Outreach takes for each number (its range, decimal places, and how the page says it). */
const RANGES = {
  bpSystolic: { decimals: 0, low: 50, high: 300 },
  bpDiastolic: { decimals: 0, low: 20, high: 200 },
  pulseBpm: { decimals: 0, low: 20, high: 250 },
  respiratoryRate: { decimals: 0, low: 4, high: 100 },
  spo2Percent: { decimals: 0, low: 50, high: 100 },
  temperatureC: { decimals: 1, low: 30, high: 45 },
  haemoglobinGDl: { decimals: 1, low: 2, high: 25 },
  pcvPercent: { decimals: 0, low: 6, high: 75 },
} as const

/**
 * What a free-text field says not to hold (owner and DPO, 17 Dec 2026; the clinical lead's review: "so nobody writes
 * 'HIV positive' in outcome or complaint fields"): sensitive results go only in Sensitive tests.
 */
export const SENSITIVE_NOT_HERE = 'Don’t write test results like HIV, hepatitis or genotype here.'

/**
 * The genotypes the page wrote at the start of "Outcome or advice" before 0171 (owner, 14 Nov 2026: "we should collect
 * genotype and blood group"). Only read now: a genotype is recorded in Sensitive tests (owner, 17 Dec 2026), and one
 * written before this release stays in "Outcome or advice" as the text it is.
 */
const LEGACY_GENOTYPES = ['AA', 'AS', 'AC', 'SS', 'SC', 'CC', 'Not known'] as const
export const BLOOD_GROUPS = ['A+', 'A−', 'B+', 'B−', 'AB+', 'AB−', 'O+', 'O−', 'Not known'] as const
export type BloodGroup = typeof BLOOD_GROUPS[number]

/**
 * Until Outreach keeps it in its own field, blood group is saved at the start of "Outcome or advice", always written the
 * same way ("Blood group: O+."), so the form reads it back and it can be moved into its own field later without
 * guessing. Before 0171 a genotype came first ("Genotype: AS. Blood group: O+."): that text stays where it is, part of
 * "Outcome or advice" as typed, and the blood group is still read from after it and written back after it, so a save
 * that changes nothing writes the same text.
 */
const LEGACY_GENOTYPE = `Genotype: (?:${LEGACY_GENOTYPES.map(escape).join('|')})\\.`
const BLOOD_TESTS = new RegExp(`^(${LEGACY_GENOTYPE}\\s*)?(?:Blood group: (${BLOOD_GROUPS.map(escape).join('|')})\\.\\s*)?`)
const LEADING_GENOTYPE = new RegExp(`^${LEGACY_GENOTYPE}(?=\\s|$)`)
function escape(value: string) { return value.replace(/[+.]/g, match => `\\${match}`) }
/** The blood group at the start of "Outcome or advice", and the rest as typed (a genotype written before 0171 with it). */
export function readBloodTests(outcome: string): { bloodGroup: '' | BloodGroup; rest: string } {
  const match = BLOOD_TESTS.exec(outcome)
  const bloodGroup = (match?.[2] ?? '') as '' | BloodGroup
  if (!match || !bloodGroup) return { bloodGroup: '', rest: outcome }
  return { bloodGroup, rest: `${match[1] ?? ''}${outcome.slice(match[0].length)}` }
}
/**
 * "Outcome or advice" without a genotype written at its start before 0171 ("Genotype: AS."): what an export shows, since
 * a genotype is a protected result now (the clinical lead's final check of health#399). The form keeps it as typed.
 */
export function withoutLegacyGenotype(outcome: string): string {
  const legacy = LEADING_GENOTYPE.exec(outcome)
  return legacy ? outcome.slice(legacy[0].length).trim() : outcome
}
/** "Outcome or advice" as saved: the blood group first (after a genotype written before 0171), then the advice. */
export function outcomeWithBloodGroup(bloodGroup: '' | BloodGroup, advice: string): string {
  if (!bloodGroup) return advice
  const group = `Blood group: ${bloodGroup}.`
  const legacy = LEADING_GENOTYPE.exec(advice)
  if (!legacy) return [group, advice].filter(Boolean).join(' ')
  return [legacy[0], group, advice.slice(legacy[0].length).trim()].filter(Boolean).join(' ')
}

/** A field of the form an error is said on: one of the form's own, or a medicine row's name or dose. */
export type ScreeningField = Exclude<keyof ScreeningForm, 'medicines'> | `medicine-${string}-name` | `medicine-${string}-dose`

/** The order fields are checked in, for focus on the first refused (medicine rows follow `outcome`). */
export const FIELD_ORDER: readonly Exclude<keyof ScreeningForm, 'medicines'>[] = [
  'bpSystolic', 'bpDiastolic', 'pulseBpm', 'respiratoryRate', 'spo2Percent', 'temperatureC', 'weightKg', 'heightCm', 'glucoseMeterLimit',
  'glucoseValue', 'glucoseUnit', 'glucoseTiming', 'cholesterolMeterLimit', 'cholesterolValue', 'cholesterolUnit', 'haemoglobinMeterLimit',
  'haemoglobinGDl', 'pcvPercent', 'urineProtein', 'urineGlucose',
  'malariaRdt', 'hearingLeft', 'hearingRight', 'mainComplaint', 'seenByClinician', 'clinicianName', 'outcome', 'referred', 'referredTo',
]

/** What each of Outreach's fields is called on the page, for a refusal that names one (422 OUTREACH_SCREENING_OUT_OF_RANGE). */
export const FIELD_LABELS: Readonly<Record<Exclude<keyof OutreachScreeningInput, 'medicinesGiven'>, string>> = {
  bpSystolic: 'Blood pressure, top number', bpDiastolic: 'Blood pressure, bottom number', pulseBpm: 'Pulse',
  temperatureC: 'Temperature', weightKg: 'Weight', heightCm: 'Height', glucoseValue: 'Blood sugar reading',
  glucoseUnit: 'Blood sugar unit', glucoseTiming: 'Fasting or random', malariaRdt: 'Malaria rapid test',
  hearingLeft: 'Left ear', hearingRight: 'Right ear', mainComplaint: 'Main complaint', seenByClinician: 'Seen by a clinician',
  clinicianName: 'Clinician’s name', outcome: 'Outcome or advice', referred: 'Referred', referredTo: 'Referred to',
  respiratoryRate: 'Breathing rate', spo2Percent: 'Oxygen level (SpO2 %)', haemoglobinGDl: 'Haemoglobin (g/dL)',
  haemoglobinMeterLimit: 'Haemoglobin meter LO or HI', pcvPercent: 'PCV (%)', urineProtein: 'Urine protein', urineGlucose: 'Urine glucose',
  cholesterolValue: 'Cholesterol reading', cholesterolUnit: 'Cholesterol unit', cholesterolMeterLimit: 'Cholesterol meter LO or HI',
  glucoseMeterLimit: 'Blood sugar meter LO or HI',
}

/** The longest "Outcome or advice" Outreach takes, the blood group at its start with it. */
export const OUTCOME_MAX = 500

let rowSeq = 0
/** A new, empty medicine row. */
export function medicineRow(name = '', dose = ''): MedicineRow {
  rowSeq += 1
  return { key: `m${rowSeq}`, name, dose }
}

/** A medicine as written, for comparing: its name and dose, ignoring case and spacing. The row's key is never compared. */
const medicineId = (row: Pick<MedicineRow, 'name' | 'dose'>) =>
  `${row.name.trim().replace(/\s+/g, ' ').toLowerCase()}\u0000${row.dose.trim().replace(/\s+/g, ' ').toLowerCase()}`

/**
 * `form` with the row keys `now` has for the same medicines: shown in place of it, each stays the row it was on the page.
 * With a key of its own, a dose box in use would be drawn anew as the save ends, and what is typed next would go nowhere.
 */
export function withRowKeys(form: ScreeningForm, now: ScreeningForm): ScreeningForm {
  const left = [...now.medicines]
  return { ...form, medicines: form.medicines.map(row => {
    const at = left.findIndex(shown => medicineId(shown) === medicineId(row))
    return at < 0 ? row : { ...row, key: left.splice(at, 1)[0]!.key }
  }) }
}

/**
 * Whether one field holds the same in two forms. Medicines are compared by name and dose, in order: each read of a
 * screening gives its rows new keys, so comparing keys would make every saved medicine look like a change.
 */
export function sameField<K extends keyof ScreeningForm>(key: K, a: ScreeningForm[K], b: ScreeningForm[K]): boolean {
  if (key === 'medicines') {
    const left = a as readonly MedicineRow[]
    const right = b as readonly MedicineRow[]
    return left.length === right.length && left.every((row, index) => medicineId(row) === medicineId(right[index]!))
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Whether two forms hold the same health checks (see sameField). */
export function sameForm(a: ScreeningForm, b: ScreeningForm): boolean {
  return (Object.keys(a) as (keyof ScreeningForm)[]).every(key => sameField(key, a[key], b[key]))
}

/**
 * The medicines after someone else saved: theirs, without those this volunteer removed since the last read, and with those
 * this volunteer added, so neither station's medicines are lost.
 */
export function mergeMedicines(theirs: readonly MedicineRow[], mine: readonly MedicineRow[], before: readonly MedicineRow[]): MedicineRow[] {
  const ids = (rows: readonly MedicineRow[]) => new Set(rows.map(medicineId))
  const mineIds = ids(mine)
  const beforeIds = ids(before)
  const removed = new Set([...beforeIds].filter(id => !mineIds.has(id)))
  const merged = theirs.filter(row => !removed.has(medicineId(row)))
  const present = ids(merged)
  for (const row of mine) {
    const id = medicineId(row)
    if (!beforeIds.has(id) && !present.has(id)) { merged.push(row); present.add(id) }
  }
  return merged
}

/**
 * `form` with each medicine that is a saved one (`saved`: the same name and dose, else the same name saved with no dose) as
 * that very row, by its key: the page knows a saved medicine by it, to keep it read only once the campaign has ended.
 */
function withSavedRows(form: ScreeningForm, saved: ScreeningForm): ScreeningForm {
  const left = [...saved.medicines]
  const take = (name: string, dose: string) => {
    const at = left.findIndex(row => medicineId(row) === medicineId({ name, dose }))
    return at < 0 ? undefined : left.splice(at, 1)[0]!.key
  }
  const exact = form.medicines.map(({ name, dose }) => take(name, dose))
  return { ...form, medicines: form.medicines.map((row, index) => ({ ...row, key: exact[index] ?? take(row.name, '') ?? row.key })) }
}

/** `saved` with the row keys its medicines have on the form (`shown`): by them the page knows a saved row, to keep it read only. */
export function savedAsShown(saved: ScreeningForm, shown: ScreeningForm): ScreeningForm {
  const paired = withSavedRows(shown, saved).medicines
  return { ...saved, medicines: saved.medicines.map(row => {
    const at = paired.findIndex(({ key }) => key === row.key)
    return at < 0 ? row : { ...row, key: shown.medicines[at]!.key }
  }) }
}

/** Text as Outreach keeps it: trimmed, each run of spaces and line breaks one space. */
const squeeze = (value: string) => value.trim().replace(/\s+/g, ' ')

const text = (value: number | null | undefined) => value === null || value === undefined ? '' : String(value)
const yesNo = (value: boolean | null | undefined): YesNo => value === true ? 'yes' : value === false ? 'no' : ''

/**
 * The unit a cholesterol reading is taken in when none was saved: preselected on the form, so a reading typed never
 * lacks its unit (owner, 17 Dec 2026: "no field is required not to be able to summit"). It is sent only with a reading
 * or a meter's LO or HI, never alone. No mg/dL cholesterol falls in the mmol/L range (1.0 to 20.0), so a reading typed
 * from a mg/dL meter is marked, never read as mmol/L.
 *
 * Blood sugar has no preselected unit (the clinical lead's blocker, hid-system#258, 17 Dec 2026): a mg/dL meter's
 * severe low (20 to 40 mg/dL) falls inside the mmol/L range (1.0 to 40.0), so a preselected mmol/L would read it as
 * very high blood sugar and save it so. A blood sugar typed without its unit gets no advice and is marked, and Save
 * leaves just it out (withUnfinishedLeftOut), as it does one blood pressure number.
 */
export const DEFAULT_UNIT = 'mmol/L' as const

/** The form for a saved screening, or an empty one. */
export function screeningForm(saved: OutreachScreening | null): ScreeningForm {
  return {
    bpSystolic: text(saved?.bpSystolic), bpDiastolic: text(saved?.bpDiastolic), pulseBpm: text(saved?.pulseBpm),
    respiratoryRate: text(saved?.respiratoryRate), spo2Percent: text(saved?.spo2Percent),
    temperatureC: text(saved?.temperatureC), weightKg: text(saved?.weightKg), heightCm: text(saved?.heightCm),
    glucoseValue: text(saved?.glucoseValue), glucoseUnit: saved?.glucoseUnit ?? '', glucoseTiming: saved?.glucoseTiming ?? '',
    glucoseMeterLimit: saved?.glucoseMeterLimit ?? '',
    cholesterolValue: text(saved?.cholesterolValue), cholesterolUnit: saved?.cholesterolUnit ?? DEFAULT_UNIT, cholesterolMeterLimit: saved?.cholesterolMeterLimit ?? '',
    haemoglobinGDl: text(saved?.haemoglobinGDl), haemoglobinMeterLimit: saved?.haemoglobinMeterLimit ?? '', pcvPercent: text(saved?.pcvPercent),
    urineProtein: saved?.urineProtein ?? '', urineGlucose: saved?.urineGlucose ?? '',
    malariaRdt: saved?.malariaRdt ?? '', hearingLeft: saved?.hearingLeft ?? '', hearingRight: saved?.hearingRight ?? '',
    mainComplaint: saved?.mainComplaint ?? '', seenByClinician: yesNo(saved?.seenByClinician), clinicianName: saved?.clinicianName ?? '',
    ...(() => { const tests = readBloodTests(saved?.outcome ?? ''); return { bloodGroup: tests.bloodGroup, outcome: tests.rest } })(),
    medicines: (saved?.medicinesGiven ?? []).map(medicine => medicineRow(medicine.name, medicine.dose ?? '')),
    referred: yesNo(saved?.referred), referredTo: saved?.referredTo ?? '',
  }
}

/**
 * A number as typed, or undefined when it is not one: digits with at most `decimals` decimal places (a comma is taken
 * as the decimal point, as many phones type it).
 */
export function parseNumber(typed: string, decimals: number): number | undefined {
  const value = typed.trim().replace(',', '.')
  const pattern = decimals > 0 ? new RegExp(`^\\d{1,4}(\\.\\d{1,${decimals}})?$`) : /^\d{1,4}$/
  return pattern.test(value) ? Number(value) : undefined
}

/**
 * The prompts a form's readings give (clinicalLines.ts: FLAG, a clinician should see the person before they leave; REFER
 * TODAY, a same-day referral), judged by the person's age and sex as registered. Not a diagnosis and never saved. Only
 * readings Outreach takes are judged, so a number part-typed ("1" on the way to "120") never prompts.
 */
export function screeningFindings(form: ScreeningForm, person: { readonly ageYears?: number; readonly sex?: string } = {}): CheckFinding[] {
  const value = (typed: string, decimals: number, low: number, high: number) => {
    const read = parseNumber(typed, decimals)
    return read !== undefined && read >= low && read <= high ? read : undefined
  }
  const ranged = (key: keyof typeof RANGES) => value(form[key], RANGES[key].decimals, RANGES[key].low, RANGES[key].high)
  const glucoseUnit = form.glucoseUnit || undefined
  const cholesterolUnit = form.cholesterolUnit || undefined
  return checkFindings({
    bpSystolic: ranged('bpSystolic'), bpDiastolic: ranged('bpDiastolic'), pulseBpm: ranged('pulseBpm'), temperatureC: ranged('temperatureC'),
    glucose: { value: glucoseUnit ? value(form.glucoseValue, 1, GLUCOSE_RANGE[glucoseUnit].low, GLUCOSE_RANGE[glucoseUnit].high) : undefined,
      unit: glucoseUnit, limit: form.glucoseMeterLimit || undefined },
    respiratoryRate: ranged('respiratoryRate'), spo2Percent: ranged('spo2Percent'),
    haemoglobin: { value: ranged('haemoglobinGDl'), limit: form.haemoglobinMeterLimit || undefined },
    pcvPercent: ranged('pcvPercent'),
    urineProtein: form.urineProtein || undefined, urineGlucose: form.urineGlucose || undefined,
    cholesterol: { value: cholesterolUnit ? value(form.cholesterolValue, 1, CHOLESTEROL_RANGE[cholesterolUnit].low, CHOLESTEROL_RANGE[cholesterolUnit].high) : undefined,
      unit: cholesterolUnit, limit: form.cholesterolMeterLimit || undefined },
  }, person)
}

/** Whether any reading prompts a clinician (a flag or a referral today): see screeningFindings. */
export function outsideUsualRange(form: ScreeningForm, ageYears?: number, sex?: string): boolean {
  return screeningFindings(form, { ageYears, sex }).length > 0
}

/** Whether weight and height give a BMI no one has (under 10 or over 70): most likely swapped or mistyped. */
export function implausibleBmi(form: Pick<ScreeningForm, 'weightKg' | 'heightCm'>): boolean {
  const bmi = bmiOf(form)
  return bmi !== null && (Number(bmi) < 10 || Number(bmi) > 70)
}

/** BMI from weight and height, to one decimal place, when both are typed and in range; for display only. */
export function bmiOf(form: Pick<ScreeningForm, 'weightKg' | 'heightCm'>): string | null {
  const weight = parseNumber(form.weightKg, 1)
  const height = parseNumber(form.heightCm, 0)
  if (weight === undefined || height === undefined || weight < 0.5 || weight > 400 || height < 30 || height > 250) return null
  return (weight / (height / 100) ** 2).toFixed(1)
}

const within = (value: number | undefined, low: number, high: number) => value !== undefined && value >= low && value <= high

/** The glucose range of each unit. */
const GLUCOSE_RANGE: Readonly<Record<OutreachGlucoseUnit, { low: number; high: number; words: string }>> = {
  'mmol/L': { low: 1, high: 40, words: 'from 1.0 to 40.0 mmol/L' },
  'mg/dL': { low: 18, high: 720, words: 'from 18 to 720 mg/dL' },
}
/** The cholesterol range of each unit (0170). */
const CHOLESTEROL_RANGE: Readonly<Record<OutreachCholesterolUnit, { low: number; high: number; words: string }>> = {
  'mmol/L': { low: 1, high: 20, words: 'from 1.0 to 20.0 mmol/L' },
  'mg/dL': { low: 39, high: 770, words: 'from 39 to 770 mg/dL' },
}

export const NOTHING_RECORDED = 'Enter at least one health check before saving.'

/**
 * The form checked as Outreach checks it: the screening to send, or the errors by field (and a form-level error when
 * nothing at all is recorded). Choices that only go with another answer (the clinician's name, where they were referred,
 * a blood sugar's or cholesterol's unit and timing) are sent only with it. A field added since 0118 is checked and sent
 * only when `offers` names it; otherwise its key is left out, and Outreach keeps what it holds for it.
 *
 * Nothing left empty is an error (owner, 17 Dec 2026: "They should be able to save at any point"): a blood sugar reading
 * or a meter's LO or HI saves without fasting or random (the timing then not known), and "referred" yes saves without
 * where to. Only a part that means nothing alone (one blood pressure number, a blood sugar without its unit: none is
 * preselected) or a value Outreach can't take is marked, and Save leaves just that part out (withUnfinishedLeftOut).
 */
export function checkScreening(form: ScreeningForm, offers: ScreeningOffers = []): { input: OutreachScreeningInput; errors: Partial<Record<ScreeningField, string>>; empty: boolean } {
  const offered = new Set(knownOffers(offers))
  const errors: Partial<Record<ScreeningField, string>> = {}
  const number = (field: keyof ScreeningForm & string, decimals: number, low: number, high: number, words: string) => {
    const typed = (form[field] as string).trim()
    if (!typed) return null
    const value = parseNumber(typed, decimals)
    if (!within(value, low, high)) { errors[field as ScreeningField] = words; return null }
    return value!
  }
  const systolic = number('bpSystolic', 0, 50, 300, 'Enter the top number, from 50 to 300, in whole numbers.')
  const diastolic = number('bpDiastolic', 0, 20, 200, 'Enter the bottom number, from 20 to 200, in whole numbers.')
  if (form.bpSystolic.trim() && !form.bpDiastolic.trim()) errors.bpDiastolic = 'Enter both blood pressure numbers, or neither.'
  if (!form.bpSystolic.trim() && form.bpDiastolic.trim()) errors.bpSystolic = 'Enter both blood pressure numbers, or neither.'
  if (systolic !== null && diastolic !== null && diastolic >= systolic) errors.bpDiastolic = 'The bottom number must be lower than the top number.'
  const pulseBpm = number('pulseBpm', 0, 20, 250, 'Enter a pulse from 20 to 250 beats a minute, in whole numbers.')
  const temperatureC = number('temperatureC', 1, 30, 45, 'Enter a temperature from 30.0 to 45.0 °C, with one decimal place at most.')
  const weightKg = number('weightKg', 1, 0.5, 400, 'Enter a weight from 0.5 to 400 kg, with one decimal place at most.')
  const heightCm = number('heightCm', 0, 30, 250, 'Enter a height from 30 to 250 cm, in whole numbers. In centimetres: 1.65 m is 165.')
  const ranged = (field: 'respiratoryRate' | 'spo2Percent' | 'haemoglobinGDl' | 'pcvPercent', words: string) =>
    offered.has(field) ? number(field, RANGES[field].decimals, RANGES[field].low, RANGES[field].high, words) : null
  const respiratoryRate = ranged('respiratoryRate', 'Enter a breathing rate from 4 to 100 breaths a minute, in whole numbers.')
  const spo2Percent = ranged('spo2Percent', 'Enter an oxygen level from 50 to 100 %, in whole numbers.')
  // A meter limit (LO or HI) is instead of a reading, never with it.
  const limit = (field: 'glucoseMeterLimit' | 'cholesterolMeterLimit' | 'haemoglobinMeterLimit', reading: 'glucoseValue' | 'cholesterolValue' | 'haemoglobinGDl') => {
    if (!offered.has(field) || !form[field]) return null
    if (form[reading].trim()) errors[field] = 'Choose LO or HI only when the meter showed no number. Otherwise clear this and type the reading.'
    return form[field] as OutreachMeterLimit
  }
  const haemoglobinMeterLimit = limit('haemoglobinMeterLimit', 'haemoglobinGDl')
  const haemoglobinGDl = haemoglobinMeterLimit ? null : ranged('haemoglobinGDl', 'Enter a haemoglobin from 2.0 to 25.0 g/dL, with one decimal place at most.')
  const pcvPercent = ranged('pcvPercent', 'Enter a PCV from 6 to 75 %, in whole numbers.')

  let glucoseValue: number | null = null
  const glucoseMeterLimit = limit('glucoseMeterLimit', 'glucoseValue')
  const glucoseTyped = glucoseMeterLimit ? '' : form.glucoseValue.trim()
  // LO or HI: no reading. Fasting or random, and the unit, are kept with it when chosen, never needed.
  if (glucoseTyped) {
    if (!form.glucoseUnit) errors.glucoseUnit = 'Choose the unit of the blood sugar reading.'
    const value = parseNumber(glucoseTyped, 1)
    const range = form.glucoseUnit ? GLUCOSE_RANGE[form.glucoseUnit] : undefined
    if (value === undefined) errors.glucoseValue = 'Enter the reading as a number, with one decimal place at most.'
    else if (range && !within(value, range.low, range.high)) errors.glucoseValue = `Enter a reading ${range.words}.`
    else glucoseValue = value
  }

  // Cholesterol, as blood sugar: the reading with its unit, both or neither; or LO or HI, the unit then not needed.
  let cholesterolValue: number | null = null
  const cholesterolMeterLimit = limit('cholesterolMeterLimit', 'cholesterolValue')
  const cholesterolTyped = offered.has('cholesterolValue') && !cholesterolMeterLimit ? form.cholesterolValue.trim() : ''
  if (cholesterolTyped) {
    if (!form.cholesterolUnit) errors.cholesterolUnit = 'Choose the unit of the cholesterol reading.'
    const value = parseNumber(cholesterolTyped, 1)
    const range = form.cholesterolUnit ? CHOLESTEROL_RANGE[form.cholesterolUnit] : undefined
    if (value === undefined) errors.cholesterolValue = 'Enter the reading as a number, with one decimal place at most.'
    else if (range && !within(value, range.low, range.high)) errors.cholesterolValue = `Enter a reading ${range.words}.`
    else cholesterolValue = value
  }

  // Text is sent as Outreach keeps it: trimmed, with each run of spaces and line breaks made one space. Otherwise, after a
  // lost answer, what Outreach holds never matches what was sent, and the next save looks like someone else's.
  const words = (field: 'mainComplaint' | 'clinicianName' | 'outcome' | 'referredTo', limit: number) => {
    const value = squeeze(form[field])
    if (value.length > limit) errors[field] = `Keep this to ${limit} characters.`
    return value || null
  }
  const mainComplaint = words('mainComplaint', 200)
  const seen = form.seenByClinician === '' ? null : form.seenByClinician === 'yes'
  const clinicianName = seen ? words('clinicianName', 100) : null
  // Blood group goes first in "Outcome or advice" (see readBloodTests), within its 500 characters. A genotype is never
  // written here (it is a sensitive test, SensitiveTests.tsx).
  const advice = squeeze(form.outcome)
  const room = OUTCOME_MAX - (form.bloodGroup ? `Blood group: ${form.bloodGroup}.`.length + 1 : 0)
  if (advice.length > room) errors.outcome = `Keep this to ${room} characters.`
  const outcome = outcomeWithBloodGroup(form.bloodGroup, advice) || null
  const referred = form.referred === '' ? null : form.referred === 'yes'
  const referredTo = referred ? words('referredTo', 200) : null

  const medicines = form.medicines.filter(row => squeeze(row.name) || squeeze(row.dose))
  for (const row of medicines) {
    if (!squeeze(row.name)) errors[`medicine-${row.key}-name`] = 'Enter the medicine’s name, as given.'
    else if (squeeze(row.name).length > 100) errors[`medicine-${row.key}-name`] = 'Keep the name to 100 characters.'
    if (squeeze(row.dose).length > 200) errors[`medicine-${row.key}-dose`] = 'Keep the dose to 200 characters.'
  }

  const input: OutreachScreeningInput = {
    bpSystolic: systolic, bpDiastolic: diastolic, pulseBpm, temperatureC, weightKg, heightCm,
    glucoseValue, glucoseUnit: (glucoseTyped || glucoseMeterLimit) && form.glucoseUnit ? form.glucoseUnit : null,
    glucoseTiming: (glucoseTyped || glucoseMeterLimit) && form.glucoseTiming ? form.glucoseTiming : null,
    malariaRdt: form.malariaRdt || null, hearingLeft: form.hearingLeft || null, hearingRight: form.hearingRight || null,
    mainComplaint, seenByClinician: seen, clinicianName, outcome,
    medicinesGiven: medicines.length ? medicines.map(row => ({ name: squeeze(row.name), dose: squeeze(row.dose) || null })) : null,
    referred, referredTo,
  }
  // Each field added since 0118, only when offered, in a fixed order (OUTREACH_SCREENING_NEW_FIELDS).
  const added: Record<OutreachScreeningNewField, unknown> = {
    respiratoryRate, spo2Percent, haemoglobinGDl, haemoglobinMeterLimit, pcvPercent,
    urineProtein: form.urineProtein || null, urineGlucose: form.urineGlucose || null,
    cholesterolValue, cholesterolUnit: (cholesterolTyped || cholesterolMeterLimit) && form.cholesterolUnit ? form.cholesterolUnit : null,
    cholesterolMeterLimit, glucoseMeterLimit,
  }
  for (const field of OUTREACH_SCREENING_NEW_FIELDS) {
    if (offered.has(field)) (input as unknown as Record<string, unknown>)[field] = added[field]
  }
  // Nothing to record unless some value reaches Outreach: a unit, timing or hidden clinician name alone is not a check.
  const recorded = Object.values(input).some(value => value !== null && value !== false)
  return { input, errors, empty: !recorded }
}

/**
 * The groups of fields saved together: a blood pressure is both numbers, a blood sugar is its reading, unit, timing and
 * meter LO or HI. The same keys on the form and in what Outreach keeps.
 */
const SCREENING_GROUPS: readonly (readonly (keyof OutreachScreeningInput & keyof ScreeningForm)[])[] = [
  ['bpSystolic', 'bpDiastolic'], ['glucoseValue', 'glucoseUnit', 'glucoseTiming', 'glucoseMeterLimit'],
  ['cholesterolValue', 'cholesterolUnit', 'cholesterolMeterLimit'], ['haemoglobinGDl', 'haemoglobinMeterLimit'],
  ['seenByClinician', 'clinicianName'], ['referred', 'referredTo'],
]

/** The fields of the form (and of what Outreach keeps) that a refusal on `field` leaves unsaved. */
export function skippedFields(field: string): readonly (keyof OutreachScreeningInput)[] {
  if (field.startsWith('medicine-')) return ['medicinesGiven']
  return SCREENING_GROUPS.find(group => (group as readonly string[]).includes(field)) ?? [field as keyof OutreachScreeningInput]
}

/**
 * Save anyway (owner, 14 Nov 2026: "without input info like this they should be able continue"): the screening with
 * every part the volunteer left unfinished or wrong (a blood sugar without its unit, one blood pressure number, a value out
 * of range, an over-long note) kept as it was saved before, or empty when it never was, so the rest is saved and nothing
 * already saved is lost. Returns the screening to send and the form fields left for the volunteer to finish.
 */
export function withUnfinishedLeftOut(input: OutreachScreeningInput, errors: Partial<Record<ScreeningField, string>>,
  saved: OutreachScreeningInput | null): { input: OutreachScreeningInput; left: readonly (keyof OutreachScreeningInput)[] } {
  const left = [...new Set(Object.keys(errors).flatMap(field => skippedFields(field)))]
  const kept: Record<string, unknown> = { ...input }
  // A field added since 0118 that the screening last read did not carry is left out: Outreach keeps what it holds.
  for (const field of left) {
    if (saved && saved[field] === undefined && (OUTREACH_SCREENING_NEW_FIELDS as readonly string[]).includes(field)) delete kept[field]
    else kept[field] = saved ? saved[field] : null
  }
  return { input: kept as unknown as OutreachScreeningInput, left }
}

/**
 * What Outreach keeps of a saved screening, as a body to send: its fields and nothing else (not who saved it, or when),
 * with the fields added since 0118 that it carries.
 */
export function screeningInputOf(screening: OutreachScreening): OutreachScreeningInput {
  return checkScreening(screeningForm(screening), offersOf(screening)).input
}

/** Every field of a screening, in one fixed order: 0118's, then those added since. */
const SCREENING_KEYS: readonly (keyof OutreachScreeningInput)[] = [
  'bpSystolic', 'bpDiastolic', 'pulseBpm', 'temperatureC', 'weightKg', 'heightCm', 'glucoseValue', 'glucoseUnit', 'glucoseTiming',
  'malariaRdt', 'hearingLeft', 'hearingRight', 'mainComplaint', 'seenByClinician', 'clinicianName', 'outcome', 'medicinesGiven',
  'referred', 'referredTo', ...OUTREACH_SCREENING_NEW_FIELDS,
]
const ADDED_SINCE_0118: ReadonlySet<string> = new Set(OUTREACH_SCREENING_NEW_FIELDS)

/**
 * Whether two screenings hold the same health checks: field by field in one fixed order, whatever order their keys
 * came in, a 0118 field missing taken as null. A field added since 0118 that either one leaves out is not compared: a
 * body without it (an older page's, or checks kept on this device before this release) leaves Outreach's value as it is.
 */
export function sameInput(a: OutreachScreeningInput | null, b: OutreachScreeningInput | null): boolean {
  if (a === null || b === null) return a === b
  return SCREENING_KEYS.every(key => {
    const left = a[key]
    const right = b[key]
    if (ADDED_SINCE_0118.has(key) && (left === undefined || right === undefined)) return true
    return JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
  })
}

/** The form as kept on this device (offlineQueue.ts): the medicine rows without their page keys. */
export type KeptScreeningForm = Omit<ScreeningForm, 'medicines'> & { readonly medicines: ReadonlyArray<{ readonly name: string; readonly dose: string }> }

/** The form to keep: every field as typed, the medicine rows without their keys. */
export function keptForm(form: ScreeningForm): KeptScreeningForm {
  return { ...form, medicines: form.medicines.map(({ name, dose }) => ({ name, dose })) }
}

/** A kept form back on the page, its medicine rows with new keys; an empty form for anything not read as one. */
export function formFromKept(kept: KeptScreeningForm | null | undefined): ScreeningForm {
  const empty = screeningForm(null)
  if (!kept || typeof kept !== 'object') return empty
  const fields: Record<string, unknown> = { ...empty }
  for (const key of Object.keys(empty)) {
    if (key !== 'medicines' && typeof (kept as Record<string, unknown>)[key] === 'string') fields[key] = (kept as Record<string, unknown>)[key]
  }
  // A form kept by a build before 0171 may hold a genotype chosen in its own list: that build sent it at the start of
  // "Outcome or advice", so it is shown there, as the text it was sent as (never as a sensitive test).
  const genotype = (kept as Record<string, unknown>).genotype
  if (typeof genotype === 'string' && (LEGACY_GENOTYPES as readonly string[]).includes(genotype) && !LEADING_GENOTYPE.test(String(fields.outcome))) {
    fields.outcome = [`Genotype: ${genotype}.`, String(fields.outcome)].filter(Boolean).join(' ')
  }
  // A form kept by the build that preselected mmol/L for blood sugar holds that unit with no reading: a unit alone says
  // nothing, so it comes back not chosen, never preselected (the clinical lead, hid-system#258, 17 Dec 2026).
  if (!String(fields.glucoseValue).trim() && !fields.glucoseMeterLimit) fields.glucoseUnit = ''
  const rows = Array.isArray(kept.medicines) ? kept.medicines : []
  fields.medicines = rows.map(row => medicineRow(String(row?.name ?? ''), String(row?.dose ?? '')))
  return fields as unknown as ScreeningForm
}

/** The form for a screening body (what was read, as kept on this device), or an empty one. */
export function formOfInput(input: OutreachScreeningInput | null | undefined): ScreeningForm {
  return screeningForm(input ? input as OutreachScreening : null)
}

/**
 * One group of fields saved together (SCREENING_GROUPS; any other field is a group of its own), merged after someone
 * else saved: each member's value before, in their save and in this volunteer's, as compared. A group is taken whole from
 * one side, never mixed, so a reading never goes with the other station's unit or a top number with their bottom one.
 * - This volunteer changed nothing in it: theirs.
 * - A member both changed, differently, or each changed a member the other did not: a conflict, this volunteer's whole
 *   group (the page keeps it and says so; on this device it needs checking).
 * - Otherwise one side's changes hold the other's: that side's group (theirs when they changed more, say a fasting
 *   timing added to the same reading), with no conflict.
 * `changed` counts the members this volunteer changed.
 */
function mergeGroup(before: readonly string[], theirs: readonly string[], mine: readonly string[]): { fromMine: boolean; conflict: boolean; changed: number } {
  const mineChanged = mine.map((value, index) => value !== before[index])
  const theirsChanged = theirs.map((value, index) => value !== before[index])
  const changed = mineChanged.filter(Boolean).length
  if (!changed) return { fromMine: false, conflict: false, changed }
  const differs = mine.some((value, index) => mineChanged[index] && theirsChanged[index] && value !== theirs[index])
  const mineOnly = mineChanged.some((was, index) => was && !theirsChanged[index])
  const theirsOnly = theirsChanged.some((was, index) => was && !mineChanged[index])
  if (differs || (mineOnly && theirsOnly)) return { fromMine: true, conflict: true, changed }
  return { fromMine: !theirsOnly, conflict: false, changed }
}

/** The form's groups (SCREENING_GROUPS), then each other field but medicines alone. */
const FORM_GROUPS: readonly (readonly Exclude<keyof ScreeningForm, 'medicines'>[])[] = [
  ...SCREENING_GROUPS as readonly (readonly Exclude<keyof ScreeningForm, 'medicines'>[])[],
  ...FIELD_ORDER.filter(key => !SCREENING_GROUPS.some(group => (group as readonly string[]).includes(key))).map(key => [key]),
  ['bloodGroup'],
]

/**
 * A form field as it counts in a merge: a choice that says nothing without its reading or its answer (a blood sugar's or
 * cholesterol's unit and timing with no reading or LO or HI (the form preselects cholesterol's); a clinician's name unless seen;
 * where to unless referred) counts as empty, as it is never sent alone.
 */
function meant(form: ScreeningForm, key: Exclude<keyof ScreeningForm, 'medicines'>): string {
  const glucose = Boolean(form.glucoseValue.trim() || form.glucoseMeterLimit)
  const cholesterol = Boolean(form.cholesterolValue.trim() || form.cholesterolMeterLimit)
  const unsaid = ((key === 'glucoseUnit' || key === 'glucoseTiming') && !glucose) || (key === 'cholesterolUnit' && !cholesterol)
    || (key === 'clinicianName' && form.seenByClinician !== 'yes') || (key === 'referredTo' && form.referred !== 'yes')
  return JSON.stringify(unsaid ? '' : form[key])
}

/** Someone else's checks merged with this volunteer's, group by group (mergeGroup), and the groups in conflict. */
function mergeForms(theirs: ScreeningForm, mine: ScreeningForm, before: ScreeningForm): { form: ScreeningForm; kept: number; both: (keyof ScreeningForm)[] } {
  const merged = { ...theirs } as Record<keyof ScreeningForm, unknown>
  let kept = 0
  const both: (keyof ScreeningForm)[] = []
  for (const group of FORM_GROUPS) {
    const side = (form: ScreeningForm) => group.map(key => meant(form, key))
    const { fromMine, conflict, changed } = mergeGroup(side(before), side(theirs), side(mine))
    kept += changed
    if (conflict) both.push(group[0]!)
    if (fromMine) for (const key of group) merged[key] = mine[key]
  }
  if (!sameField('medicines', mine.medicines, before.medicines)) {
    merged.medicines = mergeMedicines(theirs.medicines, mine.medicines, before.medicines)
    kept += 1
  }
  return { form: merged as unknown as ScreeningForm, kept, both }
}

/**
 * Someone else's checks with this volunteer's own changes put back on top: each group of fields saved together that
 * `mine` changed from `before` is kept whole (mergeGroup), and medicines are merged (theirs stay, with this volunteer's
 * added and removed ones applied). `kept` counts the fields put back.
 */
export function mergeOnto(theirs: ScreeningForm, mine: ScreeningForm, before: ScreeningForm): { form: ScreeningForm; kept: number } {
  const { form, kept } = mergeForms(theirs, mine, before)
  return { form, kept }
}

/**
 * The groups both changed, differently (mergeGroup's conflicts), one key for each (its first field): after a clash this
 * volunteer's whole group is kept (mergeOnto), and the page says which. Medicines are merged, never overwritten, so they
 * are never listed.
 */
export function bothChanged(theirs: ScreeningForm, mine: ScreeningForm, before: ScreeningForm): (keyof ScreeningForm)[] {
  return mergeForms(theirs, mine, before).both
}

/** The fields of a screening saved together: one changed, the whole group is taken from the same save. */
function groupOf(key: keyof OutreachScreeningInput): readonly (keyof OutreachScreeningInput)[] {
  return SCREENING_GROUPS.find(group => (group as readonly string[]).includes(key)) ?? [key]
}
type MedicineSaid = { readonly name: string; readonly dose?: string | null }
const medicineKey = (row: MedicineSaid) => medicineId({ name: row.name, dose: row.dose ?? '' })
/**
 * Whether `mine` corrected or took off a medicine of `base` that someone else changed too (`held`), and lists one they don't
 * have: put together, theirs and the correction would read as two medicines given. A list has no more than names and doses, so
 * which of the added ones is the correction can't be told.
 */
export function medicinesBothChanged(held: readonly MedicineSaid[], mine: readonly MedicineSaid[], base: readonly MedicineSaid[]): boolean {
  const count = (rows: readonly MedicineSaid[]) => {
    const counts = new Map<string, number>()
    for (const row of rows) if (squeeze(row.name) || squeeze(row.dose ?? '')) counts.set(medicineKey(row), (counts.get(medicineKey(row)) ?? 0) + 1)
    return (key: string) => counts.get(key) ?? 0
  }
  const [theirs, own, before] = [count(held), count(mine), count(base)]
  return base.some(row => own(medicineKey(row)) < before(medicineKey(row)) && theirs(medicineKey(row)) < before(medicineKey(row)))
    && mine.some(row => own(medicineKey(row)) > Math.max(before(medicineKey(row)), theirs(medicineKey(row))))
}

/**
 * Health checks kept on this device put on top of what Health ID holds now (offlineQueue.ts): each group of fields saved
 * together is merged as on the page (mergeGroup) against what it was typed on (`base`; null when nothing was read: typed
 * on an empty form), and medicines merged (held's, without those this device removed, with those it added). "Outcome or
 * advice" holds two such fields in one text, the blood group and the advice (joinOutcome). `conflicts`
 * names the groups someone else changed too, to something else: only those need checking.
 */
export function rebaseInput(held: OutreachScreeningInput | null, mine: OutreachScreeningInput, base: OutreachScreeningInput | null):
  { input: OutreachScreeningInput; conflicts: (keyof OutreachScreeningInput)[] } {
  const value = (input: OutreachScreeningInput | null, key: keyof OutreachScreeningInput) => JSON.stringify(input?.[key] ?? null)
  // The keys this body sends (a field added since 0118 that it leaves out stays as Outreach holds it).
  const keys = SCREENING_KEYS.filter(key => key in mine)
  const result: Record<string, unknown> = {}
  for (const key of keys) result[key] = held && key in held ? held[key] : ADDED_SINCE_0118.has(key) ? mine[key] : null
  const conflicts = new Set<keyof OutreachScreeningInput>()
  const done = new Set<string>()
  for (const key of keys) {
    if (key === 'medicinesGiven' || done.has(key)) continue
    const group = groupOf(key).filter(member => member in mine)
    for (const member of group) done.add(member)
    const joined = key === 'outcome' ? joinOutcome(held?.outcome, mine.outcome, base?.outcome) : null
    if (joined !== null) { result[key] = joined || null; continue }
    const side = (input: OutreachScreeningInput | null) => group.map(member => value(input, member))
    const { fromMine, conflict } = mergeGroup(side(base), side(held), side(mine))
    if (conflict) for (const member of group) conflicts.add(member)
    if (fromMine) for (const member of group) result[member] = mine[member]
  }
  // Medicines: held's, without those this device removed since `base`, with those it added.
  const before = new Set((base?.medicinesGiven ?? []).map(medicineKey))
  const own = new Set((mine.medicinesGiven ?? []).map(medicineKey))
  const merged = (held?.medicinesGiven ?? []).filter(row => !before.has(medicineKey(row)) || own.has(medicineKey(row)))
  const present = new Set(merged.map(medicineKey))
  for (const row of mine.medicinesGiven ?? []) {
    if (!before.has(medicineKey(row)) && !present.has(medicineKey(row))) { merged.push(row); present.add(medicineKey(row)) }
  }
  result.medicinesGiven = merged.length ? merged : null
  return { input: result as unknown as OutreachScreeningInput, conflicts: [...conflicts] }
}

/** The checks with a "not done" answer: the lack of a result, which a late result may still replace. */
const NOT_DONE_CHECKS: ReadonlySet<string> = new Set(['malariaRdt', 'hearingLeft', 'hearingRight', 'urineProtein', 'urineGlucose'])
/** Follow-up: may still be recorded, "no" may become "yes", and a text may be corrected. */
const FOLLOW_UP_ANSWERS: ReadonlySet<string> = new Set(['seenByClinician', 'referred'])
const FOLLOW_UP_TEXTS: ReadonlySet<string> = new Set(['clinicianName', 'referredTo'])

/** A form field with nothing in it, as `meant` says it. */
const SAYS_NOTHING = JSON.stringify('')

/** Whether a saved value may still become `after` once the campaign has ended, without outreach.campaign.write (48.9). */
function mayBecome(key: string, before: unknown, after: unknown): boolean {
  const plain = (value: unknown) => (typeof value === 'string' ? squeeze(value) || null : value ?? null)
  const saved = plain(before)
  const next = plain(after)
  if (saved === null || saved === next) return true
  if (NOT_DONE_CHECKS.has(key)) return saved === 'not_done' && next !== null
  if (FOLLOW_UP_ANSWERS.has(key)) return next === true
  return FOLLOW_UP_TEXTS.has(key) && next !== null
}

/** A blood group in a saved text, also one typed by hand: "Blood group O+", "Blood type", "Group O+" (as outreach-api reads it). */
const SAYS_BLOOD_GROUP = /\bblood\s*(?:group|type)|\bgroup\s*:?\s*(?:ab|a|b|o)\s*(?:[+\u2212-]|positive|negative)/i
/** The text in its parts, as outreach-api reads them: a genotype written first before 0171, the blood group, and the words after. */
const OUTCOME_PARTS = new RegExp(`^(${LEGACY_GENOTYPE}(?= |$) ?)?(?:Blood group: (${BLOOD_GROUPS.map(escape).join('|')})\\.(?= |$) ?)?(.*)$`)
/** The saved words still there in full, alone or with a space and more after them; a full stop, comma or semicolon may come directly after them. */
const wordsKept = (saved: string, next: string) => saved === '' || next === saved || (next.startsWith(saved) && /^[.,;]? \S/.test(next.slice(saved.length)))
/**
 * The one rule for "Outcome or advice" once the campaign has ended (contract 48.9; outreach-api's ended-campaign.ts): whether
 * `next` may be saved over `saved`, both the whole text as Health ID keeps it. The desk saves the blood group and a late phone
 * the advice, or the other way round, and neither changes the other's. Allowed: any text where none is saved; the same one;
 * the saved one with more after it (wordsKept); and a blood group from the list in its place, over none or over "Not known",
 * with the same genotype and the saved words kept, where none is typed by hand. Everything the page locks, offers and sends for
 * these two fields asks this function (its table: screening.test.ts).
 */
export function outcomeMayBecome(saved: string | null | undefined, next: string | null | undefined): boolean {
  const [before, after] = [squeeze(saved ?? ''), squeeze(next ?? '')]
  if (!before) return true
  if (!after) return false
  if (wordsKept(before, after)) return true
  const parts = (text: string) => { const [, genotype = '', group = '', words = ''] = OUTCOME_PARTS.exec(text) ?? []; return { genotype: genotype.trim(), group, words } }
  const [was, now] = [parts(before), parts(after)]
  return (was.group === '' || was.group === 'Not known') && now.group !== '' && now.group !== was.group && was.genotype === now.genotype
    && !SAYS_BLOOD_GROUP.test(was.words) && !SAYS_BLOOD_GROUP.test(now.words) && wordsKept(was.words, now.words)
}
/** "Outcome or advice" in the form's two parts, as Health ID keeps it (one text), and back. */
const outcomeParts = (text: string | null | undefined): OutcomeParts => { const { bloodGroup, rest } = readBloodTests(squeeze(text ?? '')); return { bloodGroup, outcome: rest } }
const outcomeText = ({ bloodGroup, outcome }: OutcomeParts) => outcomeWithBloodGroup(bloodGroup, squeeze(outcome))
/**
 * Two people's "Outcome or advice", each part taken as the opened page does (mergeOnto): the blood group one saved and the
 * advice another typed are both kept. Null where that is in any doubt: both changed the same part to something else, a blood
 * group written by hand in the advice of one beside the other's, or both together are too long.
 */
function joinOutcome(held: string | null | undefined, mine: string | null | undefined, base: string | null | undefined): string | null {
  const [before, theirs, own] = [outcomeParts(base), outcomeParts(held), outcomeParts(mine)]
  const group = mergeGroup([before.bloodGroup], [theirs.bloodGroup], [own.bloodGroup])
  const advice = mergeGroup([squeeze(before.outcome)], [squeeze(theirs.outcome)], [squeeze(own.outcome)])
  if (group.conflict || advice.conflict) return null
  const joined = { bloodGroup: (group.fromMine ? own : theirs).bloodGroup, outcome: (advice.fromMine ? own : theirs).outcome }
  const text = outcomeText(joined)
  // One side's whole: as it is written there, letter for letter.
  if (text === outcomeText(theirs)) return held ?? ''
  if (text === outcomeText(own)) return mine ?? ''
  return text.length > OUTCOME_MAX || (joined.bloodGroup && SAYS_BLOOD_GROUP.test(joined.outcome)) ? null : text
}
type OutcomeParts = Pick<ScreeningForm, 'bloodGroup' | 'outcome'>
/**
 * The blood group and the advice, one text to Health ID, as they can be saved over `saved` once the campaign has ended: both
 * as typed, else with only one of them as typed (the advice first), else as they are saved.
 */
function outcomeOnceEnded(saved: OutcomeParts, typed: OutcomeParts): OutcomeParts {
  const may = (next: OutcomeParts) => outcomeMayBecome(outcomeText(saved), outcomeText(next))
    // Not typed so by one person: a blood group written by hand never goes beside another one from the list.
    && (next === typed || !next.bloodGroup || !SAYS_BLOOD_GROUP.test(next.outcome))
  return [typed, { bloodGroup: saved.bloodGroup, outcome: typed.outcome }, { bloodGroup: typed.bloodGroup, outcome: saved.outcome }].find(may) ?? saved
}
/**
 * What was added to a saved "Outcome or advice" (`saved`) in `now`, the text of the form, for the box under it; null where the
 * form says something else. And the text of the form with `added` after the saved one, which never changes.
 */
export const addedToOutcome = (saved: string, now: string): string | null =>
  (now === saved ? '' : now.startsWith(`${saved} `) ? now.slice(saved.length + 1) : null)
export const withAddedOutcome = (saved: string, added: string): string => (added.trim() ? `${saved} ${added.trimStart()}` : saved)

/** The medicines saved once the campaign has ended: every saved one with its dose, and those added; null when one is gone or changed. */
function medicinesOnceEnded(held: readonly OutreachMedicineGiven[], mine: readonly OutreachMedicineGiven[]): OutreachMedicineGiven[] | null {
  const same = (a: string | null | undefined, b: string | null | undefined) => squeeze(a ?? '') === squeeze(b ?? '')
  const rows = held.map(row => ({ row, listed: false }))
  const find = (wanted: OutreachMedicineGiven, dose: string | null | undefined) => rows.find(({ row, listed }) => !listed && same(row.name, wanted.name) && same(row.dose, dose))
  // The same name and dose first, so a dose is never filled into one that is listed as it was.
  const others = mine.filter(wanted => {
    const found = find(wanted, wanted.dose)
    if (found) found.listed = true
    return !found
  })
  const added: OutreachMedicineGiven[] = []
  for (const wanted of others) {
    const withoutDose = find(wanted, null)
    if (withoutDose) { withoutDose.row = { ...withoutDose.row, dose: wanted.dose }; withoutDose.listed = true }
    else added.push(wanted)
  }
  return rows.every(({ listed }) => listed) ? [...rows.map(({ row }) => row), ...added] : null
}

/**
 * What of these health checks may still be saved over what Health ID holds once the campaign has ended (contract 48.9), for
 * someone without outreach.campaign.write: each group of fields saved together that changes a saved value goes back to what
 * is held, whole, and so do the medicines when a saved one is gone or changed (a corrected medicine is never sent as one
 * more). The rest (first values, a result over "not done", follow-up) stays as typed. `refused`: fields Health ID has
 * refused already, back too. `back`: every field put back, so not saved.
 */
export function allowedOnceEnded(held: OutreachScreeningInput | null, mine: OutreachScreeningInput, refused: Iterable<string> = []):
  { input: OutreachScreeningInput; back: (keyof OutreachScreeningInput)[] } {
  const no = new Set<string>(refused)
  const result: Record<string, unknown> = { ...mine }
  const back = new Set<keyof OutreachScreeningInput>()
  const done = new Set<string>()
  for (const key of SCREENING_KEYS) {
    if (done.has(key) || (ADDED_SINCE_0118.has(key) && mine[key] === undefined)) continue
    const group = groupOf(key)
    for (const member of group) done.add(member)
    if (key === 'medicinesGiven') {
      const kept = held?.medicinesGiven ?? []
      const medicines = no.has(key) ? null : medicinesOnceEnded(kept, mine.medicinesGiven ?? [])
      if (!medicines) back.add(key)
      const now = medicines ?? kept
      result[key] = now.length ? now.map(({ name, dose }) => ({ name, dose: dose ?? null })) : null
      continue
    }
    if (key === 'outcome' && !no.has(key)) {
      const saved = outcomeText(outcomeParts(held?.outcome))
      const text = outcomeText(outcomeOnceEnded(outcomeParts(held?.outcome), outcomeParts(mine.outcome)))
      // Nothing added: as it is written there, letter for letter.
      const asTyped = !squeeze(held?.outcome ?? '') || (text === outcomeText(outcomeParts(mine.outcome)) && outcomeMayBecome(held?.outcome, mine.outcome))
      result[key] = asTyped ? mine.outcome ?? null : text !== saved && outcomeMayBecome(held?.outcome, text) ? text : held?.outcome ?? null
      if (outcomeText(outcomeParts(result[key] as string | null)) !== outcomeText(outcomeParts(mine.outcome))) back.add(key)
      continue
    }
    if (group.every(member => !no.has(member) && (mine[member] === undefined && ADDED_SINCE_0118.has(member) || mayBecome(member, held?.[member], mine[member])))) continue
    for (const member of group) {
      if (ADDED_SINCE_0118.has(member) && mine[member] === undefined) continue
      result[member] = held?.[member] ?? null
      back.add(member)
    }
  }
  return { input: result as unknown as OutreachScreeningInput, back: [...back] }
}

/** The groups whose changes by two people are left to the one Health ID holds once the campaign has ended: follow-up, which could be overwritten. */
export function followUpAmong(fields: readonly string[]): string[] {
  return fields.filter(field => FOLLOW_UP_ANSWERS.has(field) || FOLLOW_UP_TEXTS.has(field))
}

/**
 * The fields of the form that are read only over these saved checks once the campaign has ended. What is not here can be
 * filled in; a "not done", a "no" and a follow-up text can still change, but not be emptied (formOnceEnded). The blood group
 * and "Outcome or advice" are one text: each is open while anything more is allowed in it beside the other as it is in `now`.
 */
export function lockedOnceEnded(saved: ScreeningForm, now: ScreeningForm = saved): ReadonlySet<string> {
  const locked = new Set<string>()
  const has = (key: Exclude<keyof ScreeningForm, 'medicines'>) => meant(saved, key) !== SAYS_NOTHING
  for (const group of FORM_GROUPS) {
    for (const key of group) {
      if (!has(key) || FOLLOW_UP_TEXTS.has(key) || (NOT_DONE_CHECKS.has(key) && saved[key] === 'not_done')
        || (FOLLOW_UP_ANSWERS.has(key) && saved[key] === 'no')) continue
      locked.add(key)
    }
  }
  // A meter's LO or HI over a saved reading, or a reading over a saved LO or HI, changes what is saved.
  for (const [reading, limit] of [['glucoseValue', 'glucoseMeterLimit'], ['cholesterolValue', 'cholesterolMeterLimit'], ['haemoglobinGDl', 'haemoglobinMeterLimit']] as const) {
    if (has(reading)) locked.add(limit)
    if (has(limit)) locked.add(reading)
  }
  const may = (next: OutcomeParts) => outcomeMayBecome(outcomeText(saved), outcomeText(next))
  for (const [key, open] of [['outcome', may({ bloodGroup: now.bloodGroup, outcome: `${saved.outcome} x` })],
    ['bloodGroup', BLOOD_GROUPS.some(bloodGroup => bloodGroup !== saved.bloodGroup && may({ bloodGroup, outcome: now.outcome }))]] as const) {
    if (open) locked.delete(key)
    else locked.add(key)
  }
  return locked
}

/**
 * The form once the campaign has ended: what was typed where nothing is saved (and in follow-up), and the saved checks as
 * they are everywhere else, group by group (allowedOnceEnded's rule, on the form as typed, unfinished parts too).
 */
export function formOnceEnded(saved: ScreeningForm, typed: ScreeningForm): ScreeningForm {
  const locked = lockedOnceEnded(saved)
  const next: Record<string, unknown> = { ...typed }
  Object.assign(next, outcomeOnceEnded(saved, typed))
  for (const group of FORM_GROUPS) {
    if (group.includes('bloodGroup') || group.includes('outcome')) continue
    const kept = group.every(key => meant(saved, key) === meant(typed, key)
      || (!locked.has(key) && (meant(saved, key) === SAYS_NOTHING || meant(typed, key) !== SAYS_NOTHING)))
    if (!kept) for (const key of group) next[key] = saved[key]
  }
  const medicines = medicinesOnceEnded(saved.medicines, typed.medicines.filter(row => squeeze(row.name) || squeeze(row.dose)))
  if (!medicines) next.medicines = saved.medicines
  else {
    // The saved rows first, with their own keys (a dose filled in shows in them), then the rows added, half typed ones too.
    const rows = medicines.slice(0, saved.medicines.length).map((row, index) => ({ ...saved.medicines[index]!, dose: row.dose ?? '' }))
    const added = medicines.slice(saved.medicines.length)
    next.medicines = [...rows, ...typed.medicines.filter(row => added.includes(row) || (!squeeze(row.name) && !squeeze(row.dose)))]
  }
  return next as unknown as ScreeningForm
}

/** The readings typed that are not what is saved, each with its label: what the campaign's end kept from being saved. */
export function readingsNotSaved(typed: ScreeningForm | KeptScreeningForm, saved: ScreeningForm): Array<{ readonly label: string; readonly value: string }> {
  // "64.0" and "64" are one reading, and a medicine is the same whatever its number in the list.
  const said = (row: { readonly label: string; readonly value: string }) => `${row.label.replace(/ \d+$/, '')}: ${squeeze(row.value)
    .replace(/\d+[.,]\d+/g, number => String(Number(number.replace(',', '.'))))}`
  const held = new Set(readingsOf(keptForm(saved)).map(said))
  return readingsOf({ ...typed, medicines: typed.medicines.map(({ name, dose }) => ({ name, dose })) }).filter(row => !held.has(said(row)))
}

/**
 * The form once the campaign has ended, with checks typed on `before` put on what is saved now: only what may still be saved.
 * Follow-up someone else recorded otherwise since stays theirs: it could go over what they put right. So do the medicines,
 * where a corrected one would stand beside theirs (medicinesBothChanged).
 */
export function allowedOnForm(saved: ScreeningForm, typed: ScreeningForm, before: ScreeningForm): ScreeningForm {
  const both = new Set<string>(bothChanged(saved, typed, before))
  const theirs = ([['seenByClinician', 'clinicianName'], ['referred', 'referredTo']] as const).filter(group => group.some(key => both.has(key))).flat()
  return formOnceEnded(saved, { ...mergeOnto(saved, typed, before).form, ...Object.fromEntries(theirs.map(key => [key, saved[key]])),
    ...(medicinesBothChanged(saved.medicines, typed.medicines, before.medicines) ? { medicines: saved.medicines } : {}) })
}

/** Health checks as kept on this device: what was typed on `base`, unfinished parts too (`form`), and what was sent of it. */
export interface TypedChecks { readonly input: OutreachScreeningInput; readonly base: OutreachScreeningInput | null; readonly form: KeptScreeningForm }
/** What was typed on `base` and not taken, as the campaign has ended: only to be told, never sent. */
export type NotTaken = Pick<TypedChecks, 'base' | 'form'>
/**
 * What this page tells as not taken (`here`), and what the phone tells of the same person (`kept`, of another page open on
 * them as well): both. Where both have the same field, the phone's.
 */
export function toldTogether(here: NotTaken | null | undefined, kept: NotTaken | null | undefined): NotTaken | undefined {
  if (!here || !kept) return here ?? kept ?? undefined
  return { base: here.base, form: keptForm(mergeOnto(formFromKept(here.form), formFromKept(kept.form), formOfInput(kept.base)).form) }
}
/**
 * What is left of health checks once the campaign's end refused some of them and the rest was saved: only what Health ID
 * doesn't hold (the refused values, and any unfinished part), on what it holds now (`held`). So what was saved is never
 * kept, and never comes back over what someone puts right later. `earlier`: what was refused before these were typed, told with it.
 */
export function notHeldOf(held: OutreachScreening | null, typed: TypedChecks | null, earlier?: NotTaken): TypedChecks {
  const now = held ? screeningInputOf(held) : null
  const saved = formOfInput(now)
  const before = earlier ? mergeOnto(saved, formFromKept(earlier.form), formOfInput(earlier.base)).form : saved
  let all = before
  if (typed) {
    const { input, base, form } = typed
    // By what was sent, on what it was sent on: a field it left out stays as it was.
    const sent = mergeOnto(saved, formOfInput({ ...base, ...input }), formOfInput(base)).form
    all = mergeOnto(before, { ...sent, ...unfinishedOf(formFromKept(form), sent, formOfInput(base)) }, saved).form
  }
  const offers = OUTREACH_SCREENING_NEW_FIELDS.filter(field => (typed && field in typed.input) || (now !== null && field in now))
  return { base: now, input: checkScreening(all, offers).input, form: keptForm(all) }
}
/** The unfinished parts of a form typed on `before` (a reading without its unit, one blood pressure number), as typed, to put on `now`. */
export function unfinishedOf(typed: ScreeningForm, now: ScreeningForm, before: ScreeningForm): Partial<ScreeningForm> {
  const parts: Record<string, unknown> = {}
  for (const field of Object.keys(checkScreening(typed, OUTREACH_SCREENING_NEW_FIELDS).errors).flatMap(skippedFields)) {
    if (field === 'medicinesGiven') parts.medicines = mergeMedicines(now.medicines, typed.medicines, before.medicines)
    else parts[field] = typed[field]
  }
  return parts
}

/**
 * A kept form with all its save held. An earlier version of the site put someone else's checks into `input` alone when the
 * answer never came, so theirs would look emptied by this volunteer. What they empty is never in `input`, and what they
 * leave unfinished isn't empty in the form. The medicines are those of the save, unless a row was left unfinished.
 */
export function wholeForm(kept: KeptScreeningForm, input: OutreachScreeningInput): KeptScreeningForm {
  const form = formFromKept(kept), sent = formOfInput(input), none = screeningForm(null)
  // As their own save would read back: a blood group typed at the start of "Outcome or advice" is in the form already.
  const own = formOfInput(checkScreening(form, OUTREACH_SCREENING_NEW_FIELDS).input)
  const whole = { ...form } as Record<keyof ScreeningForm, unknown>
  for (const group of FORM_GROUPS) {
    if ([form, own].every(one => group.every(key => meant(one, key) === meant(none, key)))) for (const key of group) whole[key] = sent[key] || form[key]
  }
  if (!unfinishedIn(kept).has('medicinesGiven')) whole.medicines = sent.medicines
  return keptForm(whole as unknown as ScreeningForm)
}

/** What one save of health checks held, and what it was typed on. */
export interface SentChecks { readonly input: OutreachScreeningInput; readonly base: OutreachScreeningInput | null }

/** The fields of a kept form left unfinished: its save left them as they were (withUnfinishedLeftOut), neither changed nor emptied. */
function unfinishedIn(form: KeptScreeningForm): ReadonlySet<keyof OutreachScreeningInput> {
  const { input, errors } = checkScreening(formFromKept(form), OUTREACH_SCREENING_NEW_FIELDS)
  return new Set(withUnfinishedLeftOut(input, errors, null).left)
}

/**
 * What this volunteer knew was recorded, for putting their save on top of what Health ID holds (rebaseInput): what it was
 * typed on, but where Health ID holds a value they saved themselves earlier (`sent`: saves whose answer never came), that
 * one. So a reading of their own that arrived after all can still be corrected or emptied, never taken for someone else's.
 * One left unfinished stays as Health ID holds it.
 */
export function knownBefore(held: OutreachScreeningInput, { base, form }: Pick<TypedChecks, 'base' | 'form'>, sent: readonly SentChecks[]): OutreachScreeningInput {
  const unfinished = unfinishedIn(form)
  const side = (input: OutreachScreeningInput | null, group: readonly (keyof OutreachScreeningInput)[]) => JSON.stringify(group.map(member => input?.[member] ?? null))
  const known = Object.fromEntries(SCREENING_KEYS.map(key => [key, base?.[key] ?? null])) as Record<string, unknown>
  for (const key of SCREENING_KEYS) {
    const group = groupOf(key)
    if (key === 'medicinesGiven' || group[0] !== key || group.some(member => unfinished.has(member))) continue
    const now = side(held, group)
    if (sent.some(save => group.some(member => member in save.input) && side(save.input, group) === now && side(save.base, group) !== now)) {
      for (const member of group) known[member] = held[member] ?? null
    }
  }
  if (unfinished.has('medicinesGiven')) return known as unknown as OutreachScreeningInput
  // Medicines one by one: one they added that is there now they know of; one they removed that is gone they know is gone.
  const has = (input: OutreachScreeningInput | null, id: string) => (input?.medicinesGiven ?? []).some(row => medicineKey(row) === id)
  const kept = (base?.medicinesGiven ?? []).filter(row => has(held, medicineKey(row)) || !sent.some(save => has(save.base, medicineKey(row)) && !has(save.input, medicineKey(row))))
  const added = (held.medicinesGiven ?? []).filter(row => !has(base, medicineKey(row)) && sent.some(save => has(save.input, medicineKey(row)) && !has(save.base, medicineKey(row))))
  known.medicinesGiven = kept.length + added.length ? [...kept, ...added] : null
  return known as unknown as OutreachScreeningInput
}

/*
 * What a refusal of health checks says, on the page and on checks kept on this device that Health ID refused once sent
 * (offlineQueue.ts): fixed page text only, never a value sent back.
 */
export const SCREENING_REDACTED = 'This person’s details were deleted, so health checks can’t be saved for them.'
export const SCREENING_NOT_FOUND = 'This registration can’t be found. It may have been deleted. Go back to the list.'
export const SCREENING_INCOMPLETE = 'Some health checks are incomplete. Blood pressure needs both numbers, a blood sugar or cholesterol reading needs its unit, and a meter’s LO or HI goes without a reading.'
export const SCREENING_INVALID = 'Health ID couldn’t accept these health checks. Check the values and try again.'
export const SCREENING_OUT_OF_RANGE = 'A value is outside what Health ID accepts. Check the numbers and try again.'
/** A sensitive test switched off while the page was open (OUTREACH_SENSITIVE_TEST_OFF, 0171). */
export const SENSITIVE_TEST_OFF = 'One of these tests has been switched off, so the results weren’t saved. Record them on paper and ask your clinical lead.'
export const SCREENING_NOT_ALLOWED = 'Health ID didn’t let you save health checks for this person. Ask your organiser.'
/*
 * Once an outreach campaign has ended (closed, or past its end), saved results stay as they are for everyone without
 * outreach.campaign.write (contract 48.9; the clinical lead's words, 30 December 2026). Fixed words for this answer, in the
 * health checks and in the sensitive tests: never "Check the values and try again", since sending again can't help.
 */
export const CAMPAIGN_ENDED_CODE = 'OUTREACH_CAMPAIGN_ENDED'
export const CAMPAIGN_ENDED_REFUSED = 'This campaign has ended, so the saved result was not changed. What you typed is still on this phone. Tell your organiser today.'
/** The same, where what was typed is on the page only, not kept on the phone. */
export const CAMPAIGN_ENDED_REFUSED_PAGE = 'This campaign has ended, so the saved result was not changed. Tell your organiser today.'
/** Over what was typed and refused so, read only: to be told to the organiser. */
export const TYPED_NOT_SAVED = 'What you typed, not saved'
export const REMOVE_TYPED_ASK = 'Tell your organiser first, or write it down. Once removed, it can’t be shown again.'
/** Under a saved "Outcome or advice", in the box that adds to it once the campaign has ended. */
export const OUTCOME_ADD_HINT = 'What is saved stays as it is. What you type here is added after it.'
/** Above saved results that can't be changed any more. */
export const CAMPAIGN_ENDED_READ_ONLY = 'This campaign has ended. Saved results can’t be changed here. You can still record counselling and referral. If a result is wrong, tell your organiser today.'
/** A refusal naming one field. */
export function outOfRangeText(field: Exclude<keyof OutreachScreeningInput, 'medicinesGiven'>): string {
  return `${FIELD_LABELS[field]} is outside what Health ID accepts. Check it and try again.`
}
/** How health checks kept on this device are shown, by their state: their badge, as the registrations' are. */
export const CHECKS_BADGE: Readonly<Record<'waiting' | 'clash' | 'refused', { readonly label: string; readonly tone: 'warn' | 'danger' }>> = {
  waiting: { label: 'Waiting to send', tone: 'warn' },
  clash: { label: 'Needs checking', tone: 'warn' },
  refused: { label: 'Not accepted', tone: 'danger' },
}
/**
 * The readings of health checks kept on this device, as typed (unfinished parts too), each with its label in the form's
 * words: to read them off the screen and write them down, where they can't be sent. Nothing not recorded is listed.
 */
export function readingsOf(kept: KeptScreeningForm | null | undefined): Array<{ readonly label: string; readonly value: string }> {
  const form = formFromKept(kept)
  const rows: Array<{ label: string; value: string }> = []
  const add = (label: string, value: string) => { if (value.trim()) rows.push({ label, value: value.trim() }) }
  const word = (choices: ReadonlyArray<{ readonly value: string; readonly label: string }>, value: string) =>
    choices.find(choice => choice.value === value)?.label ?? value
  const with_ = (value: string, unit: string) => (value.trim() ? `${value.trim()} ${unit}` : '')
  add('Blood pressure', form.bpSystolic.trim() || form.bpDiastolic.trim() ? `${form.bpSystolic.trim() || '?'}/${form.bpDiastolic.trim() || '?'} mmHg` : '')
  add(FIELD_LABELS.pulseBpm, with_(form.pulseBpm, 'beats a minute'))
  add(FIELD_LABELS.respiratoryRate, with_(form.respiratoryRate, 'breaths a minute'))
  add('Oxygen level', with_(form.spo2Percent, '%'))
  add(FIELD_LABELS.temperatureC, with_(form.temperatureC, '°C'))
  add(FIELD_LABELS.weightKg, with_(form.weightKg, 'kg'))
  add(FIELD_LABELS.heightCm, with_(form.heightCm, 'cm'))
  const meter = (limit: '' | OutreachMeterLimit) => (limit === 'below' ? 'LO (below the meter’s range)' : limit === 'above' ? 'HI (above the meter’s range)' : '')
  // A unit only beside a reading: it says nothing alone or beside a meter's LO or HI.
  add('Blood sugar', form.glucoseValue.trim() || form.glucoseMeterLimit
    ? [form.glucoseValue.trim() ? `${form.glucoseValue.trim()} ${form.glucoseUnit}`.trim() : meter(form.glucoseMeterLimit),
      form.glucoseTiming ? word(GLUCOSE_TIMINGS, form.glucoseTiming).toLowerCase() : ''].filter(Boolean).join(' ') : '')
  add('Cholesterol', form.cholesterolValue.trim() ? `${form.cholesterolValue.trim()} ${form.cholesterolUnit}`.trim() : meter(form.cholesterolMeterLimit))
  add('Haemoglobin', form.haemoglobinGDl.trim() ? with_(form.haemoglobinGDl, 'g/dL') : meter(form.haemoglobinMeterLimit))
  add('PCV', with_(form.pcvPercent, '%'))
  add(FIELD_LABELS.urineProtein, form.urineProtein ? word(URINE_DIPSTICK, form.urineProtein) : '')
  add(FIELD_LABELS.urineGlucose, form.urineGlucose ? word(URINE_DIPSTICK, form.urineGlucose) : '')
  add(FIELD_LABELS.malariaRdt, form.malariaRdt ? word(MALARIA, form.malariaRdt) : '')
  add('Blood group', form.bloodGroup)
  add(FIELD_LABELS.hearingLeft, form.hearingLeft ? word(HEARING, form.hearingLeft) : '')
  add(FIELD_LABELS.hearingRight, form.hearingRight ? word(HEARING, form.hearingRight) : '')
  add(FIELD_LABELS.mainComplaint, form.mainComplaint)
  add(FIELD_LABELS.seenByClinician, form.seenByClinician === 'yes' ? (form.clinicianName.trim() ? `Yes, ${form.clinicianName.trim()}` : 'Yes')
    : form.seenByClinician === 'no' ? 'No' : '')
  add(FIELD_LABELS.outcome, form.outcome)
  form.medicines.forEach((row, index) => add(`Medicine ${index + 1}`, [row.name.trim(), row.dose.trim()].filter(Boolean).join(', ')))
  add(FIELD_LABELS.referred, form.referred === 'yes' ? (form.referredTo.trim() ? `Yes, to ${form.referredTo.trim()}` : 'Yes')
    : form.referred === 'no' ? 'No' : '')
  return rows
}

/** One medicine as it is said: "Paracetamol, 500 mg twice a day". */
export function medicineText(row: { readonly name: string; readonly dose?: string | null }): string {
  return [row.name.trim(), (row.dose ?? '').trim()].filter(Boolean).join(', ')
}

/** The groups of the Health checks form, as they are drawn (HealthChecks.tsx). */
export type ChecksGroup = 'vitals' | 'glucose' | 'cholesterol' | 'blood-count' | 'urine' | 'malaria' | 'blood-tests' | 'hearing' | 'consultation' | 'medicines' | 'referral'

const GROUP_FIELDS: Readonly<Record<Exclude<ChecksGroup, 'medicines'>, readonly Exclude<keyof ScreeningForm, 'medicines'>[]>> = {
  vitals: ['bpSystolic', 'bpDiastolic', 'pulseBpm', 'respiratoryRate', 'spo2Percent', 'temperatureC', 'weightKg', 'heightCm'],
  glucose: ['glucoseValue', 'glucoseUnit', 'glucoseTiming', 'glucoseMeterLimit'],
  cholesterol: ['cholesterolValue', 'cholesterolUnit', 'cholesterolMeterLimit'],
  'blood-count': ['haemoglobinGDl', 'haemoglobinMeterLimit', 'pcvPercent'],
  urine: ['urineProtein', 'urineGlucose'],
  malaria: ['malariaRdt'],
  'blood-tests': ['bloodGroup'],
  hearing: ['hearingLeft', 'hearingRight'],
  consultation: ['mainComplaint', 'seenByClinician', 'clinicianName', 'outcome'],
  referral: ['referred', 'referredTo'],
}
/** The group a field of the form (or a medicine's row) is in. */
export function groupOfField(field: string): ChecksGroup {
  if (field.startsWith('medicine')) return 'medicines'
  return (Object.keys(GROUP_FIELDS) as Exclude<ChecksGroup, 'medicines'>[]).find(group => (GROUP_FIELDS[group] as readonly string[]).includes(field)) ?? 'vitals'
}

/** The groups someone else changed: what `now` says in them that `before` didn't. */
export function changedGroups(before: ScreeningForm, now: ScreeningForm): ChecksGroup[] {
  const changed = (Object.keys(GROUP_FIELDS) as Exclude<ChecksGroup, 'medicines'>[]).filter(group => GROUP_FIELDS[group].some(key => meant(before, key) !== meant(now, key)))
  return sameField('medicines', before.medicines, now.medicines) ? changed : [...changed, 'medicines']
}

/** What a closed group's row says is filled in, each reading with its unit ("BP 124/78 mmHg · Pulse 72 a minute"); '' when nothing is. */
export function groupSummary(group: ChecksGroup, form: ScreeningForm): string {
  const word = (choices: ReadonlyArray<{ readonly value: string; readonly label: string }>, value: string) => choices.find(choice => choice.value === value)?.label ?? value
  const said = (value: string, before: string, after = '') => (value.trim() ? `${before}${value.trim()}${after}` : '')
  const meter = (limit: '' | OutreachMeterLimit) => (limit === 'below' ? 'LO on the meter' : limit === 'above' ? 'HI on the meter' : '')
  const reading = (value: string, unit: string, limit: '' | OutreachMeterLimit) => (value.trim() ? `${value.trim()} ${unit || '(no unit chosen)'}` : meter(limit))
  const parts: Readonly<Record<ChecksGroup, readonly string[]>> = {
    vitals: [
      form.bpSystolic.trim() || form.bpDiastolic.trim() ? `BP ${form.bpSystolic.trim() || '?'}/${form.bpDiastolic.trim() || '?'} mmHg` : '',
      said(form.pulseBpm, 'Pulse ', ' a minute'), said(form.respiratoryRate, 'Breathing ', ' a minute'), said(form.spo2Percent, 'Oxygen ', ' %'), said(form.temperatureC, '', ' °C'),
      said(form.weightKg, '', ' kg'), said(form.heightCm, '', ' cm'),
    ],
    // Fasting or random says nothing without a reading, and is not saved without one: the row is still not done.
    glucose: [reading(form.glucoseValue, form.glucoseUnit, form.glucoseMeterLimit),
      form.glucoseTiming && (form.glucoseValue.trim() || form.glucoseMeterLimit) ? word(GLUCOSE_TIMINGS, form.glucoseTiming) : ''],
    cholesterol: [reading(form.cholesterolValue, form.cholesterolUnit, form.cholesterolMeterLimit)],
    'blood-count': [said(reading(form.haemoglobinGDl, 'g/dL', form.haemoglobinMeterLimit), 'Haemoglobin '), said(form.pcvPercent, 'PCV ', ' %')],
    urine: [form.urineProtein ? `Protein ${word(URINE_DIPSTICK, form.urineProtein)}` : '', form.urineGlucose ? `Glucose ${word(URINE_DIPSTICK, form.urineGlucose)}` : ''],
    malaria: [form.malariaRdt ? word(MALARIA, form.malariaRdt) : ''],
    'blood-tests': [form.bloodGroup],
    hearing: [form.hearingLeft ? `Left ear: ${word(HEARING, form.hearingLeft)}` : '', form.hearingRight ? `Right ear: ${word(HEARING, form.hearingRight)}` : ''],
    consultation: [
      form.mainComplaint.trim(),
      form.seenByClinician === 'yes' ? (form.clinicianName.trim() ? `Seen by ${form.clinicianName.trim()}` : 'Seen by a clinician')
        : form.seenByClinician === 'no' ? 'Not seen by a clinician' : '',
      form.outcome.trim(),
    ],
    medicines: form.medicines.map(medicineText),
    referral: [form.referred === 'yes' ? (form.referredTo.trim() ? `Referred to ${form.referredTo.trim()}` : 'Referred') : form.referred === 'no' ? 'Not referred' : ''],
  }
  return parts[group].filter(Boolean).join(' · ')
}

/** Health checks kept on this device for a registration that is no longer on it (deleted, or past its 14 days). */
export const CHECKS_ORPHANED = 'The registration these health checks belong to is no longer on this device.'

/** The page's field a refusal's detail names (422 OUTREACH_SCREENING_OUT_OF_RANGE), when it names one. */
export function fieldNamedIn(detail: string | null): Exclude<keyof OutreachScreeningInput, 'medicinesGiven'> | null {
  if (!detail) return null
  const names = Object.keys(FIELD_LABELS) as Exclude<keyof OutreachScreeningInput, 'medicinesGiven'>[]
  // Longest first, so that "referredTo" is not read as "referred".
  return [...names].sort((a, b) => b.length - a.length).find(name => new RegExp(`\\b${name}\\b`).test(detail)) ?? null
}

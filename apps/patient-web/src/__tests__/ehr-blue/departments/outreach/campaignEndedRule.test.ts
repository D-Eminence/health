import { describe, expect, it } from 'vitest'
import {
  allowedOnceEnded, checkScreening, formOfInput, formOnceEnded, keptForm, lockedOnceEnded, mergeOnto, notHeldOf, OUTREACH_SCREENING_NEW_FIELDS, outcomeMayBecome, readingsNotSaved, screeningInputOf, type ScreeningForm,
} from '../../../../ehr-blue/departments/outreach/screening'
import type { OutreachScreening, OutreachScreeningInput } from '../../../../staff/api'
import { outcomeAccepted } from './endedOutcome'

/*
 * The page's rule for a campaign that has ended against outreach-api's (contract 48.9), which this file repeats on its own
 * from the contract, over many made-up records: the page never sends what is refused, never holds back what is accepted, and
 * never leaves on the form what would be refused at the next save.
 */
type Values = Record<string, unknown>
const NEW: ReadonlySet<string> = new Set(OUTREACH_SCREENING_NEW_FIELDS)
const NOT_DONE: ReadonlySet<string> = new Set(['malariaRdt', 'hearingLeft', 'hearingRight', 'urineProtein', 'urineGlucose'])
const tidy = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') || null : value ?? null)

/** The fields outreach-api refuses of `sent` over `stored`. */
function refusedByRule(stored: Values, sent: Values): string[] {
  const refused: string[] = []
  for (const key of Object.keys(stored).filter(name => name !== 'medicinesGiven')) {
    const before = tidy(stored[key])
    const after = sent[key] === undefined && NEW.has(key) ? before : tidy(sent[key])
    if (before === null || before === after) continue
    if (NOT_DONE.has(key) && before === 'not_done' && after !== null) continue
    if (key === 'outcome' && after !== null && outcomeAccepted(before as string, after as string)) continue
    if (['seenByClinician', 'referred'].includes(key) && after === true) continue
    if (['clinicianName', 'referredTo'].includes(key) && after !== null) continue
    refused.push(key)
  }
  type Row = { name: string; dose: string | null; listed?: boolean }
  const kept = ((stored.medicinesGiven ?? []) as Row[]).map(row => ({ ...row, listed: false }))
  const list = (row: Row, dose: string | null) => { const found = kept.find(one => !one.listed && one.name === row.name && one.dose === dose); if (found) found.listed = true; return found !== undefined }
  for (const row of ((sent.medicinesGiven ?? []) as Row[]).filter(one => !list(one, one.dose))) list(row, null)
  return kept.every(({ listed }) => listed) ? refused : [...refused, 'medicinesGiven']
}

let seed = 7
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
const one = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!
/** A made-up record, about half of it filled in. */
function record(): ScreeningForm {
  const some = (values: readonly string[]) => (random() < 0.45 ? one(values) : '')
  const pressure = random() < 0.45
  const sugar = random() < 0.45
  const limit = sugar && random() < 0.3 ? one(['below', 'above']) : ''
  const seen = some(['yes', 'no'])
  const referred = some(['yes', 'no'])
  return { ...formOfInput(null),
    bpSystolic: pressure ? one(['120', '200']) : '', bpDiastolic: pressure ? one(['80', '110']) : '',
    pulseBpm: some(['80', '90']), temperatureC: some(['37', '37.0', '38.2']), weightKg: some(['64', '46', '64.0']), heightCm: some(['160', '170']), spo2Percent: some(['97', '88']),
    glucoseMeterLimit: limit, glucoseValue: sugar && !limit ? one(['5.5', '6.1']) : '', glucoseUnit: sugar ? 'mmol/L' : '', glucoseTiming: sugar && random() < 0.5 ? one(['fasting', 'random']) : '',
    malariaRdt: some(['positive', 'negative', 'not_done']), hearingLeft: some(['pass', 'refer', 'not_done']), hearingRight: some(['pass', 'refer', 'not_done']),
    urineProtein: some(['negative', 'plus2', 'not_done']), urineGlucose: some(['negative', 'not_done']),
    mainComplaint: some(['headache', 'cough']), outcome: some(['Rest', 'To hospital', 'Group O+', 'Rest To hospital', 'Rest. To hospital', 'Genotype: AS. Rest', 'Genotype: AS. Rest; to hospital', 'Genotype: AA.', 'Rest Blood type A']), bloodGroup: some(['O+', 'A−', 'Not known']),
    seenByClinician: seen, clinicianName: seen === 'yes' ? some(['Demo Clinician One', 'Demo Clinician Two']) : '', referred, referredTo: referred === 'yes' ? some(['Demo Clinic A', 'Demo Clinic B']) : '',
    medicines: Array.from({ length: Math.floor(random() * 3) }, (_, index) => ({ key: `made-${seed}-${index}`, name: one(['Demo Tablet A', 'Demo Tablet B']), dose: one(['', '500 mg']) })),
  } as ScreeningForm
}
const TOGETHER: readonly (readonly (keyof ScreeningForm)[])[] = [['bpSystolic', 'bpDiastolic'], ['glucoseValue', 'glucoseUnit', 'glucoseTiming', 'glucoseMeterLimit'], ['seenByClinician', 'clinicianName'],
  ['referred', 'referredTo'], ['pulseBpm'], ['weightKg'], ['heightCm'], ['temperatureC'], ['spo2Percent'], ['malariaRdt'], ['hearingLeft'], ['hearingRight'], ['urineProtein'], ['urineGlucose'], ['mainComplaint'],
  ['outcome'], ['bloodGroup'], ['medicines']]
const groupOf = (key: string) => TOGETHER.findIndex(group => (group as readonly string[]).includes(key === 'medicinesGiven' ? 'medicines' : key))
const read = (input: OutreachScreeningInput) => screeningInputOf({ ...input, version: 1 } as OutreachScreening) as unknown as Values

describe('the page’s rule and outreach-api’s, once a campaign has ended', () => {
  it('say the same of every two texts made of these parts', () => {
    const parts = ['Genotype: AS.', 'Genotype: AA.', 'Blood group: O+.', 'Blood group: A−.', 'Blood group: Not known.', 'Blood group: O-.', 'Blood group O+', 'Rest', 'rest', 'To hospital', '.', ',', ';', 'x']
    const texts: string[] = ['']
    for (let round = 0; round < 700; round += 1) texts.push(Array.from({ length: 1 + Math.floor(random() * 4) }, () => one(parts)).reduce((text, part) => text + one([' ', ' ', '', '. ', '  ']) + part))
    const wrong: string[] = []
    for (const saved of texts) for (const sent of [...texts, ...parts.flatMap(part => [`${saved} ${part}`, `${saved}. ${part}`, `${part} ${saved}`])]) {
      const [before, after] = [(tidy(saved) ?? '') as string, (tidy(sent) ?? '') as string]
      if (outcomeMayBecome(saved, sent) !== (!before || (after !== '' && outcomeAccepted(before, after)))) wrong.push(`${saved} → ${sent}`)
    }
    expect(wrong).toEqual([])
  })

  it('say the same over made-up records', () => {
    const wrong = new Map<string, unknown>()
    for (let round = 0; round < 6000; round += 1) {
      const saved = checkScreening(record(), OUTREACH_SCREENING_NEW_FIELDS).input
      const stored = read(saved)
      const base = formOfInput(saved)
      const change = record()
      const typed = { ...base } as Record<string, unknown>
      for (const group of TOGETHER) if (random() < 0.4) for (const key of group) typed[key] = change[key]
      const mine = checkScreening(typed as unknown as ScreeningForm, OUTREACH_SCREENING_NEW_FIELDS).input
      const { input, back } = allowedOnceEnded(saved, mine)
      const refused = refusedByRule(stored, input as unknown as Values)
      if (refused.length) wrong.set(`sent and refused: ${refused.join()}`, { stored, mine, input })
      const really = new Set(refusedByRule(stored, mine as unknown as Values).map(groupOf))
      for (const key of back) if (!really.has(groupOf(key))) wrong.set(`accepted, and held back: ${key}`, { stored, mine })
      const after = formOfInput(input)
      // What was typed and not saved is all of it told, and nothing else (the same medicine typed twice, once).
      const told = notHeldOf({ ...input, version: 2 } as OutreachScreening, { input: mine, base: saved, form: keptForm(formOfInput(mine)) })
      const [expected, listed] = [formOfInput(mine), told.form].map(form => [...new Set(readingsNotSaved(form, after).map(({ label, value }) => `${label.replace(/ \d$/, '')} ${value}`))])
      if (JSON.stringify(expected) !== JSON.stringify(listed)) wrong.set('typed and not saved, told otherwise', { expected, listed })
      const shown = checkScreening(formOnceEnded(after, mergeOnto(after, typed as unknown as ScreeningForm, base).form), OUTREACH_SCREENING_NEW_FIELDS).input
      // What the form leaves open of these two can be added to, and what it locks can't.
      const [open, locked] = [formOfInput(saved), lockedOnceEnded(formOfInput(saved))]
      for (const [key, value] of [['outcome', `${open.outcome} more`], ['bloodGroup', 'B+']] as const) {
        const added = checkScreening({ ...open, [key]: value } as ScreeningForm, OUTREACH_SCREENING_NEW_FIELDS).input
        if (refusedByRule(stored, added as unknown as Values).length > 0 !== locked.has(key)) wrong.set(`${key} ${locked.has(key) ? 'locked, though it could be added to' : 'open, and refused'}`, { stored })
      }
      const next = refusedByRule(read(input), shown as unknown as Values)
      if (next.length) wrong.set(`left on the form, and refused: ${next.join()}`, { input, shown })
    }
    expect([...wrong]).toEqual([])
  })
})

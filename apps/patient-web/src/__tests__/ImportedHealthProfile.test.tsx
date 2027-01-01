import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { parseImportedHealthProfile } from '../importedRecords'
import { saysNoAllergy } from '../oldTextsThatSayNone'
import { allergiesOnFront, mayReadAsNone } from '../profileParity'
import { ProfilePage } from '../routes/Portal'
import { json, openSection, problem, profile, renderPortal, sectionToggle, type Handler } from './portalHarness'

const novu = vi.hoisted(() => ({ on: true }))
vi.mock('../backendContract', () => ({ usesNovuBackend: () => novu.on }))
afterEach(() => { novu.on = true })

/**
 * A migrated patient's hid-1.0 health details: Novu's GET ehr/me/records carries them as importedHealthProfile
 * (hid-system patient-records.service.ts read, imported-records.query.ts readImportedHealthProfile), null for anyone
 * else. The profile shows them read-only, as "From your old Health ID account" (once "From your hid-1.0 account"), only when there is something to show.
 */
const HEALTH = {
  content: {
    blood_group: 'O+', genotype: 'AS', allergies: 'Penicillin\nShellfish', chronic_conditions: '  ',
    current_medications: 'Amlodipine 5mg daily', medical_notes: null,
  },
  updatedAt: '2025-11-03T09:00:00Z',
}
const records = (importedHealthProfile: unknown) => ({ encounters: [], notes: [], importedRecords: [], importedHealthProfile, limit: 50 })
function gateway(recordsAnswer: () => Response): Handler {
  return (path, method) => {
    if (path === '/identity/me' && method === 'GET') return json(profile)
    if (path === '/ehr/me/records' && method === 'GET') return recordsAnswer()
    return problem(500, 'UNEXPECTED', `${method} ${path}`)
  }
}
const card = () => openSection('From your old Health ID account')

describe('your hid-1.0 health details, on the profile', () => {
  it('shows the details the patient kept, read-only, and only those with something in them', async () => {
    renderPortal(<ProfilePage />, gateway(() => json(records(HEALTH))))
    const shown = within(await card())
    const rows = shown.getAllByRole('term').map(term => [term.textContent, term.nextElementSibling?.textContent])
    expect(rows).toEqual([['Blood group', 'O+'], ['Genotype', 'AS'], ['Allergies', 'Penicillin\nShellfish'],
      ['Current medications', 'Amlodipine 5mg daily']])
    expect(shown.getByText(/^Last updated /).textContent).toMatch(/You can view this, but not change it\.$/)
    expect(shown.queryByRole('textbox')).toBeNull()
    // Its one button opens and closes it.
    expect(shown.getAllByRole('button')).toEqual([sectionToggle('From your old Health ID account')])
    // The bio-data is still first.
    expect(screen.getByRole('heading', { name: 'About you' })).toBeTruthy()
  })

  it('is not shown for a patient with no hid-1.0 details', async () => {
    renderPortal(<ProfilePage />, gateway(() => json(records(null))))
    expect(await screen.findByRole('heading', { name: 'About you' })).toBeTruthy()
    await screen.findAllByText('Ada Example')
    expect(screen.queryByRole('heading', { name: 'From your old Health ID account' })).toBeNull()
  })

  it('is not shown when the records cannot be read, and the profile stays', async () => {
    renderPortal(<ProfilePage />, gateway(() => problem(503, 'EHR_UNAVAILABLE', 'Records are unavailable.')))
    expect(await screen.findAllByText('Ada Example')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'From your old Health ID account' })).toBeNull()
    // Counting the alerts in the sections that are closed, too.
    expect(screen.queryByRole('alert', { hidden: true })).toBeNull()
  })

  it('reads no records from hid-system main, which sends no such details', async () => {
    novu.on = false
    const { sent } = renderPortal(<ProfilePage />, gateway(() => json(records(HEALTH))))
    expect(await screen.findAllByText('Ada Example')).toBeTruthy()
    expect(sent[0]?.path).toBe('/identity/me')
    expect(sent.some(request => request.path.startsWith('/ehr/'))).toBe(false)
    expect(screen.queryByRole('heading', { name: 'From your old Health ID account' })).toBeNull()
  })
})

describe('reading the hid-1.0 health details', () => {
  it('keeps only fields that say something, trimmed, and leaves out hid-1.0\'s default "Unknown" blood group', () => {
    expect(parseImportedHealthProfile({ content: { blood_group: 'Unknown', genotype: ' AA ', allergies: '  ', extra: 'x' }, updatedAt: '2025-01-01' }))
      .toEqual({ content: { genotype: 'AA' }, updatedAt: '2025-01-01' })
  })

  it('joins a field kept as a list of texts', () => {
    expect(parseImportedHealthProfile({ content: { allergies: [' Penicillin', 'Latex ', '', null], chronic_conditions: [], medical_notes: [''] } }))
      .toEqual({ content: { allergies: 'Penicillin, Latex' }, updatedAt: null })
  })

  it('shows any other form as it is written, as clinicians see it, so that nothing is dropped', () => {
    expect(parseImportedHealthProfile({ content: { allergies: ['Dust', { name: 'Penicillin' }, 7], genotype: 5, medical_notes: { note: 'Asthma' }, chronic_conditions: null } }))
      .toEqual({ content: { allergies: 'Dust, Penicillin, 7', genotype: '5', medical_notes: '{"note":"Asthma"}' }, updatedAt: null })
    expect(parseImportedHealthProfile({ content: { chronic_conditions: {}, current_medications: [[]] } })).toBeNull()
  })

  const allergies = (kept: unknown) => parseImportedHealthProfile({ content: { allergies: kept } })?.content.allergies ?? null

  it.each([
    [{ name: ' Penicillin ' }, 'Penicillin'], [[{ name: 'Penicillin' }, { name: 'Latex' }], 'Penicillin, Latex'], [[{ name: 'None' }], 'None'],
    // Left out only beside others: alone, a blank card would say that there is no allergy.
    [[{}, { name: ' \u200b' }, { name: null }, 'Latex'], 'Latex'], [{}, '{}'], [[{ name: '' }], '{"name":""}'], [[{}, null, {}], '{}, {}'],
  ])('names an allergy kept as an object by its name, where that is all it holds: %j', (kept, shown) => { expect(allergies(kept)).toBe(shown) })

  it.each([
    [{ drug: ['Penicillin'], food: 'None' }, '{"drug":["Penicillin"],"food":"None"}'], [[{ code: 91936005, reaction: 'None' }], '[{"code":91936005,"reaction":"None"}]'.slice(1, -1)],
    [{ Penicillin: 'rash' }, '{"Penicillin":"rash"}'], [{ Penicillin: true, note: 'severe' }, '{"Penicillin":true,"note":"severe"}'],
    [[{ name: 'Other', other: 'Latex' }], '{"name":"Other","other":"Latex"}'], [[{ substances: ['Penicillin', 'Latex'] }, 'Eggs'], '{"substances":["Penicillin","Latex"]}, Eggs'],
    [[{ name: '102' }, { name: '🥜' }, 'Latex'], '102, 🥜, Latex'], [[{ name: ['Penicillin'] }], '{"name":["Penicillin"]}'], [[{ name: 'None', reaction: '' }], '{"name":"None","reaction":""}'],
    [[{ Name: 'Penicillin' }], '{"Name":"Penicillin"}'], [['Eggs', ['Latex']], 'Eggs, ["Latex"]'],
  ])('shows every other object whole, as it is written: %j', (kept, shown) => { expect(allergies(kept)).toBe(shown) })

  it('loses no allergy and makes none of it a “none”, whatever form an old account kept them in', () => {
    let seed = 20261231
    const next = (below: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 2 ** 32 * below) }
    const TEXTS = ['Penicillin', 'none', 'None', 'No known allergies', 'no', 'Latex', 'eggs, milk', 'Cow’s milk', 'say "nuts"', 'two\nlines', 'Unknown', '', ' ', '\u200b', '-', '102', '🥜', 'Ìrẹsì', 'null']
    const KEYS = ['name', 'name', 'name', 'reaction', 'drug', 'food', 'Septrin', 'Name', '']
    const text = () => TEXTS[next(TEXTS.length)]!
    const value = (depth: number): unknown => {
      const kind = next(depth > 0 ? 8 : 5)
      if (kind < 3) return text()
      if (kind === 3) return [null, true, false, 0, 7][next(5)]
      if (kind === 4) return { name: text() }
      if (kind < 7) return Object.fromEntries(Array.from({ length: next(4) }, () => [KEYS[next(KEYS.length)]!, value(depth - 1)]))
      return Array.from({ length: next(4) }, () => value(depth - 1))
    }
    /** Every text kept, and what the keys say where they are more than a name alone. */
    const texts = (kept: unknown): string[] => typeof kept === 'string' ? [kept] : Array.isArray(kept) ? kept.flatMap(texts)
      : kept && typeof kept === 'object' ? [...(Object.keys(kept).join() === 'name' ? [] : Object.keys(kept)), ...Object.values(kept).flatMap(texts)] : []
    const letters = (one: string) => /\p{L}/u.test(one)
    let shownWhole = 0, none = 0
    for (let run = 0; run < 5_000; run += 1) {
      const kept = value(3), said = texts(kept).filter(letters), shown = allergies(kept)
      for (const one of said) expect([kept, shown], one).toEqual([kept, expect.stringMatching(new RegExp([one.trim(), JSON.stringify(one).slice(1, -1)].map(form => form.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('|'), 'u'))])
      const allSayNone = said.every(saysNoAllergy)
      if (shown === null || saysNoAllergy(shown)) { none += 1; expect([kept, shown, allSayNone]).toEqual([kept, shown, true]) }
      else shownWhole += 1
      // The front, too: what it prints of it is never a "none" unless that is all that was kept.
      const front = shown === null ? null : allergiesOnFront(shown)
      if (front && !allSayNone) expect([kept, front.first, saysNoAllergy(front.first) || mayReadAsNone(front.first)]).toEqual([kept, front.first, false])
      if (shown && /[{[]/.test(shown)) expect([kept, front]).toEqual([kept, null])
      if (front) expect([kept, front.first]).toEqual([kept, expect.not.stringMatching(/^(?:true|false)$/i)])
    }
    expect(Math.min(shownWhole, none)).toBeGreaterThan(500)
  })

  it('is null when there is nothing to show, or the answer cannot be read', () => {
    expect(parseImportedHealthProfile(null)).toBeNull()
    expect(parseImportedHealthProfile(undefined)).toBeNull()
    expect(parseImportedHealthProfile({ content: { blood_group: 'unknown', genotype: '' }, updatedAt: '2025-01-01' })).toBeNull()
    expect(parseImportedHealthProfile({ content: 'O+' })).toBeNull()
    expect(parseImportedHealthProfile([{ content: {} }])).toBeNull()
  })

  it('has no date when the answer gives none', () => {
    expect(parseImportedHealthProfile({ content: { genotype: 'SS' } })).toEqual({ content: { genotype: 'SS' }, updatedAt: null })
  })
})

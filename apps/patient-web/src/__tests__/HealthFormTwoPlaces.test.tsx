import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import type { PatientProfile } from '../api'
import type { HealthProfile } from '../profileParity'
import { ProfilePage } from '../routes/Portal'
import { json, openSection, press, problem, profile, renderPortal, shownText } from './portalHarness'

const novu = vi.hoisted(() => ({ on: true }))
vi.mock('../backendContract', () => ({ usesNovuBackend: () => novu.on }))
afterEach(() => { novu.on = true })

/**
 * "Health information" while a save is on its way, and where the same answers were saved in another place meanwhile (Lane
 * D's points 4 and 5 and the coordinator's 3 and 4 of 29 December). Nothing that was typed or saved may go without a word.
 */
const HEALTH = '/ehr/me/health-profile', RECORDS = '/ehr/me/records'
const patient: PatientProfile = { ...profile, email: 'patient.one@example.com', phone: '+2348031234567', phoneVerified: false, hasPhoto: false }
type Row = HealthProfile & Record<string, unknown>
const empty: Row = { bloodGroup: null, genotype: null, allergies: null, currentMedications: null, chronicConditions: null, medicalNotes: null,
  rowVersion: 0, updatedAt: null }
const saved = (fields: Record<string, string | null> = {}, rowVersion = 4): Row => ({ ...empty, ...fields, rowVersion, updatedAt: '2026-12-29T10:00:00.000Z' })
const noHistory = { currentCondition: null, pastMedicalHistory: null, surgicalHistory: null, familyHistory: null, immunizations: null }

/** A browser takes focus off a button that is turned off; jsdom leaves it there. */
const loseFocus = () => { const gone = document.body.appendChild(document.createElement('button')); gone.focus(); gone.remove() }

/**
 * EHR's one row of health information: a save against an older version is refused. `elsewhere` is a save made in another
 * place, `hold` keeps the next answer back until it is let go, `lose` loses it on its way, and `fail` refuses it.
 */
function ehr(start: Row, old: Record<string, string> | null = null) {
  type Next = (answer: () => Response) => Response | Promise<Response>
  const next: Record<'GET' | 'PUT', Next[]> = { GET: [], PUT: [] }
  const at = { row: start, puts: [] as Array<Record<string, unknown>> }
  const put = (body: Record<string, unknown>) => {
    const { expectedVersion, ...fields } = body
    at.puts.push(body)
    if (expectedVersion !== at.row.rowVersion) return problem(409, 'VERSION_CONFLICT', 'Stale')
    at.row = { ...at.row, ...fields, rowVersion: at.row.rowVersion + 1, updatedAt: '2026-12-29T12:00:00.000Z' } as Row
    return json(at.row)
  }
  return {
    at,
    elsewhere: (fields: Record<string, string | null>) => { at.row = { ...at.row, ...fields, rowVersion: at.row.rowVersion + 1, updatedAt: '2026-12-29T11:00:00.000Z' } as Row },
    hold: (method: 'GET' | 'PUT') => {
      let go!: () => void
      const until = new Promise<void>(done => { go = done })
      // EHR has the save, and its answer is on its way.
      next[method].push(async answer => { const made = answer(); await until; return made })
      return () => act(async () => { go(); await until })
    },
    lose: (method: 'GET' | 'PUT') => { next[method].push(answer => { answer(); throw new TypeError('Failed to fetch') }) },
    fail: (method: 'GET' | 'PUT', answer: () => Response) => { next[method].push(answer) },
    handler: async (path: string, method: string, body: unknown): Promise<Response> => {
      if (path === '/identity/me' && method === 'GET') return json(patient)
      if (path === RECORDS && method === 'GET') return json({ encounters: [], notes: [], importedRecords: [], importedHealthProfile: old && { content: old, updatedAt: null }, limit: 50 })
      if (path !== HEALTH || (method !== 'GET' && method !== 'PUT')) return problem(404, 'NOT_FOUND', `${method} ${path}`)
      const answer = () => method === 'GET' ? json(at.row) : put(body as Record<string, unknown>)
      const how = next[method].shift()
      if (method === 'PUT') loseFocus()
      return how ? how(answer) : answer()
    },
  }
}

const SAVE = 'Save health information'
async function opened(start: Row, old: Record<string, string> | null = null) {
  const server = ehr(start, old)
  renderPortal(<ProfilePage />, server.handler, {}, { parityB3: true })
  const shown = within(await openSection('Health information'))
  await shown.findByLabelText('Allergies')
  const box = (label: string) => shown.getByLabelText<HTMLTextAreaElement | HTMLSelectElement>(new RegExp(`^${label}( \\(optional\\))?$`))
  return { ...server, shown, box,
    write: (label: string, value: string) => { fireEvent.change(box(label), { target: { value } }) },
    save: () => press(shown.getByRole('button', { name: SAVE })),
    button: () => shown.getByRole<HTMLButtonElement>('button', { name: /^Sav(e health information|ing…)$/ }),
    /** What the page says at Save. */
    said: () => { const at = document.getElementById('health-error'); return at && shownText(at) } }
}
const SAVED = 'Health information saved.'
const TEXTS = ['Allergies', 'Current medications', 'Long-term conditions', 'Notes for my healthcare providers', 'Surgery history']
const TICK = 'I have written every allergy I have.'
const LONG = `Penicillin, ${'x'.repeat(988)}peanuts, latex`

describe('while a save is on its way', () => {
  it('nothing can be changed, and everything can again once it is saved', async () => {
    const { shown, box, write, save, hold, button, at } = await opened(saved({ allergies: 'Latex', genotype: 'AA', ...noHistory }))
    write('Allergies', 'Latex, eggs')
    const answer = hold('PUT')
    await save()
    expect(button().textContent).toBe('Saving…')
    for (const label of TEXTS) {
      const text = box(label) as HTMLTextAreaElement
      // Read-only, not turned off: it can still have focus, be selected and be read out.
      expect([text.readOnly, text.disabled]).toEqual([true, false])
      const before = text.value
      write(label, `${before} and bees`)
      expect(text.value).toBe(before)
    }
    for (const label of ['Blood group', 'Genotype']) expect((box(label) as HTMLSelectElement).disabled).toBe(true)
    write('Genotype', 'SS')
    expect(box('Genotype').value).toBe('AA')
    box('Current medications').focus()
    await answer()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect(at.row).toMatchObject({ allergies: 'Latex, eggs', genotype: 'AA', currentMedications: null })
    expect(box('Allergies').value).toBe('Latex, eggs')
    for (const label of TEXTS) expect((box(label) as HTMLTextAreaElement).readOnly).toBe(false)
    // Focus that the patient moved meanwhile stays where they put it.
    expect(document.activeElement).toBe(box('Current medications'))
    write('Genotype', 'SS')
    expect(box('Genotype').value).toBe('SS')
  })

  it('the tick can’t be changed, and keeps the focus where it was given with Enter', async () => {
    const { shown, write, hold } = await opened(empty, { allergies: LONG })
    write('Allergies', 'Penicillin, peanuts, latex')
    const tick = shown.getByRole<HTMLInputElement>('checkbox', { name: TICK })
    expect(tick.hasAttribute('aria-disabled')).toBe(false)
    fireEvent.click(tick)
    const answer = hold('PUT')
    await act(async () => { fireEvent.submit(tick.form!) })
    tick.focus()
    expect(tick.getAttribute('aria-disabled')).toBe('true')
    expect(tick.disabled).toBe(false)
    expect(document.activeElement).toBe(tick)
    fireEvent.click(tick)
    expect(tick.checked).toBe(true)
    await answer()
    expect(await shown.findByText(SAVED)).toBeTruthy()
  })

  const UNSURE = 'We couldn’t tell if this was saved. Check your connection, then save again.'
  it.each([
    ['there is no connection', () => { throw new TypeError('Failed to fetch') }, UNSURE],
    ['the answer takes too long (504)', () => problem(504, 'UPSTREAM_TIMEOUT', 'Timeout'), UNSURE],
    ['the answer is cut short', () => new Response('{"rowVersion":', { status: 200, headers: { 'content-type': 'application/json' } }), UNSURE],
    ['the answer is not a health profile', () => json({}), UNSURE],
    ['Health ID is not available', () => problem(503, 'UPSTREAM_UNAVAILABLE', 'Down'), 'Health ID isn’t available right now. Please try again in a few minutes.'],
    ['an answer is refused', () => problem(400, 'VALIDATION_FAILED', 'No'), 'Check the details you entered and try again.'],
  ])('and it ends with no save because %s, the boxes can be written in again and nothing says that it was saved', async (_what, answer, words) => {
    const { shown, box, write, save, fail, button, said, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    write('Blood group', 'O+')
    fail('PUT', answer)
    await save()
    await waitFor(() => expect(said()).toBe(words))
    expect(shown.queryByText(SAVED)).toBeNull()
    expect(button().disabled).toBe(false)
    expect(document.activeElement).toBe(button())
    expect([box('Allergies').value, box('Blood group').value]).toEqual(['Latex, eggs', 'O+'])
    write('Allergies', 'Latex, eggs, bees')
    write('Blood group', 'O-')
    await save()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect(at.row).toMatchObject({ allergies: 'Latex, eggs, bees', bloodGroup: 'O-', rowVersion: 5 })
  })
})

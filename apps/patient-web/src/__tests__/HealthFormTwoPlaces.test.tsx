import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { PatientProfile } from '../api'
import type { HealthProfile } from '../profileParity'
import { useState } from 'react'
import { HealthInformationCard } from '../routes/HealthInformation'
import { ProfilePage } from '../routes/Portal'
import { described, heading, json, openSection, press, problem, profile, renderPortal, shownText } from './portalHarness'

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

/** Chromium takes focus off a button that is turned off; Safari and jsdom leave it there (`keepsFocus`). */
const loseFocus = () => { const gone = document.body.appendChild(document.createElement('button')); gone.focus(); gone.remove() }

/**
 * EHR's one row of health information: a save against an older version is refused. `elsewhere` is a save made in another
 * place, `hold` keeps the next answer back until it is let go, `lose` loses it on its way, and `fail` refuses it.
 */
function ehr(start: Row, old: Record<string, string> | null = null) {
  type Next = (answer: () => Response) => Response | Promise<Response>
  const next: Record<'GET' | 'PUT', Next[]> = { GET: [], PUT: [] }
  const at = { row: start, puts: [] as Array<Record<string, unknown>>, keepsFocus: false }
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
      if (method === 'PUT' && !at.keepsFocus) loseFocus()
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

const WASNT = 'Your health information was changed somewhere else, so this wasn’t saved. '
const CONFLICT = `${WASNT}The latest is shown, and your changes are kept. Check them against what was saved, then save again.`
const replaces = (text: string, yours = 'your text') => `Saved somewhere else: “${text}”. If you save now, ${yours} replaces it.`
const removes = (text: string) => `Saved somewhere else: “${text}”. If you save now, it is removed.`
const emptied = (yours = 'your text') => `This was left empty somewhere else. If you save now, ${yours} is saved.`
const ALLERGY = 'An allergy was saved from another place. It is shown now.'
/** Every line under a box about another place. */
const lines = () => [...document.querySelectorAll('[id$="-elsewhere"]')].map(at => at.textContent)
const news = () => { const at = document.getElementById('health-news'); return at && shownText(at) }

describe('both places wrote the same answer', () => {
  it('both wrote allergies: the other text is shown under the box before this one replaces it', async () => {
    const { shown, box, write, save, said, button, elsewhere, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    elsewhere({ allergies: 'Latex\nPenicillin: swollen face' })
    await save()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(at.row.allergies).toBe('Latex\nPenicillin: swollen face')
    expect(box('Allergies').value).toBe('Latex, eggs')
    // Whole, with its lines, right under the box and read with it.
    const line = document.getElementById('health-allergies-elsewhere')!
    expect(line.textContent).toBe(replaces('Latex\nPenicillin: swollen face'))
    expect(line.className).toContain('whitespace-pre-wrap')
    expect(box('Allergies').nextElementSibling).toBe(line)
    expect(described(box('Allergies'))).toContain(line.textContent)
    expect(lines()).toHaveLength(1)
    expect(document.activeElement).toBe(button())
    expect(shown.queryByText(SAVED)).toBeNull()
    await save()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect(at.row).toMatchObject({ allergies: 'Latex, eggs', rowVersion: 6 })
    expect(lines()).toEqual([])
    expect(said()).toBeNull()
  })

  it('says it for a medical history answer, the blood group and the genotype too', async () => {
    const { box, write, save, said, elsewhere } = await opened(saved({ bloodGroup: 'A+', ...noHistory, surgicalHistory: 'Appendix' }))
    write('Surgery history', 'Appendix, 2010')
    write('Blood group', 'O+')
    write('Genotype', 'AS')
    elsewhere({ surgicalHistory: 'Appendix and hernia', bloodGroup: 'B+', genotype: 'AA' })
    await save()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    for (const [label, text] of [['Surgery history', replaces('Appendix and hernia')], ['Blood group', replaces('B+', 'your choice')], ['Genotype', replaces('AA', 'your choice')]] as const) {
      expect(described(box(label))).toContain(text)
    }
    expect([box('Surgery history').value, box('Blood group').value, box('Genotype').value]).toEqual(['Appendix, 2010', 'O+', 'AS'])
    expect(lines()).toHaveLength(3)
  })

  it('says nothing under a box that only one place changed, and keeps the change', async () => {
    const { shown, box, write, save, said, elsewhere, at } = await opened(saved({ allergies: 'Latex', currentMedications: 'Metformin', medicalNotes: 'None' }))
    write('Current medications', 'Metformin 500mg')
    write('Long-term conditions', 'Diabetes  ')
    write('Notes for my healthcare providers', 'None ')
    elsewhere({ allergies: 'Latex, penicillin', chronicConditions: 'Diabetes', genotype: 'AS', medicalNotes: 'Call my sister' })
    await save()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(lines()).toEqual([])
    for (const label of ['Allergies', 'Current medications', 'Genotype']) expect(described(box(label))).not.toMatch(/somewhere else/)
    await save()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect(at.row).toMatchObject({ allergies: 'Latex, penicillin', currentMedications: 'Metformin 500mg', chronicConditions: 'Diabetes', genotype: 'AS', medicalNotes: 'Call my sister' })
  })

  it('says it where one of the two emptied it', async () => {
    const { shown, box, write, save, said, elsewhere, at } = await opened(saved({ allergies: 'Latex', currentMedications: 'Metformin', bloodGroup: 'A+', genotype: 'AA', medicalNotes: 'Deaf in one ear' }))
    write('Allergies', 'Latex, eggs')
    write('Current medications', ' ')
    write('Blood group', 'O+')
    write('Genotype', '')
    write('Notes for my healthcare providers', '')
    elsewhere({ allergies: null, currentMedications: 'Metformin\nAspirin', bloodGroup: null, genotype: 'AS', medicalNotes: null })
    await save()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(described(box('Allergies'))).toContain(emptied())
    expect(described(box('Current medications'))).toContain(removes('Metformin\nAspirin'))
    expect(described(box('Blood group'))).toContain(emptied('your choice'))
    expect(described(box('Genotype'))).toContain(removes('AS'))
    // Emptied in both: nothing to say.
    expect(lines()).toHaveLength(4)
    await save()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect(at.row).toMatchObject({ allergies: 'Latex, eggs', currentMedications: null, bloodGroup: 'O+', genotype: null })
  })

  it('takes the line away once the box says the same as the other text, and not before', async () => {
    const { box, write, save, said, button, elsewhere } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    elsewhere({ allergies: 'Latex\nPenicillin' })
    await save()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    write('Allergies', 'Latex')
    // Back to what stood there first: it still replaces the other one.
    expect(lines()).toEqual([replaces('Latex\nPenicillin')])
    write('Allergies', 'Latex\nPenicillin ')
    expect(lines()).toEqual([])
    expect(described(box('Allergies'))).not.toMatch(/somewhere else/)
    // Nothing is left to save, so nothing asks to save again.
    expect(said()).toBeNull()
    expect(button().disabled).toBe(true)
    write('Allergies', 'Latex\nPenicillin, eggs')
    expect(lines()).toEqual([replaces('Latex\nPenicillin')])
    expect(button().disabled).toBe(false)
  })

  it('speaks of the newest text after a second refusal, and of none once it is again what this page started from', async () => {
    const { box, write, save, said, elsewhere, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    elsewhere({ allergies: 'Penicillin' })
    await save()
    await waitFor(() => expect(lines()).toEqual([replaces('Penicillin')]))
    // Another answer changed: the other text stands there still, and so does the line.
    elsewhere({ genotype: 'AS' })
    await save()
    await waitFor(() => expect(box('Genotype').value).toBe('AS'))
    expect(lines()).toEqual([replaces('Penicillin')])
    elsewhere({ allergies: 'Penicillin, bees' })
    await save()
    await waitFor(() => expect(lines()).toEqual([replaces('Penicillin, bees')]))
    expect(said()).toBe(CONFLICT)
    elsewhere({ allergies: 'Latex' })
    await save()
    await waitFor(() => expect(lines()).toEqual([]))
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(box('Allergies').value).toBe('Latex, eggs')
    expect(at.row.allergies).toBe('Latex')
  })

  it('leaves what the patient chose again in the box the other place changed: what they see is what they change', async () => {
    const { write, save, said, elsewhere } = await opened(saved({ allergies: 'Latex', currentMedications: 'Metformin' }))
    write('Current medications', 'Metformin 500mg')
    elsewhere({ allergies: 'Penicillin' })
    await save()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(lines()).toEqual([])
    write('Allergies', 'Eggs')
    expect(lines()).toEqual([replaces('Penicillin')])
  })

  it('a second press of a double one, or Enter held down, doesn’t replace what was just shown', async () => {
    const { write, save, said, button, elsewhere, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    elsewhere({ allergies: 'Penicillin' })
    const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
    try {
      await save()
      await waitFor(() => expect(said()).toBe(CONFLICT))
      const click = async (time: number, detail: number) => { now.mockReturnValue(time); await act(async () => { fireEvent.click(button(), { detail }) }) }
      await click(10_200, 2)
      await click(10_300, 1)
      expect(fireEvent.keyDown(button(), { key: 'Enter', repeat: true })).toBe(false)
      expect(fireEvent.keyDown(button(), { key: 'Enter' })).toBe(true)
      expect(at.puts).toHaveLength(1)
      await click(11_000, 1)
      expect(at.puts).toHaveLength(2)
      expect(at.row.allergies).toBe('Latex, eggs')
    } finally { now.mockRestore() }
  })
})

describe('while the latest is read after such a refusal', () => {
  const READING = `${WASNT}Loading the latest…`
  const UNREAD = `${WASNT}What you wrote is still here, but we couldn’t load the latest. Try again.`

  it('the boxes can be written in, and what is typed then stays', async () => {
    const { box, write, save, said, button, hold, elsewhere, at } = await opened(saved({ allergies: 'Latex', ...noHistory }))
    write('Blood group', 'O+')
    elsewhere({ allergies: 'Latex, penicillin', currentMedications: 'Metformin', chronicConditions: 'Asthma', bloodGroup: 'A+' })
    const answer = hold('GET')
    await save()
    // Nothing says yet that the latest is shown, or that it was saved.
    expect(said()).toBe(READING)
    expect(button().disabled).toBe(true)
    expect(button().textContent).toBe(SAVE)
    expect((box('Current medications') as HTMLTextAreaElement).readOnly).toBe(false)
    box('Current medications').focus()
    write('Current medications', 'Aspirin')
    write('Surgery history', 'Appendix')
    await answer()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(document.activeElement).toBe(box('Current medications'))
    expect(['Allergies', 'Current medications', 'Long-term conditions', 'Surgery history', 'Blood group'].map(label => box(label).value))
      .toEqual(['Latex, penicillin', 'Aspirin', 'Asthma', 'Appendix', 'O+'])
    expect(lines()).toEqual([replaces('A+', 'your choice'), replaces('Metformin')])
    await save()
    await waitFor(() => expect(at.row).toMatchObject({ allergies: 'Latex, penicillin', currentMedications: 'Aspirin', surgicalHistory: 'Appendix', bloodGroup: 'O+' }))
  })

  it.each(['Save again', 'Try again'])('and that fails: nothing typed is lost, nothing is replaced, and “%s” shows it', async how => {
    const { shown, box, write, save, said, button, fail, elsewhere, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    elsewhere({ allergies: 'Penicillin' })
    fail('GET', () => problem(400, 'BAD_REQUEST', 'No'))
    await save()
    await waitFor(() => expect(said()).toBe(UNREAD))
    expect(shown.getByText('Couldn’t load your health information')).toBeTruthy()
    expect(document.activeElement).toBe(button())
    expect(box('Allergies').value).toBe('Latex, eggs')
    write('Allergies', 'Latex, eggs, bees')
    if (how === 'Save again') await save()
    else {
      fail('GET', () => problem(400, 'BAD_REQUEST', 'No'))
      const again = () => shown.getByRole('button', { name: /^Try again/ })
      await press(again())
      await waitFor(() => expect(document.activeElement).toBe(again()))
      expect(said()).toBe(UNREAD)
      await press(again())
    }
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(at.row.allergies).toBe('Penicillin')
    expect(box('Allergies').value).toBe('Latex, eggs, bees')
    expect(lines()).toEqual([replaces('Penicillin')])
    await waitFor(() => expect(document.activeElement).toBe(button()))
  })

  it('a text that is too long, pasted then, is not cut, also not by the next letter', async () => {
    const { box, write, save, said, hold, elsewhere } = await opened(empty, { allergies: 'Latex', current_medications: 'w'.repeat(1001) })
    write('Current medications', 'Metformin')
    elsewhere({ currentMedications: 'Aspirin' })
    const answer = hold('GET')
    await save()
    const pasted = `Metformin ${'x'.repeat(1200)} last one`
    write('Current medications', pasted)
    await answer()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(box('Current medications').value).toBe(pasted)
    expect(box('Current medications').hasAttribute('maxlength')).toBe(false)
    write('Current medications', `${pasted}s`)
    expect(box('Current medications').value).toBe(`${pasted}s`)
    expect(described(box('Current medications'))).toContain('This has 1,220 characters. Up to 1,000 can be saved.')
    write('Current medications', 'Metformin 500mg')
    expect((box('Current medications') as HTMLTextAreaElement).maxLength).toBe(1000)
    expect(lines()).toEqual([replaces('Aspirin')])
  })

  it('a newer reading that came while the save was on its way is used too', async () => {
    let refuse!: () => void
    const answer = new Promise<Response>(done => { refuse = () => done(problem(409, 'VERSION_CONFLICT', 'Stale')) })
    const newest = saved({ allergies: 'Penicillin', genotype: 'AS' }, 5)
    function Page() {
      const [data, setData] = useState<HealthProfile | null>(saved({ allergies: 'Latex' }))
      return <><button type="button" onClick={() => setData(newest)}>Read again</button>
        <HealthInformationCard resource={{ data, error: null, loading: false, reload: async () => setData({ ...newest }), replace: setData }} fromHid1={null} /></>
    }
    renderPortal(<Page />, () => answer, {}, { parityB3: true })
    const allergies = () => screen.getByLabelText<HTMLTextAreaElement>('Allergies')
    fireEvent.change(allergies(), { target: { value: 'Latex, eggs' } })
    await press(screen.getByRole('button', { name: SAVE }))
    await press(screen.getByRole('button', { name: 'Read again' }))
    expect(screen.queryByText(CONFLICT)).toBeNull()
    await act(async () => { refuse(); await answer })
    await waitFor(() => expect(screen.getByText(CONFLICT)).toBeTruthy())
    expect(allergies().value).toBe('Latex, eggs')
    expect(screen.getByLabelText<HTMLSelectElement>('Genotype').value).toBe('AS')
    expect(lines()).toEqual([replaces('Penicillin')])
    expect(screen.getByRole<HTMLButtonElement>('button', { name: SAVE }).disabled).toBe(false)
  })
})

describe('“I have none” here, and an allergy saved in another place', () => {
  const noKept = () => expect(document.body.textContent).not.toMatch(/your changes are kept/)
  const none = async (page: Awaited<ReturnType<typeof opened>>) => {
    fireEvent.click(page.shown.getByRole('checkbox', { name: TICK }))
    await page.save()
    return press(await screen.findByRole('button', { name: 'Yes, I have none' }))
  }

  it('the allergy is shown and said at the heading, where the focus goes, and the none is not sent over it', async () => {
    const page = await opened(empty, { allergies: LONG })
    page.elsewhere({ allergies: 'Penicillin' })
    await none(page)
    await waitFor(() => expect(news()).toBe(ALLERGY))
    await waitFor(() => expect(document.activeElement).toBe(heading('Health information')))
    // By the heading: before everything else in the section.
    expect(document.getElementById('health-news')!.parentElement!.firstElementChild!.id).toBe('health-news')
    expect(page.box('Allergies').value).toBe('Penicillin')
    expect(page.said()).toBeNull()
    noKept()
    expect(lines()).toEqual([])
    expect(page.button().disabled).toBe(true)
    expect(page.at.puts).toHaveLength(1)
    expect(page.at.row.allergies).toBe('Penicillin')
  })

  it.each([
    ['', false], [', also in a browser that keeps the focus on Save while it is off', true],
  ])('says both where something else of the patient’s is left to save%s', async (_where, keepsFocus) => {
    const page = await opened(empty, { allergies: LONG, current_medications: 'Metformin' })
    page.at.keepsFocus = keepsFocus
    page.write('Blood group', 'O+')
    page.elsewhere({ allergies: 'Penicillin', currentMedications: 'Metformin' })
    await none(page)
    await waitFor(() => expect(news()).toBe(ALLERGY + CONFLICT))
    await waitFor(() => expect(document.activeElement).toBe(heading('Health information')))
    expect(page.said()).toBe(CONFLICT)
    // Read out once.
    expect(page.shown.getAllByRole('alert')).toHaveLength(1)
    expect([page.box('Allergies').value, page.box('Blood group').value]).toEqual(['Penicillin', 'O+'])
    await page.save()
    expect(await page.shown.findByText(SAVED)).toBeTruthy()
    expect(page.at.row).toMatchObject({ allergies: 'Penicillin', bloodGroup: 'O+', currentMedications: 'Metformin' })
    expect(news()).toBeNull()
  })

  it.each([
    ['emptied the box', 'Latex', ''], ['wrote “None” in it', 'Latex', 'None'], ['left it empty', null, null],
  ])('also where the patient %s', async (_what, before, typed) => {
    const { box, write, save, elsewhere, at } = await opened(saved({ allergies: before }))
    if (typed === null) write('Blood group', 'O+')
    else write('Allergies', typed)
    elsewhere({ allergies: 'Latex, penicillin' })
    await save()
    await waitFor(() => expect(news()).toBe(typed === null ? ALLERGY + CONFLICT : ALLERGY))
    expect(box('Allergies').value).toBe('Latex, penicillin')
    expect(lines()).toEqual([])
    expect(at.row.allergies).toBe('Latex, penicillin')
  })

  it('removes an allergy the patient has seen, and asks nothing of them twice', async () => {
    const { shown, box, write, save, elsewhere, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', '')
    elsewhere({ allergies: 'Latex, penicillin' })
    await save()
    await waitFor(() => expect(news()).toBe(ALLERGY))
    write('Allergies', '')
    // It no longer stands in the box: the line under it says what is saved.
    expect(news()).toBeNull()
    expect(lines()).toEqual([removes('Latex, penicillin')])
    // A refusal for another answer doesn't bring it back, a new allergy does.
    elsewhere({ genotype: 'AS' })
    await save()
    await waitFor(() => expect(box('Genotype').value).toBe('AS'))
    expect(box('Allergies').value).toBe('')
    expect(lines()).toEqual([removes('Latex, penicillin')])
    elsewhere({ allergies: 'Latex, penicillin, bees' })
    await save()
    await waitFor(() => expect(news()).toBe(ALLERGY))
    expect(box('Allergies').value).toBe('Latex, penicillin, bees')
    write('Allergies', '')
    await save()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect(at.row.allergies).toBeNull()
  })

  it('keeps the allergy that the patient wrote while the latest was read, with the other one under it', async () => {
    const page = await opened(empty, { allergies: LONG })
    page.elsewhere({ allergies: 'Penicillin' })
    const answer = page.hold('GET')
    await none(page)
    page.write('Allergies', 'Eggs')
    await answer()
    await waitFor(() => expect(page.said()).toBe(CONFLICT))
    expect(news()).toBeNull()
    expect(page.box('Allergies').value).toBe('Eggs')
    expect(lines()).toEqual([replaces('Penicillin')])
  })

  it('says what a none for the medicines and conditions that didn’t fit would remove', async () => {
    const long = 'w'.repeat(1001)
    const { box, save, write, said, elsewhere, at } = await opened(empty, { allergies: 'Latex', current_medications: long, chronic_conditions: long, medical_notes: long })
    write('Notes for my healthcare providers', 'Deaf in one ear')
    elsewhere({ allergies: 'Latex, eggs', currentMedications: 'Metformin', chronicConditions: null, medicalNotes: null })
    await save()
    await press(await screen.findByRole('button', { name: 'Yes, I take none' }))
    await press(await screen.findByRole('button', { name: 'Yes, I have none' }))
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(box('Allergies').value).toBe('Latex, eggs')
    expect(lines()).toEqual([removes('Metformin'), emptied()])
    expect(at.row.currentMedications).toBe('Metformin')
  })
})

describe('after a save with no answer', () => {
  const EARLIER = 'Your earlier changes were saved. Save again to keep what you’ve changed since.'

  it('says that it is saved once it is known to be', async () => {
    const { shown, write, save, said, lose, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    lose('PUT')
    await save()
    await waitFor(() => expect(said()).toMatch(/^We couldn’t tell/))
    await save()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect(said()).toBeNull()
    expect(news()).toBeNull()
    expect(at.row).toMatchObject({ allergies: 'Latex, eggs', rowVersion: 5 })
    await waitFor(() => expect(document.activeElement).toBe(heading('Health information')))
  })

  it('doesn’t take the patient’s own earlier text for one from another place', async () => {
    const { shown, box, write, save, said, lose, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    lose('PUT')
    await save()
    await waitFor(() => expect(said()).toMatch(/^We couldn’t tell/))
    write('Allergies', '')
    await save()
    await waitFor(() => expect(said()).toBe(EARLIER))
    expect(lines()).toEqual([])
    expect(news()).toBeNull()
    expect(box('Allergies').value).toBe('')
    await save()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect(at.row.allergies).toBeNull()
  })

  it('says it of the other place where that changed something after it', async () => {
    const { write, save, said, lose, elsewhere } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    lose('PUT')
    await save()
    await waitFor(() => expect(said()).toMatch(/^We couldn’t tell/))
    write('Allergies', 'Latex, eggs, bees')
    elsewhere({ allergies: 'Penicillin' })
    await save()
    await waitFor(() => expect(said()).toBe(CONFLICT))
    expect(lines()).toEqual([replaces('Penicillin')])
  })
})

describe('where nothing of the patient’s is left to save', () => {
  it('says that it is saved where the other place saved the same', async () => {
    const { shown, write, save, said, elsewhere, at } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    elsewhere({ allergies: 'Latex, eggs' })
    await save()
    expect(await shown.findByText(SAVED)).toBeTruthy()
    expect([said(), news()]).toEqual([null, null])
    expect(at.puts).toHaveLength(1)
  })

  it('says at the heading that the latest is shown where more was changed', async () => {
    const { shown, box, write, save, said, button, elsewhere } = await opened(saved({ allergies: 'Latex' }))
    write('Allergies', 'Latex, eggs')
    elsewhere({ allergies: 'Latex, eggs', genotype: 'AS' })
    await save()
    await waitFor(() => expect(news()).toBe(`${WASNT}The latest is shown.`))
    expect(said()).toBeNull()
    expect(shown.queryByText(SAVED)).toBeNull()
    expect(box('Genotype').value).toBe('AS')
    expect(button().disabled).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(heading('Health information')))
    write('Genotype', 'AA')
    expect(news()).toBeNull()
    expect(lines()).toEqual([replaces('AS', 'your choice')])
  })
})

describe('a newer reading that no save asked for', () => {
  function Page({ first, then }: { first: Row; then: Row }) {
    const [data, setData] = useState<HealthProfile | null>(first)
    return <><button type="button" onClick={() => setData(then)}>Read again</button>
      <HealthInformationCard resource={{ data, error: null, loading: false, reload: async () => undefined, replace: () => undefined }} fromHid1={null} /></>
  }
  const read = async (first: Row, then: Row, type?: [label: string, value: string]) => {
    renderPortal(<Page first={first} then={then} />, () => problem(404, 'NOT_FOUND', 'Nothing'), {}, { parityB3: true })
    if (type) fireEvent.change(screen.getByLabelText(type[0]), { target: { value: type[1] } })
    await press(screen.getByRole('button', { name: 'Read again' }))
    return (label: string) => screen.getByLabelText<HTMLTextAreaElement>(label).value
  }

  it('keeps what the patient is typing, and says what stands there now', async () => {
    const value = await read(saved({ allergies: 'Latex' }), saved({ allergies: 'Penicillin', genotype: 'AS' }, 5), ['Allergies', 'Latex, eggs'])
    expect([value('Allergies'), value('Genotype')]).toEqual(['Latex, eggs', 'AS'])
    expect(lines()).toEqual([replaces('Penicillin')])
  })

  it('shows it where nothing was typed, without a word', async () => {
    const value = await read(saved({ allergies: null }), saved({ allergies: 'Penicillin' }, 5))
    expect(value('Allergies')).toBe('Penicillin')
    expect([...lines(), news()]).toEqual([null])
    // What is typed from then on is a change to what stands there.
    fireEvent.change(screen.getByLabelText('Allergies'), { target: { value: 'Penicillin, eggs' } })
    expect(lines()).toEqual([])
  })
})

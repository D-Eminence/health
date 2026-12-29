import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { PatientProfile } from '../api'
import type { HealthProfile } from '../profileParity'
import { createPatientResourceCache, PatientResourcesContext } from '../resourceCache'
import { createTestSessionValue, SessionContext } from '../session'
import { Overview } from '../routes/Overview'
import { ProfilePage } from '../routes/Portal'
import { CardPreview } from '../routes/SharedCard'
import { json, openSection, patientApi, press, problem, profile, renderPortal, type Handler, type Sent } from './portalHarness'

const novu = vi.hoisted(() => ({ on: true }))
vi.mock('../backendContract', () => ({ usesNovuBackend: () => novu.on }))
beforeEach(() => { novu.on = true })
afterEach(() => { novu.on = true })

/**
 * What the Health ID card says of the patient's health, the same on Home, on the profile and on the preview of the page
 * a provider will open (off until its link works, CARD_LINK_OPENS): what they saved here, or what they kept in hid-1.0
 * until they first save. While that is read, or can't be, the card says so: a blank card reads as if no allergy is recorded.
 */
const HEALTH = '/ehr/me/health-profile', RECORDS = '/ehr/me/records'
const patient: PatientProfile = { ...profile, email: 'ada@example.com', phone: '+2348031234567', phoneVerified: false, hasPhoto: false }
const never: HealthProfile = { bloodGroup: null, genotype: null, allergies: null, currentMedications: null, chronicConditions: null,
  medicalNotes: null, rowVersion: 0, updatedAt: null }
const own: HealthProfile = { ...never, bloodGroup: 'B+', genotype: 'AA', allergies: 'Shellfish', rowVersion: 2, updatedAt: '2026-10-28T10:00:00.000Z' }
const cleared: HealthProfile = { ...never, rowVersion: 3, updatedAt: '2026-10-28T10:00:00.000Z' }
const OLD = { content: { blood_group: 'O+', genotype: 'AS', allergies: 'Penicillin' }, updatedAt: '2025-11-03T09:00:00Z' }
const failure = () => json({ type: 'about:blank', title: 'Unavailable', status: 503, code: 'UPSTREAM_UNAVAILABLE',
  detail: 'This information is unavailable right now.', retryable: false }, 503)
/** Both answers can be changed while a page is open. */
interface Answers { health: HealthProfile | 'fails' | 'not served'; old: unknown; wait?: { path: string; until: Promise<void> }
  /** Answered late with what is there as it is asked. */
  late?: { path: string; until: Promise<void> } }
const gateway = (answers: Answers, more?: Handler): Handler => async (path, method, body) => {
  if (method === 'GET' && answers.late?.path === path) { const { health } = answers; await answers.late.until; return json(health) }
  if (answers.wait?.path === path) await answers.wait.until
  if (path === '/identity/me') return json(patient)
  if (path === HEALTH && method === 'GET') return answers.health === 'fails' ? failure()
    : answers.health === 'not served' ? problem(404, 'NOT_FOUND', path) : json(answers.health)
  if (path === RECORDS) return answers.old === 'fails' ? failure()
    : json({ encounters: [], notes: [], importedRecords: [], importedHealthProfile: answers.old, limit: 50 })
  return more?.(path, method, body) ?? problem(404, 'NOT_FOUND', `${method} ${path}`)
}

/** The card on each page, once it is there. */
const PAGES = {
  Home: async (answers: Answers) => renderPortal(<Overview />, gateway(answers), {}, { parityB3: true, parityB4: true }),
  Profile: async (answers: Answers) => renderPortal(<ProfilePage />, gateway(answers), {}, { parityB3: true }),
  'the preview of the provider’s page': async (answers: Answers) => renderPortal(<CardPreview />, gateway(answers), {}, { parityB3: true }),
}
const card = () => screen.getByRole('region', { name: 'Ada Example’s Health ID card', hidden: true })
const facts = () => within(card()).queryAllByRole('term', { hidden: true })
  .map(term => [term.textContent, term.nextElementSibling?.textContent?.replace(/, all allergies: .*/, '')])
const UNAVAILABLE = 'Health details unavailable', LOADING = 'Loading health details…'
const unavailable = () => waitFor(() => expect(within(card()).getByText(UNAVAILABLE)).toBeTruthy())
const asked = (sent: Sent[], path: string) => sent.filter(request => request.path === path).length

describe.each(Object.entries(PAGES))('the health details on the card: %s', (page, open) => {
  it('are what the patient kept in hid-1.0, until they first save here', async () => {
    await open({ health: never, old: OLD })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Genotype', 'AS'], ['Allergy', 'Penicillin']]))
  })

  it('are only what they saved from then on, also when they saved none', async () => {
    const { sent } = await open({ health: cleared, old: OLD })
    await waitFor(() => expect(asked(sent, HEALTH)).toBe(1))
    await waitFor(() => expect(card()).toBeTruthy())
    await waitFor(() => expect(within(card()).queryByText(LOADING)).toBeNull())
    expect(facts()).toEqual([])
    expect(within(card()).queryByText(UNAVAILABLE)).toBeNull()
  })

  it.each([['what they saved', HEALTH, { health: own, old: null }, ['Allergy', 'Shellfish']],
    ['what they kept in hid-1.0', RECORDS, { health: never, old: OLD }, ['Allergy', 'Penicillin']]] as const,
  )('are said to be loading until %s is read', async (_what, path, answers, allergy) => {
    let answer!: () => void
    await open({ ...answers, wait: { path, until: new Promise(done => { answer = done }) } })
    await waitFor(() => expect(within(card()).getByText(LOADING)).toBeTruthy())
    await new Promise(done => setTimeout(done, 50))
    expect(within(card()).getByText(LOADING)).toBeTruthy()
    expect(facts()).toEqual([])
    answer()
    await waitFor(() => expect(facts()[2]).toEqual(allergy))
    expect(within(card()).queryByText(LOADING)).toBeNull()
  })

  it('are said to be unavailable when what they saved can’t be read', async () => {
    await open({ health: 'fails', old: OLD })
    await unavailable()
    expect(facts()).toEqual([])
  })

  it('are said to be unavailable when they saved nothing yet and the old ones can’t be read', async () => {
    await open({ health: never, old: 'fails' })
    await unavailable()
    expect(facts()).toEqual([])
  })

  it('stay what they saved when only the old ones can’t be read', async () => {
    await open({ health: own, old: 'fails' })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'B+'], ['Genotype', 'AA'], ['Allergy', 'Shellfish']]))
    expect(within(card()).queryByText(UNAVAILABLE)).toBeNull()
  })

  it('are left out, with nothing said, where Health ID keeps none, or has none from before', async () => {
    const { sent, view } = await open({ health: 'not served', old: null })
    await waitFor(() => expect(asked(sent, HEALTH)).toBe(1))
    await waitFor(() => expect(card()).toBeTruthy())
    await waitFor(() => expect(within(card()).queryByText(LOADING)).toBeNull())
    expect(facts()).toEqual([])
    expect(within(card()).queryByText(UNAVAILABLE)).toBeNull()
    view.unmount()
    const second = await open({ health: never, old: null })
    await waitFor(() => expect(asked(second.sent, RECORDS)).toBeGreaterThan(0))
    await waitFor(() => expect(within(card()).queryByText(LOADING)).toBeNull())
    expect(facts()).toEqual([])
    expect(within(card()).queryByText(UNAVAILABLE)).toBeNull()
  })

  it('are the old ones also where Health ID keeps none of their own', async () => {
    const { view } = await open({ health: 'not served', old: OLD })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Genotype', 'AS'], ['Allergy', 'Penicillin']]))
    view.unmount()
    await open({ health: 'not served', old: 'fails' })
    await unavailable()
  })

  it('name every old allergy kept as a list', async () => {
    await open({ health: never, old: { content: { blood_group: 'O+', allergies: ['Penicillin', ' Latex ', '', 'none'] }, updatedAt: null } })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Allergies', 'Penicillin+1']]))
    expect(card().textContent).toContain('all allergies: Penicillin, Latex.')
  })

  it('are not said to be unavailable on a backend that sends no old ones', async () => {
    novu.on = false
    const { sent } = await open({ health: never, old: 'fails' })
    await waitFor(() => expect(asked(sent, HEALTH)).toBe(1))
    if (page === 'Profile') expect(asked(sent, RECORDS)).toBe(0)
    await waitFor(() => expect(within(card()).queryByText(LOADING)).toBeNull())
    expect(within(card()).queryByText(UNAVAILABLE)).toBeNull()
  })
})

/** Lane D's list: an old "NKDA" on the card would read as an answer of today. */
describe('an old answer that says there is nothing', () => {
  const old = (allergies: string) => ({ content: { blood_group: 'O+', genotype: 'Unknown', allergies }, updatedAt: null })
  it.each(['None', 'nil.', 'No', 'nothing', 'NKDA', 'nka', 'N/A', 'Not applicable', 'unknown', 'Not known.', 'none known', 'no allergy', 'No Allergies',
    'No known allergy', 'no known allergies.', 'No known drug allergy', 'NO KNOWN DRUG ALLERGIES', 'no  known   allergies', 'No allergies known', '-', '?', '...',
    'None, no known drug allergies', 'NA'])('is not printed: %s', async allergies => {
    await PAGES.Profile({ health: never, old: old(allergies) })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+']]))
  })

  it('leaves the allergies beside it, and words that only begin like it', async () => {
    const { view } = await PAGES.Profile({ health: never, old: old('NKDA, Penicillin') })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Allergy', 'Penicillin']]))
    view.unmount()
    await PAGES.Profile({ health: never, old: old('No penicillin please') })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Allergy', 'No penicillin please']]))
  })

  it.each(['NKDA', 'None', 'Nil', 'N/A', 'No known allergy', 'No known allergies'])('stays as they wrote it when the patient saved it here: %s', async allergies => {
    await PAGES.Profile({ health: { ...own, allergies }, old: OLD })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'B+'], ['Genotype', 'AA'], ['Allergy', allergies]]))
  })

  it.each([['None, except latex', 'Except latex'], ['NKDA, peanuts', 'Peanuts'], ['No known drug allergies, peanuts', 'Peanuts'], ['none known; latex', 'Latex'],
    ['No, latex', 'Latex'], ['Unknown and latex.', 'Latex']])('beside an allergy the patient saved here, never stands in its place: %s', async (allergies, printed) => {
    await PAGES.Profile({ health: { ...own, allergies }, old: OLD })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'B+'], ['Genotype', 'AA'], ['Allergy', printed]]))
  })
})

describe('an old blood group and genotype', () => {
  const old = (blood_group: string, genotype: string) => ({ content: { blood_group, genotype, allergies: 'Penicillin' }, updatedAt: null })
  it('are printed as the form has them, so that the allergy keeps its place', async () => {
    const { view } = await PAGES.Profile({ health: never, old: old('O positive', 'a s') })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Genotype', 'AS'], ['Allergy', 'Penicillin']]))
    view.unmount()
    // Not one of the choices: as it was written, and never wider than its part of the card.
    await PAGES.Profile({ health: never, old: old('O, Rhesus not known', 'Sickle cell trait') })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O, Rhesus not known'], ['Genotype', 'Sickle cell trait'], ['Allergy', 'Penicillin']]))
    for (const fact of ['O, Rhesus not known', 'Sickle cell trait']) {
      const shown = within(card()).getByText(fact)
      expect(shown.getAttribute('title')).toBe(fact)
      expect(shown.parentElement!.className).toMatch(/max-w-/)
      // Over two lines, smaller: what it ends with isn't cut off, as on a phone nothing gives the rest.
      expect(shown.className).toMatch(/line-clamp-2/)
      expect(shown.className).not.toMatch(/truncate/)
    }
  })
})

describe('the list of allergies the card opens', () => {
  it('says where they come from, and what to do with old ones', async () => {
    const { view } = await PAGES.Profile({ health: never, old: OLD })
    await waitFor(() => expect(facts()).toHaveLength(3))
    await press(within(card()).getByRole('button', { name: /all allergies: Penicillin/ }))
    expect(screen.getByText('From your old Health ID account. Check it and save it in your profile, so that clinicians you share your records with see it.')).toBeTruthy()
    expect(screen.queryByText('On your card, and shown to clinicians you share your records with.')).toBeNull()
    view.unmount()
    await PAGES.Profile({ health: own, old: OLD })
    await waitFor(() => expect(facts()).toHaveLength(3))
    await press(within(card()).getByRole('button', { name: /all allergies: Shellfish/ }))
    expect(screen.getByText('On your card, and shown to clinicians you share your records with.')).toBeTruthy()
  })
})

describe('the health details on the card, read again', () => {
  it('on Home, with Try again under the card also when it is the old ones that couldn’t be read', async () => {
    const answers: Answers = { health: never, old: 'fails' }
    await PAGES.Home(answers)
    await unavailable()
    answers.old = OLD
    await press(screen.getByRole('button', { name: 'Try again loading your blood group, genotype and allergies' }))
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Genotype', 'AS'], ['Allergy', 'Penicillin']]))
    await waitFor(() => expect(document.activeElement).toBe(card()))
  })

  it('on Home, both with one press where neither could be read', async () => {
    const answers: Answers = { health: 'fails', old: 'fails' }
    await PAGES.Home(answers)
    await unavailable()
    answers.health = never; answers.old = OLD
    await press(screen.getByRole('button', { name: 'Try again loading your blood group, genotype and allergies' }))
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Genotype', 'AS'], ['Allergy', 'Penicillin']]))
  })
})

/** Until the first save the form starts from the old details; a save counts as all the patient has to say from then on. */
describe('the health form, until the first save', () => {
  const form = async () => within(await openSection('Health information'))

  it('is there after one press where neither what they saved nor the old details could be read', async () => {
    const answers: Answers = { health: 'fails', old: 'fails' }
    await PAGES.Profile(answers)
    const shown = await form()
    const again = await shown.findByRole('button', { name: /^Try again/ })
    answers.health = never; answers.old = OLD
    await press(again)
    await waitFor(() => expect(shown.getByLabelText<HTMLTextAreaElement>('Allergies').value).toBe('Penicillin'))
    expect(shown.queryByRole('button', { name: /^Try again/ })).toBeNull()
  })

  it('says that an old answer is longer than fits, and shows the rest of it', async () => {
    const [fits, rest] = [`Penicillin, ${'x'.repeat(988)}`, 'peanuts, latex']
    await PAGES.Profile({ health: never, old: { content: { allergies: fits + rest, medical_notes: 'y'.repeat(1000) }, updatedAt: null } })
    const shown = await form()
    const allergies = await shown.findByLabelText<HTMLTextAreaElement>('Allergies')
    expect(allergies.value).toBe(fits)
    const said = shown.getByText('Your old Health ID account has more here than fits. Shorten this so that everything important is in it, then save.')
    expect(allergies.getAttribute('aria-describedby')!.split(' ')).toContain(said.id)
    expect(shown.getAllByText('Show what doesn’t fit')).toHaveLength(1)
    expect(shown.getByText(rest)).toBeTruthy()
    // Said until it is saved, not only until it is typed in.
    fireEvent.change(allergies, { target: { value: 'Penicillin, peanuts, latex' } })
    expect(shown.getByText(rest)).toBeTruthy()
  })

  it('waits for the old details, and offers no save while they can’t be read', async () => {
    const answers: Answers = { health: never, old: 'fails' }
    await PAGES.Profile(answers)
    const shown = await form()
    expect(await shown.findByText('Couldn’t load your health information')).toBeTruthy()
    expect(shown.queryByRole('button', { name: 'Save health information' })).toBeNull()
    answers.old = OLD
    await press(shown.getByRole('button', { name: /^Try again/ }))
    expect((await shown.findByLabelText<HTMLTextAreaElement>('Allergies')).value).toBe('Penicillin')
    expect(shown.getByText('Filled in from your old Health ID account. Check it, then save to keep it.')).toBeTruthy()
  })

  it('offers no save while they are still being read', async () => {
    let answer!: () => void
    await PAGES.Profile({ health: never, old: OLD, wait: { path: RECORDS, until: new Promise(done => { answer = done }) } })
    await waitFor(() => expect(within(card()).getByText(LOADING)).toBeTruthy())
    expect(document.getElementById('health-information')?.getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Save health information', hidden: true })).toBeNull()
    answer()
    expect((await (await form()).findByLabelText<HTMLTextAreaElement>('Allergies')).value).toBe('Penicillin')
  })

  it.each([['can’t be read', 'fails'], ['are still being read', 'waits']])('leaves the emergency contacts under it working while the old details %s', async (_what, how) => {
    const CONTACTS = '/identity/me/emergency-contacts'
    const contact = { contactId: 'a0000000-0000-4000-8000-000000000001', name: 'Chidi Okafor', relationship: 'relative', channel: 'email',
      destinationHint: 'c•••@example.com', status: 'unverified', verifiedAt: null, notifyOnEmergencyAccess: true, eligibleForEmergencyNotification: false,
      version: 1, pendingVerification: null, lastNotification: null }
    const listed: unknown[] = []
    const { sent } = renderPortal(<ProfilePage />, gateway({ health: never, old: how === 'fails' ? 'fails' : OLD,
      wait: how === 'fails' ? undefined : { path: RECORDS, until: new Promise(() => undefined) } }, (path, method) => {
      if (path === `${CONTACTS}/availability`) return json({ delivery: true, channels: ['email'] })
      if (path === CONTACTS && method === 'GET') return json(listed)
      if (path === CONTACTS && method === 'POST') { listed.push(contact); return json(contact, 201) }
      return problem(404, 'NOT_FOUND', `${method} ${path}`)
    }), {}, { parityB3: true })
    const shown = await form()
    await press(await shown.findByRole('button', { name: 'Add emergency contact' }))
    fireEvent.change(shown.getByRole('textbox', { name: 'Name' }), { target: { value: 'Chidi Okafor' } })
    fireEvent.change(shown.getByRole('textbox', { name: 'Email address' }), { target: { value: 'chidi@example.com' } })
    await press(shown.getByRole('button', { name: 'Save contact' }))
    expect(await shown.findByText('Contact added. Now send them a code to verify them.')).toBeTruthy()
    expect(sent.filter(request => request.path === CONTACTS && request.method === 'POST')).toHaveLength(1)
    expect(shown.queryByRole('button', { name: 'Save health information' })).toBeNull()
  })

  /** Pages opened one after the other in one visit: what one read, the next shows from memory while it reads again. */
  function visit(answers: Answers) {
    const { api, sent } = patientApi(gateway(answers, (path, method, body) => {
      if (path !== HEALTH || method !== 'PUT') return problem(404, 'NOT_FOUND', `${method} ${path}`)
      const { expectedVersion, ...fields } = body as HealthProfile & { expectedVersion: number }
      const saved = { ...never, ...fields, rowVersion: expectedVersion + 1, updatedAt: '2026-12-29T10:00:00.000Z' }
      answers.health = saved
      return json(saved)
    }), { parityB3: true, parityB4: true })
    const cache = createPatientResourceCache('patient:subject')
    const session = createTestSessionValue({ kind: 'patient', subjectId: 'patient:subject', appRole: 'patient', assuranceLevel: 'aal1' }, api)
    const open = (page: React.ReactElement) => render(<MemoryRouter><SessionContext.Provider value={session}>
      <PatientResourcesContext.Provider value={{ account: 'patient:subject', cache }}>{page}</PatientResourcesContext.Provider>
    </SessionContext.Provider></MemoryRouter>)
    return { open, sent }
  }
  const save = () => screen.queryByRole('button', { name: 'Save health information' })
  const settled = () => act(async () => { await new Promise(done => setTimeout(done, 80)) })

  it.each([['can’t be read', 'fails'], ['are still being read', 'waits']])('still waits where their own can’t be read again either, while the old details %s', async (_what, how) => {
    let answer!: () => void
    const answers: Answers = { health: never, old: how === 'fails' ? 'fails' : OLD, wait: how === 'fails' ? undefined : { path: RECORDS, until: new Promise(() => undefined) } }
    const { open, sent } = visit(answers)
    const home = open(<Overview />)
    await waitFor(() => expect(within(card()).getByText(how === 'fails' ? UNAVAILABLE : LOADING)).toBeTruthy())
    home.unmount()
    // "Never saved" is known from Home; the read again fails.
    answers.health = 'fails'
    if (how === 'waits') answers.wait = { path: RECORDS, until: new Promise(done => { answer = done }) }
    open(<ProfilePage />)
    const shown = await form()
    await settled()
    expect(shown.queryByLabelText('Allergies')).toBeNull()
    expect(save()).toBeNull()
    if (how === 'waits') answer()
    else {
      // One press reads both.
      answers.health = never; answers.old = OLD
      await press(shown.getByRole('button', { name: /^Try again/ }))
    }
    const allergies = await shown.findByLabelText<HTMLTextAreaElement>('Allergies')
    expect(allergies.value).toBe('Penicillin')
    fireEvent.change(shown.getByLabelText('Blood group'), { target: { value: 'O-' } })
    await press(save()!)
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O-'], ['Genotype', 'AS'], ['Allergy', 'Penicillin']]))
    expect(sent.filter(request => request.path === HEALTH && request.method === 'PUT')).toHaveLength(1)
  })

  it('shows what was saved, also when the page’s own read again answers after it', async () => {
    let answer!: () => void
    const answers: Answers = { health: never, old: OLD }
    const { open } = visit(answers)
    const first = open(<ProfilePage />)
    await waitFor(() => expect(facts()).toHaveLength(3))
    first.unmount()
    // The read again is asked for before the save, and answered after it with what was there before.
    answers.late = { path: HEALTH, until: new Promise(done => { answer = done }) }
    open(<ProfilePage />)
    const shown = await form()
    fireEvent.change(shown.getByLabelText('Allergies'), { target: { value: 'Latex' } })
    await press(save()!)
    await waitFor(() => expect(facts()[2]).toEqual(['Allergy', 'Latex']))
    answer()
    await settled()
    expect(facts()[2]).toEqual(['Allergy', 'Latex'])
    expect(shown.getByLabelText<HTMLTextAreaElement>('Allergies').value).toBe('Latex')
  })

  it('keeps the old details, and so does the card, once they were read and a later read fails', async () => {
    const answers: Answers = { health: never, old: OLD }
    const { open } = visit(answers)
    const profilePage = () => open(<ProfilePage />)
    const first = profilePage()
    await waitFor(() => expect(facts()).toHaveLength(3))
    first.unmount()
    answers.old = 'fails'
    profilePage()
    const shown = await form()
    await new Promise(done => setTimeout(done, 50))
    expect(shown.getByLabelText<HTMLTextAreaElement>('Allergies').value).toBe('Penicillin')
    expect(facts()).toHaveLength(3)
  })

  it('is there at once for a patient who has saved here, whatever the old details do', async () => {
    await PAGES.Profile({ health: own, old: 'fails' })
    expect((await (await form()).findByLabelText<HTMLTextAreaElement>('Allergies')).value).toBe('Shellfish')
  })
})

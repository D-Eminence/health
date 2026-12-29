import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
interface Answers { health: HealthProfile | 'fails' | 'not served'; old: unknown; wait?: { path: string; until: Promise<void> } }
const gateway = (answers: Answers, more?: Handler): Handler => async (path, method, body) => {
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

  it('are not said to be unavailable on a backend that sends no old ones', async () => {
    novu.on = false
    const { sent } = await open({ health: never, old: 'fails' })
    await waitFor(() => expect(asked(sent, HEALTH)).toBe(1))
    if (page === 'Profile') expect(asked(sent, RECORDS)).toBe(0)
    await waitFor(() => expect(within(card()).queryByText(LOADING)).toBeNull())
    expect(within(card()).queryByText(UNAVAILABLE)).toBeNull()
  })
})

/** Lane D's list, the same as the backend's: an old "NKDA" on the card would read as an answer of today. */
describe('an old answer that says there is nothing', () => {
  const old = (allergies: string) => ({ content: { blood_group: 'O+', genotype: 'Unknown', allergies }, updatedAt: null })
  it.each(['None', 'nil.', 'No', 'nothing', 'NKDA', 'nka', 'N/A', 'Not applicable', 'unknown', 'Not known.', 'none known', 'no allergy', 'No Allergies',
    'No known allergy', 'no known allergies.', 'No known drug allergy', 'NO KNOWN DRUG ALLERGIES', 'no  known   allergies', 'No allergies known', '-', '?', '...',
    'None, no known drug allergies'])('is not printed: %s', async allergies => {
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

  it('stays as they wrote it when the patient saved it here', async () => {
    await PAGES.Profile({ health: { ...own, allergies: 'NKDA' }, old: OLD })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'B+'], ['Genotype', 'AA'], ['Allergy', 'NKDA']]))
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
})

/** Until the first save the form starts from the old details; a save counts as all the patient has to say from then on. */
describe('the health form, until the first save', () => {
  const form = async () => within(await openSection('Health information'))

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

  it('keeps the old details, and so does the card, once they were read and a later read fails', async () => {
    const answers: Answers = { health: never, old: OLD }
    const { api } = patientApi(gateway(answers), { parityB3: true })
    const cache = createPatientResourceCache('patient:subject')
    const session = createTestSessionValue({ kind: 'patient', subjectId: 'patient:subject', appRole: 'patient', assuranceLevel: 'aal1' }, api)
    const profilePage = () => render(<MemoryRouter><SessionContext.Provider value={session}>
      <PatientResourcesContext.Provider value={{ account: 'patient:subject', cache }}><ProfilePage /></PatientResourcesContext.Provider>
    </SessionContext.Provider></MemoryRouter>)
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

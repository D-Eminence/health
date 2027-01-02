import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import type { PatientProfile } from '../api'
import { MEDICINES } from '../ehr-blue/clinical/parts/vocabulary'
import { allergiesOnFront, mayReadAsNone } from '../firstAllergy'
import type { HealthProfile } from '../profileParity'
import { createPatientResourceCache, PatientResourcesContext } from '../resourceCache'
import { createTestSessionValue, SessionContext } from '../session'
import { Overview } from '../routes/Overview'
import { HealthInformationCard } from '../routes/HealthInformation'
import { ProfilePage } from '../routes/Portal'
import { ScreenLayers } from '../kasuwa/screenLayer'
import { CardPreview } from '../routes/SharedCard'
import { json, openSection, patientApi, press, problem, profile, renderPortal, shownText, type Handler, type Sent } from './portalHarness'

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

/** The card on each page, once it is there: in the shell of its page, which has the place for what opens over it. */
const PAGES = {
  Home: async (answers: Answers) => renderPortal(<ScreenLayers><Overview /></ScreenLayers>, gateway(answers), {}, { parityB3: true, parityB4: true }),
  Profile: async (answers: Answers) => renderPortal(<ScreenLayers><ProfilePage /></ScreenLayers>, gateway(answers), {}, { parityB3: true }),
  'the preview of the provider’s page': async (answers: Answers) => renderPortal(<CardPreview />, gateway(answers), {}, { parityB3: true }),
}
const card = () => screen.getByRole('region', { name: 'Ada Example’s Health ID card', hidden: true })
const facts = () => within(card()).queryAllByRole('term', { hidden: true })
  .map(term => [term.textContent, term.nextElementSibling?.textContent?.replace(/, all allergies: .*/s, '')])
/** The list the card opens: its title, and the patient's text in it. */
const opened = async () => {
  await press(within(card()).getByRole('button', { name: /, all allergies: / }))
  const list = within(screen.getByRole('dialog', { name: 'Allergies' }))
  expect(list.queryByRole('listitem')).toBeNull()
  return { list, text: list.getByText((_text, element) => element!.matches('p.whitespace-pre-wrap')).textContent }
}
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

  it('name every old allergy kept as a list, or as objects with a name', async () => {
    const { view } = await open({ health: never, old: { content: { blood_group: 'O+', allergies: ['Penicillin', ' Latex ', '', { name: 'Eggs' }] }, updatedAt: null } })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Allergies', 'Penicillin+2']]))
    expect(card().textContent).toContain('all allergies: Penicillin, Latex, Eggs.')
    view.unmount()
    // Any other object is shown whole, as it is written: the list has it, and the front says to look there.
    await open({ health: never, old: { content: { blood_group: 'O+', allergies: { drug: ['Penicillin'], food: 'None' } }, updatedAt: null } })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Allergies', 'See list']]))
    expect((await opened()).text).toBe('{"drug":["Penicillin"],"food":"None"}')
  })

  it('open the patient’s text whole and as they wrote it: its lines, its own letters, and nothing left out or counted', async () => {
    const text = 'penicillin, penicillin and sulfa drugs\nNo known food allergies\n\n1. latex.'
    const { view } = await open({ health: { ...own, allergies: text }, old: null })
    await waitFor(() => expect(facts()[2]).toEqual(['Allergies', 'See list']))
    const button = within(card()).getByRole('button', { name: /, all allergies: / })
    expect(button.getAttribute('title')).toBe(text)
    expect(button.textContent).toContain(`, all allergies: ${text}. Open the list.`)
    // Paper opens nothing: there it stands whole under the card, and only there.
    const printed = card().nextElementSibling as HTMLElement
    expect([...printed.children].map(line => line.textContent)).toEqual(['Allergies', text])
    expect([printed.className.split(' ').filter(name => ['hidden', 'print:block'].includes(name)), printed.getAttribute('aria-hidden')]).toEqual([['hidden', 'print:block'], 'true'])
    const { list, text: shown } = await opened()
    expect(shown).toBe(text)
    // At the end of the page's shell, not in the card's column: that stays in view on a computer, and the page's top bar lay
    // over the list's title. Still in the shell, so that the list hides with the page when the session is checked.
    expect(screen.getByRole('dialog').parentElement!.parentElement).toBe(document.querySelector('[data-hid-screen-layers]'))
    expect([...document.body.children]).toEqual([view.container])
    // Long words break, so that none runs off the edge.
    expect(list.getByText((_text, element) => element!.textContent === text && element!.tagName === 'P').className).toMatch(/overflow-wrap:anywhere/)
    // On the preview the page is a provider's: nothing there is for them to edit, and nothing is said to the patient.
    const actions = page.startsWith('the preview') ? ['Close', 'Close'] : ['Close', 'Close', 'Edit allergies']
    expect([...list.getAllByRole('button'), ...list.queryAllByRole('link')].map(action => action.getAttribute('aria-label') ?? action.textContent)).toEqual(actions)
    expect(list.queryByText(/your/i) === null).toBe(page.startsWith('the preview'))
    await press(list.getAllByRole('button', { name: 'Close' })[1]!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(button)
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

describe('the card on paper', () => {
  const under = () => [...(card().nextElementSibling?.children ?? [])].map(line => line.textContent)
  it('says under old allergies that they are old', async () => {
    await PAGES.Profile({ health: never, old: OLD })
    await waitFor(() => expect(under()).toEqual(['Allergies', 'Penicillin', 'From your old Health ID account. Check it and save it in your profile.']))
  })

  it('has nothing under it where there are no allergies, or where they aren’t known', async () => {
    const { view } = await PAGES.Profile({ health: { ...own, allergies: null }, old: null })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'B+'], ['Genotype', 'AA']]))
    expect(card().nextElementSibling).toBeNull()
    view.unmount()
    await PAGES.Profile({ health: 'fails', old: OLD })
    await unavailable()
    expect(card().nextElementSibling).toBeNull()
  })
})

/** Lane D's list: an old "NKDA" on the card would read as an answer of today. */
describe('an old answer that says there is nothing', () => {
  const old = (allergies: string) => ({ content: { blood_group: 'O+', genotype: 'Unknown', allergies }, updatedAt: null })
  it.each(['None', 'nil.', 'No', 'nothing', 'NKDA', 'nka', 'N/A', 'Not applicable', 'none known', 'no allergy', 'No Allergies',
    'No known allergy', 'no known allergies.', 'No known drug allergy', 'NO KNOWN DRUG ALLERGIES', 'no  known   allergies', 'No allergies known', '-', '?', '...',
    'NA', 'Allergies: none', 'No known drug and food allergies', 'I don’t have any allergies'])('is not printed: %s', async allergies => {
    await PAGES.Profile({ health: never, old: old(allergies) })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+']]))
  })

  // The list is hid-system's, for the whole text (oldTextsThatSayNone.ts). A blank card says "none" where a clinician reads "Unknown".
  it.each([['Unknown', 'Allergy', 'Unknown'], ['Not known.', 'Allergy', 'Not known.'], ['None, no known drug allergies', 'Allergies', 'See list'],
    ['Drug allergy\nNo', 'Allergies', 'See list'], ['102', 'Allergies', 'See list'], ['????', 'Allergies', 'See list'], ['NKDA, Penicillin', 'Allergies', 'See list'],
    ['No penicillin please', 'Allergies', 'See list'], ['No allergies, thank God', 'Allergies', 'See list']])('is printed where it isn’t only that: %j', async (allergies, label, printed) => {
    await PAGES.Profile({ health: never, old: old(allergies) })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], [label, printed]]))
    expect(within(card()).getByRole('button', { name: /, all allergies: / }).textContent).toContain(`all allergies: ${allergies}.`)
    expect((await opened()).text).toBe(allergies)
  })

  it.each(['NKDA', 'None', 'Nil', 'N/A', 'No known allergy', 'No known allergies'])('stays as they wrote it when the patient saved it here: %s', async allergies => {
    await PAGES.Profile({ health: { ...own, allergies }, old: OLD })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'B+'], ['Genotype', 'AA'], ['Allergy', allergies]]))
  })

  it.each(['NKDA, peanuts', 'No known drug allergies, peanuts', 'none known; latex', 'No, latex', 'Unknown and latex.'])(
    'beside an allergy the patient saved here, never stands in its place, and isn’t left out: %s', async allergies => {
    await PAGES.Profile({ health: { ...own, allergies }, old: OLD })
    await waitFor(() => expect(facts()).toEqual([['Blood', 'B+'], ['Genotype', 'AA'], ['Allergies', 'See list']]))
    expect((await opened()).text).toBe(allergies)
  })
})

/**
 * The front has room for about ten letters of the first allergy. Where it holds a word that says none, or turns round what
 * is said, those letters could read as no allergy: "See list" stands there, and the list has the whole text (Lane D).
 */
describe('the first allergy on the front of the card', () => {
  const LANE_D = ['No known allergies but reacts to latex', 'No known drug allergies. Allergic to peanuts', 'No allergies except penicillin',
    'Not allergic to penicillin but to septrin', 'Drug: none. Food: fish']

  describe.each(Object.entries(PAGES))('%s', (_page, open) => {
    it.each(LANE_D)('is “See list”, with the whole text in the list: %s', async allergies => {
      await open({ health: { ...own, allergies }, old: OLD })
      await waitFor(() => expect(facts()).toEqual([['Blood', 'B+'], ['Genotype', 'AA'], ['Allergies', 'See list']]))
      expect(card().textContent).toContain(`See list, all allergies: ${allergies}.`)
      expect(card().querySelector(`[title="${allergies}"]`)).toBeTruthy()
      expect(within(card()).getByRole('button', { name: /^See list, all allergies: / })).toBeTruthy()
      expect((await opened()).text).toBe(allergies)
    })

    it('is “See list” for one with a slip of the finger in it', async () => {
      const allergies = 'Nt allergic to food. Penicillin gives rash'
      await open({ health: { ...own, allergies }, old: OLD })
      await waitFor(() => expect(facts()[2]).toEqual(['Allergies', 'See list']))
      expect((await opened()).text).toBe(allergies)
    })

    it('is “See list” for an old answer too', async () => {
      await open({ health: never, old: { content: { blood_group: 'O+', allergies: LANE_D[0] }, updatedAt: null } })
      await waitFor(() => expect(facts()).toEqual([['Blood', 'O+'], ['Allergies', 'See list']]))
    })
  })

  it.each(['None, except latex', 'Not penicillin but septrin, peanuts, latex'])('has no number beside “See list”: %s', async allergies => {
    await PAGES.Profile({ health: { ...own, allergies }, old: OLD })
    await waitFor(() => expect(facts()[2]).toEqual(['Allergies', 'See list']))
    expect((await opened()).text).toBe(allergies)
  })

  it.each([['Penicillin, not amoxicillin', 'Allergies', 'Penicillin+1'], ['Penicillin, no others', 'Allergies', 'Penicillin+1'], ['Penicillin and sulfa drugs', 'Allergies', 'Penicillin+1'],
    ['Severe reaction to penicillin', 'Allergy', 'Severe reaction to penicillin']])('is printed where it says an allergy: %s', async (allergies, label, printed) => {
    await PAGES.Profile({ health: { ...own, allergies }, old: OLD })
    await waitFor(() => expect(facts()[2]).toEqual([label, printed]))
  })

  it.each([
    // Lane D's words, each by itself.
    'No allergy to eggs, I think', 'Not eggs', 'None to food', 'Nil to drugs', 'Never had one to eggs', 'Nothing but latex', 'NKA to food', 'NKDA. Latex', 'N/A for drugs',
    'Without reaction to eggs', 'All nuts except almonds', 'Eggs but only raw', 'Eggs: can eat them baked', 'Cannot take aspirin', 'I don’t tolerate aspirin', 'I didn\'t react to eggs',
    // The same words as people type them.
    'dont have any but latex', 'I dont react to eggs', 'I do\'nt react to eggs', 'I have\'nt any to food', 'I don"t react to eggs', 'I don t react to eggs', 'I do nt react to eggs', 'I dnt react to eggs',
    'I donot react to eggs', 'I havnt any to food', 'I don`t react', 'I don´t react', 'I don‘t react', 'I cant take aspirin', 'I can\'t take aspirin', 'Doesn’t tolerate milk', 'Hasn\'t any to food', 'Ain’t any',
    'N.K.D.A. Latex', 'N.K.D.A.Latex', 'n.k.a to food', 'N / A for drugs', 'NA for drugs', 'Non allergic to eggs', 'Non-allergic', 'Nonallergic to eggs', 'Noknown allergy to eggs', 'No-known allergies', 'NO\u00a0KNOWN DRUG ALLERGY TO EGGS',
    'Nill to drugs', 'Free of allergies apart from latex', 'Zero allergies, thank you', 'Negative for eggs', 'Allergies (no drugs)', '“No” to drugs', 'N\u200bo known allergy to eggs', 'Ｎｏ known allergy to eggs',
  ])('could read as none: %s', text => { expect(mayReadAsNone(text)).toBe(true) })

  it.each(['Penicillin', 'Peanuts', 'Ointment', 'Monday\'s soup', 'Donuts', 'Cow\'s milk', 'Cow’s milk', 'Lemon grass', 'Butter', 'Buttermilk', 'Canned fish', 'Cannabis', 'Cantaloupe', 'Nuts', 'Nutmeg',
    'Notes of perfume', 'Novalgin', 'Nonoxynol', 'Norfloxacin', 'Novocaine', 'Nickel', 'Nivaquine', 'Naproxen', 'Vitamin A', 'Vitamin A and zinc', 'Ant bites', 'Ants', 'Walnut', 'Coconut', 'Antibiotics', 'Wheat and rye',
    'Freesia', 'Septrin', 'Sulfa drugs', 'Seafood (prawns)', 'Dust', 'Penicillin 500mg', 'Exceptional heat', 'Contrast dye', 'Paint', 'Mint', 'Current bun', 'Plants', 'Was stung by a bee', 'Ìrẹsì', 'Groundnut'])(
    'is an allergy as it is written: %s', text => { expect(mayReadAsNone(text)).toBe(false) })

  it.each([
    // "No" and "not", with a letter too many, beside the right key, or an accent.
    'Noo allergies, latex', 'Nooo, only penicillin', 'N0 known allergies, penicillin', 'No1 allergy, latex', 'N0t allergic, latex', 'Nt allergic to food. Penicillin gives rash', 'Nt known, latex', 'Nto allergic, latex',
    'Nit allergic to food. Penicillin gives rash', 'Nott allergic, latex', 'Nò known allergies, latex', 'Nọ́ allergy, latex', 'N o known allergy, latex', 'Mo known allergies, latex', 'Ni known allergy, latex', 'Np allergies, latex',
    'On known allergies, latex', 'O known allergies, latex', 'O allergies, latex', 'N known allergies, latex', 'Nokown allergies, latex', 'Noany allergy, latex', 'Notany allergy, latex', 'Notatall, latex', 'Notapplicable, latex', 'N, latex', 'Y/N: N, latex',
    // "None", "nobody", "nil", "zero".
    'Nonne, latex', 'Nonee; latex', 'Nones, latex', 'N0ne, latex', 'Nonr, latex', 'Nane, latex', 'Nun, latex', 'Nome known, latex', 'Nome, latex', 'Noen, latex', 'Noone, latex', 'Nobody, latex', 'Nowhere, latex', 'Nul, latex', 'Null allergies, latex',
    'Niil, latex', 'Nils, latex', 'Zer0 allergies, latex', 'Ziro allergies, latex', 'Nada, latex',
    // "Nothing" and "never", also as they are spoken.
    'Nothin o. Only groundnut dey worry me', 'Noting dey do me, only chloroquine dey scratch me', 'Notin dey worry me, only groundnut', 'Nuttin, only groundnut', 'Nutin o, only crayfish', 'Nuthing, latex', 'Nuffin, latex', 'Nothng, latex', 'Nohting, latex',
    'Nthing, latex', 'Neva had any, only penicillin', 'I neva see am before, only groundnut', 'Nevr had any, latex', 'Neber had any, latex', 'At all, only beans', 'Hardly any, latex', 'Barely any, latex', 'Rarely, latex', 'Seldom any, latex',
    // "No" in one word.
    'Nah, latex', 'Naah just latex', 'Nahh, beans', 'Nay, latex', 'Naw, latex', 'Nop, latex', 'Nopes, latex',
    // The abbreviations.
    'NKFA. Penicillin gives me rash', 'NKMA, peanuts', 'NKEA, penicillin', 'NKDFA, latex', 'NKDAs, latex', 'NKAD, latex', 'NKD, latex', 'NK, latex', 'NDA, peanuts', 'NAD, peanuts', 'N K D A, penicillin', 'N K A, latex', 'N-K-D-A, latex', 'N/K/D/A latex',
    'N. K. D. A. latex', 'Neg. Latex', '-ve, latex', '\u2212ve, latex', '(-)ve, latex', 'Allergy-ve. Latex', 'Negativ, latex', 'Nagative to all, latex', 'Negetive, latex', 'Drugs: X, food: crayfish', 'Drugs X, Food crayfish',
    // Other words that say none, and "all is well".
    'Absent, latex', 'Denies any drug allergy. Fish gives rash', 'Denied, peanuts', 'Deny all, peanuts only', 'Unaware of any, latex maybe', 'Unallergic, latex', 'Inapplicable, latex', 'Alright, only beans', 'All right, only beans', 'Aright, beans', 'I dey alright, only beans',
    'Okey, beans', 'Kk, beans', 'Fyn, only beans', 'Cleared, beans', 'Fals, beans',
    // "Without", "don’t", "can’t".
    'W/o drug allergies. Fish gives rash', 'W/out allergies, beans', 'Witout allergy, beans', 'With out allergies, beans', 'Widout allergy, beans', 'Don have any, only latex', 'Dun have any, only latex', 'I didn react to any, latex', 'Cannt think of any, beans', 'Cnt think of any, beans',
  ])('is “See list” also where they shorten it, misspell it or write it as they speak: %j', text => { expect([allergiesOnFront(text), mayReadAsNone(text)]).toEqual([null, true]) })

  it('is “See list” for every one-letter slip after the first letter of the longer words', () => {
    const slips = (word: string) => [...word].slice(1).flatMap((letter, index) => {
      const start = word.slice(0, index + 1), end = word.slice(index + 2)
      return [start + end, `${start}${letter}${letter}${end}`, `${start}e${end}`, `${start}i${end}`, ...(end ? [start + end.charAt(0) + letter + end.slice(1)] : [])]
    })
    for (const [word, rest] of [['nothing', ' to food'], ['never', ' had any'], ['negative', ''], ['without', ' allergies'], ['cannot', ' think of any'], ['nobody', ''], ['nkda', '']] as const)
      for (const slip of slips(word)) expect([slip, allergiesOnFront(`${slip}${rest}, latex`), mayReadAsNone(`${slip}${rest}, latex`)]).toEqual([slip, null, true])
  })

  it.each([
    // That all is well, and thanks, before an allergy (Lane D's list).
    'I eat everything. Only snails', 'Anything is fine. Prawns only', 'I tolerate most food. Snails', 'Everything agrees with me. Snails', 'By the grace of God. Only latex', 'Thanks be to God. Latex', 'Thank you Jesus. Only latex', 'Alhamdulillah. Only latex', 'Alhamdulilahi, latex',
    'Insha Allah I am OK. Latex', 'Inshallah. Latex', 'Masha\u2019Allah. Latex', 'Mashallah. Latex', 'Praise the Lord. Latex', 'Glory. Latex', 'Hallelujah. Latex', 'Alleluia. Latex', 'Amen. Latex', 'Blessed. Latex', 'Jehovah did it. Latex', 'Ol\u00faw\u00e0 \u1e63\u00e9. Latex', 'Olorun. Latex',
    'Chukwu daalu. Latex', 'Chineke. Latex', 'Nagode. Latex', 'Imela. Latex', 'Dieu merci. Latex', 'I am fit. Latex only', 'Sound health. Latex', 'Perfect health, only latex', 'Immune to all. Latex', 'Body dey kampe. Latex', 'Gidigba. Latex', 'Hale and hearty, latex', 'Stable, latex', 'Excellent. Latex',
    'Lafiya lau. Latex', 'Alaafia ni. Latex', 'I am strong', 'I am very strong. Only latex', 'Strong body, latex',
    // "None", "not", "except" and "I don't know" in Hausa, Yoruba, Igbo and French.
    'Babu, sai kifi', 'Ba ni da shi. Kifi', 'Ba wani. Kifi', 'Ba komai. Kifi', 'A\u2019a. Kifi', 'Ban sani ba. Kifi', 'Sai kifi', 'K\u00f2 s\u00ed. \u1eb8ja', 'R\u00e1r\u00e1. \u1eb8ja', 'B\u1eb9\u0301\u1eb9\u0300 k\u1ecd\u0301. \u1eb8ja', 'K\u00ec\u00ed \u1e63e \u1eb9ja', 'K\u00ec \u00ed \u1e63e \u1eb9ja', 'L\u00e1\u00ecs\u00ed. \u1eb8ja', 'Lai si. Eja', '\u00c0fi \u1eb9ja', 'Ay\u00e0fi \u1eb9ja',
    'Mba, az\u1ee5', 'Enwegh\u1ecb m. Az\u1ee5', 'Onwegh\u1ecb. Az\u1ee5', '\u1ecc d\u1ecbgh\u1ecb. Az\u1ee5', 'Amagh\u1ecb m. Az\u1ee5', 'Ewezuga az\u1ee5', 'Aucune allergie. Latex', 'Aucun. Latex', 'Pas d\u2019allergie. Latex', 'Pas de souci. Latex', 'Pas une. Latex', 'Rien. Latex', 'Jamais. Latex', 'N\u00e9ant. Latex', 'Sans allergie. Latex',
    'Sauf le latex', 'Inconnue. Latex', 'Inconnu. Latex', 'Je ne sais pas. Latex',
    // A zero, or an o for one, in front of the word.
    '0 allergies. Only latex', 'O allergy only latex', '00 allergies. Latex', '0 reactions, latex', '0 problem. Latex', '0 drug allergies. Latex', 'O known food allergies. Latex',
    // That it isn't known.
    'Unsure. Maybe latex', 'Uncertain, latex', 'Untested. Latex', 'Undiagnosed. Latex', 'Unknown antibiotic', 'Unknown. Latex',
    // A name our wards write, with nothing after it but a "none": the words that say none decide, as they always have.
    'Mag: none', 'TT - nil', 'ATS: none', 'ATS, none', 'Anti: none', 'IV. Nil', 'Cough, none',
  ])('is \u201cSee list\u201d where they say that all is well, give thanks, or say none in their own language: %s', text => { expect([allergiesOnFront(text), mayReadAsNone(text)]).toEqual([null, true]) })

  it.each(['Strong perfume', 'Strong soap', 'Fits after chloroquine', 'Kosai', 'Banda', 'Baby oil', 'I dey react to Septrin', 'Afang soup', 'Penicillin unknown', 'Vitamin B 100 reaction', 'Perfume'])(
    'is still printed where those words are only part of another: %s', text => { expect(allergiesOnFront(text)).toEqual({ first: text, more: 0 }) })

  // Each begins like one of those words, or has one of them inside another.
  it.each(['Nut allergy', 'Nutmeg', 'Nutella', 'Noodles', 'Nettle', 'Nectarine', 'Neomycin', 'Nystatin', 'Nitrofurantoin', 'Nifedipine', 'Nadolol', 'Nalidixic acid', 'NSAIDs',
    'N-acetylcysteine', 'X-ray dye', 'X ray dye', 'Nkwobi', 'Nivea cream', 'Nail polish', 'Nonsteroidal drugs', 'Okra soup', 'Okpa', 'Okazi', 'Dundun', 'Wheat flour w/ oil', 'Denim', 'Alligator pepper',
    'Kiwi', 'Mosquito bites', 'Hepatitis B vaccine', 'Listerine', 'Vitamin D', 'Ibuprofen/diclofenac', 'Ẹ̀wà', 'Bathing soap', 'Clothing dye', 'Hay fever', 'Hot pepper', 'Cow dung smoke', 'Fish bone', 'Honey', 'Kola nut', 'Mothballs', 'Goat meat', 'Foods with milk', 'Drugs like penicillin', 'Allergic to penicillin'])(
    'is still printed where it only looks like one of those words: %s', text => { expect(allergiesOnFront(text)).toEqual({ first: text, more: 0 }) })

  // The words above can't be all there are, so only a name from the list is printed (Lane D's advice): one that is missing costs a tap.
  it.each(['PAS', 'Nono', 'Nono (fresh milk)', 'Saisai leaf', 'Sansevieria', 'Gracilaria', 'Gloriosa lily', 'Lordship cream', 'Hales milk', 'Mbanga soup', 'Babul gum', 'Group O plasma', 'Agrimony', 'Stables dust',
    'Noni juice', 'Neem leaves', 'Nan milk', 'Naan bread', 'Negram', 'N95 mask', 'Absinthe', 'Wonton', 'Cantu cream', 'Bone meal', 'Nose drops', 'Goodies biscuit', 'Wellness tea', 'Clearasil', 'Allegra', 'Dental paste', 'Nasal spray', 'Zerodol'])(
    'is \u201cSee list\u201d where the list doesn\u2019t have the name, though nothing in it says none: %s', text => { expect([allergiesOnFront(text), mayReadAsNone(text)]).toEqual([null, false]) })

  // Lane D's later names (health#517): what our wards write on a chart.
  it.each(['Crystalline penicillin', 'IV contrast', 'Cough syrup', 'TT injection', 'ATS', 'Mag sulph', 'Hydralazine', 'Lamotrigine', 'Anti tetanus serum',
    'IV contrast dye', 'Anti rabies', 'Sulph'])(
    'is printed, as a name our wards write: %s', text => { expect(allergiesOnFront(text)).toEqual({ first: text, more: 0 }) })

  it('counts the others where such a name comes first', () => {
    expect(allergiesOnFront('Crystalline penicillin, latex')).toEqual({ first: 'Crystalline penicillin', more: 1 })
  })

  // The words that may stand before such a name say nothing by themselves.
  it.each(['Crystalline', 'IV', 'Cough', 'Anti'])(
    'is “See list” where only the word before the name is there: %s', text => { expect([allergiesOnFront(text), mayReadAsNone(text)]).toEqual([null, false]) })

  it.each(['Nenhuma, latex', 'Hakuna, latex', 'Keine bekannt. Latex', 'Ninguna. Solo latex', 'Wala po, latex', 'Yok. Latex', 'Zip. Latex', 'I eat what I like, latex', 'Same as last time, latex', 'Ask my doctor, latex', 'See my old card. Latex', 'Father: latex',
    'Infection, latex', 'Pas penicilline', '0 penicillin', 'O penicillin', 'Blood group O, latex', 'Date: 2 May, latex', 'Yes, latex', 'Asdf'])(
    'is \u201cSee list\u201d where it starts with a word the list doesn\u2019t have, also in front of a name: %s', text => { expect([allergiesOnFront(text), mayReadAsNone(text)]).toEqual([null, false]) })

  it.each(['Penicillin no reaction', 'Penicillin: not allergic', 'Eggs are fine', 'Milk never worries me', 'Latex-free gloves', 'Eggs: can eat them baked', 'Penicillin:\nrash'])(
    'is \u201cSee list\u201d where what follows the name turns it round, or is on the next line: %j', text => { expect(allergiesOnFront(text)).toBeNull() })

  it.each([...MEDICINES, 'Raw eggs', 'Severe reaction to penicillin', 'Ground nuts', 'Sea food', 'Sea-food', 'P-Alaxin', 'Moi moi', 'Cow\u2019s milk', 'Bee stings', 'Hair dye', 'Anti-malaria drugs', '1. Latex', 'ANTIBIOTICS', 'P\u00e9nicilline',
    'Artemether/lumefantrine', 'Cefpirome', 'Sulfacetamide eye drops', 'Lumiracoxib'])('is printed where it starts with a name from the list: %s', text => { expect(allergiesOnFront(text)).toEqual({ first: text, more: 0 }) })

  it.each(['Penicilin', 'Penecillin', 'Pencillin', 'Penicillln', 'Peniclilin', 'Paracetemol', 'Ampliclox', 'Cloroquine', 'Chloroquin', 'Ciprofloxacine', 'Septrine', 'Ibuprophen', 'Flagil', 'Augumentin'])(
    'is printed with a slip in the name of a medicine: %s', text => { expect(allergiesOnFront(text)).toEqual({ first: text, more: 0 }) })

  it.each(['None', 'No known allergies', 'Unknown', 'NKDA.', 'no  known  allergy'])('stays as written where that is all they wrote: %s', text => { expect(mayReadAsNone(text)).toBe(false) })

  it.each(['None', 'none.', 'No known allergies', 'Unknown', 'Not known', 'N.K.D.A.', 'no  known  allergy', 'Allergies: none', 'Drug allergy - nil', 'I don’t have any allergies', 'No known drug and food allergies', '-'])(
    'is the patient’s own “none”, as they wrote it: %s', text => { expect(allergiesOnFront(text)).toEqual({ first: text, more: 0 }) })

  it.each([
    // A heading alone, with what says none after it, or on the next line.
    'Allergies:', 'Allergies', 'Drug allergy', 'DRUG ALLERGIES :', 'Drug allergy\nNo', 'Drug allergies:\nNone', 'Allergies:\nLatex\nEggs', 'Food allergy\r\nNo', '1. Allergies\nnone', 'Drug and food allergies: none',
    'Drugs and food: none', 'Food, drugs: none known', 'Known allergies, none', 'Alergies\nnil', 'Things I react to:\nlatex', 'My medicines and foods\nseptrin', 'Allergic to:\npenicillin',
    // The same in the patient's own words.
    'I am allergic to\nPenicillin', 'I’m allergic to\nPenicillin', 'Im allergic to\nPenicillin', 'My allergies are\nPenicillin', 'These are my allergies\nPenicillin', 'I have allergy to\nPenicillin', 'Drugs I react to\nSeptrin', 'I reacted to\nSeptrin', 'Foods I avoid\nBeans', 'What I should avoid\nBeans',
    'Allergies (if any)\nPenicillin', 'Drug reactions\nSeptrin', 'Do you have allergies?\nYes, penicillin', 'Patient is allergic to\nPenicillin', 'The following drugs\nSeptrin', 'Environmental\nDust',
    // What says none comes first, or later, or is all there is.
    'No allergies, thank God', 'Thank God, no allergies', 'NKDA, peanuts', 'Unknown, latex', 'None\nlatex', 'No\nallergies', 'None, none', 'By His grace, I have no allergies', 'Penicillin\nNone', 'Penicillin, Drug allergy: none',
    // It says that all is well, before an allergy.
    'I am fine, only latex', 'I am strong, only latex', 'I’m OK, but latex', 'Healthy; reacts to eggs', 'Thank God, only peanuts', 'Good health, latex', 'I am well, only eggs', 'Normal\nlatex', 'All clear, latex', 'Safe with drugs, latex', 'False, latex',
    // Nothing to read in it, or what an old account kept in a form of its own.
    '102', '????', ';,', '\u200b', '🥜', '{}', '{"name":""}', '{"drug":["Penicillin"],"food":"None"}', 'Dust, {"drug":"Latex"}', 'Eggs, ["Latex","Dust"]',
    '[null,"Penicillin"]', '[true,"Penicillin"]', '[null]', '[7,"Latex"]', '[[],"Latex"]', 'true, Penicillin', 'False, Penicillin', 'null, Penicillin',
  ])('is “See list”: %j', text => { expect(allergiesOnFront(text)).toBeNull() })

  it.each([['Penicillin', 'Penicillin', 0], ['peanuts', 'Peanuts', 0], ['Penicillin, not amoxicillin', 'Penicillin', 1], ['Penicillin, no others', 'Penicillin', 1], ['Penicillin, sulfa drugs and peanuts.', 'Penicillin', 2],
    ['Latex; latex, eggs', 'Latex', 1], ['Drug: fish\nfood allergies: none', 'Drug: fish', 1], ['Food colour', 'Food colour', 0], ['Drug allergy: penicillin', 'Drug allergy: penicillin', 0],
    // With line breaks each line is one.
    ['Eggs\u2028Milk\u0085Fish\u000bNuts', 'Eggs', 3], ['Eggs, milk\n\n', 'Eggs', 1], ['- eggs\r\n- nuts\r- milk', '- eggs', 2], [Array.from({ length: 24 }, (_, at) => `Herb ${at + 1}`).join('\n'), 'Herb 1', 23],
  ] as const)('is the first one with how many more there are: %j', (text, first, more) => { expect(allergiesOnFront(text)).toEqual({ first, more }) })

  // One line may then hold two of them, or one and what it does: how many there are isn't known (Lane D).
  it.each(['Penicillin, Septrin\nLatex', 'Latex\nPenicillin and Septrin', 'Latex\nEggs; milk', 'Penicillin, rash and swelling\nLatex, itching', '- eggs\r\n- nuts, all\r- milk', 'eggs,\nmilk;\nfish.',
    // Other ways to join two (Lane D's list), on a line among others.
    'Penicillin & Septrin\nLatex', 'Latex\nPenicillin + Septrin', 'Latex\nPenicillin/Septrin', 'Latex\nPenicillin | Septrin', 'Latex\nPenicillin. Septrin', 'Latex\nPenicillin\u060c Septrin', 'Latex\nPenicillin or Septrin', 'Latex\nPenicillin plus Septrin',
    'Latex\nPenicillin also Septrin', 'Latex\nPenicillin with Septrin', 'Latex\nPenicillin et Septrin', 'Latex\nPenicillin da Septrin', 'Latex\nPenicillin ati Septrin', 'Latex\nPenicillin \u00e0ti Septrin', 'Latex\nPenicillin na Septrin',
    // The same where all of it is on one line, which isn't split there.
    'Penicillin & Septrin', 'Penicillin + Septrin', 'Penicillin | Septrin', 'Penicillin or Septrin', 'Penicillin plus Septrin', 'Penicillin also Septrin', 'Penicillin et Septrin', 'Penicillin da Septrin', 'Penicillin ati Septrin', 'Penicillin \u00e0ti Septrin',
    'Penicillin na Septrin', 'Penicillin & Septrin, latex',
    Array.from({ length: 24 }, (_, at) => `Medicine ${at + 1}, a rash and a fever`).join('\n')])('is \u201cSee list\u201d, never a number too low, where a line may hold more than one: %j', text => { expect(allergiesOnFront(text)).toBeNull() })
})

describe('an old blood group and genotype', () => {
  const old = (blood_group: string, genotype: string) => ({ content: { blood_group, genotype, allergies: 'Penicillin' }, updatedAt: null })
  it.each([['0+', '1'], ['0', '+'], ['0 +', 'A5']])('are printed as written also with only a digit or a plus in them: %s, %s', async (blood, genotype) => {
    await PAGES.Profile({ health: never, old: old(blood, genotype) })
    await waitFor(() => expect(facts()).toEqual([['Blood', blood], ['Genotype', genotype], ['Allergy', 'Penicillin']]))
  })

  it.each(['don\'t know', 'Don’t know', 'dont know', 'I don\'t know.', 'I don’t know', 'i dont know', 'Not sure', 'not known', 'Unknown', '?', '-'])('are not printed where the patient didn’t know: %s', async text => {
    await PAGES.Profile({ health: never, old: old(text, text) })
    await waitFor(() => expect(facts()).toEqual([['Allergy', 'Penicillin']]))
  })

  it('are the only ones for which not knowing says nothing: at the allergies it is shown', async () => {
    await PAGES.Profile({ health: never, old: { content: { allergies: 'I don’t know' }, updatedAt: null } })
    await waitFor(() => expect(facts()).toEqual([['Allergies', 'See list']]))
    expect((await opened()).text).toBe('I don’t know')
  })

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
    // "AB-" alone on the first line would read as another blood group: it doesn't break at a hyphen.
    cleanup()
    await PAGES.Profile({ health: never, old: old('AB-positive, 2019', 'AS') })
    await waitFor(() => expect(card().querySelector('[title="AB-positive, 2019"]')?.textContent).toBe('AB\u2011positive, 2019'))
  })
})

describe('the list of allergies the card opens', () => {
  it('says where they come from, and what to do with old ones', async () => {
    const { view } = await PAGES.Profile({ health: never, old: OLD })
    await waitFor(() => expect(facts()).toHaveLength(3))
    await press(within(card()).getByRole('button', { name: /all allergies: Penicillin/ }))
    expect(within(screen.getByRole('dialog')).getByText('From your old Health ID account. Check it and save it in your profile.')).toBeTruthy()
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

  describe('where an old answer is longer than the 1,000 characters that fit', () => {
    const whole = `Penicillin, ${'x'.repeat(988)}peanuts, latex`
    const AGAIN = 'Write every allergy again in this box, in fewer words. Don’t leave one out.'
    // Lane D's words for the missing tick, over what was written and over an empty box.
    const TICK_IT = 'Tick “I have written every allergy I have.” under your allergies. Then save again.'
    const WRITE_FIRST = 'Write every allergy in the Allergies box, then tick “I have written every allergy I have.” If you have no allergy, leave the box empty and tick it. Then save again.'
    const tick = (shown: ReturnType<typeof within>) => shown.getByRole('checkbox', { name: 'I have written every allergy I have.' }) as HTMLInputElement
    const write = (shown: ReturnType<typeof within>, label: string, value: string) => { fireEvent.change(shown.getByLabelText(label), { target: { value } }) }
    const opened = async (content: Record<string, string>, health: HealthProfile = never) => {
      const saves: unknown[] = []
      await renderPortal(<ProfilePage />, gateway({ health, old: { content, updatedAt: null } }, (path, method, body) => {
        if (path !== HEALTH || method !== 'PUT') return problem(404, 'NOT_FOUND', path)
        const { expectedVersion, ...fields } = body as HealthProfile & { expectedVersion: number }
        saves.push(fields)
        return json({ ...health, ...fields, rowVersion: expectedVersion + 1, updatedAt: '2026-12-29T10:00:00.000Z' })
      }), {}, { parityB3: true })
      const shown = await form()
      await shown.findByLabelText('Allergies')
      return { shown, saves, save: () => press(shown.getByRole('button', { name: 'Save health information' })) }
    }
    const sent = (fields: object) => { const { rowVersion: _v, updatedAt: _u, ...rest } = { ...never, ...fields }; return rest }

    it('starts with an empty box, says so at it, and shows the whole old text', async () => {
      const { shown } = await opened({ allergies: whole })
      const box = shown.getByLabelText<HTMLTextAreaElement>('Allergies')
      expect(box.value).toBe('')
      expect(shown.getByText('Filled in from your old Health ID account, where it fits. Check it, then save to keep it.')).toBeTruthy()
      const said = document.getElementById('health-allergies-old')!
      expect(said.textContent).toBe(`Your old Health ID kept more about your allergies than fits here. All of it is shown below. ${AGAIN}`)
      expect(box.getAttribute('aria-describedby')!.split(' ')).toContain(said.id)
      expect(shown.getByRole('region', { name: 'Allergies on your old Health ID' }).textContent).toBe(whole)
      expect(shown.getByText('Until you save, doctors and nurses still see the old text. After you save, they see only what you wrote here.')).toBeTruthy()
      expect(tick(shown).checked).toBe(false)
    })

    it('leaves one that fits, or says nothing, as it was', async () => {
      const { shown } = await opened({ allergies: 'y'.repeat(1000), current_medications: `${'z'.repeat(1000)}   `, medical_notes: '-'.repeat(1200) })
      expect(shown.getByLabelText<HTMLTextAreaElement>('Allergies').value).toBe('y'.repeat(1000))
      expect(shown.getByLabelText<HTMLTextAreaElement>('Current medications').value).toBe('z'.repeat(1000))
      expect(shown.queryByText(/kept more/)).toBeNull()
      expect(shown.queryByRole('checkbox')).toBeNull()
    })

    it.each([
      ['only a blood group is chosen', (shown: ReturnType<typeof within>) => { fireEvent.change(shown.getByLabelText('Blood group'), { target: { value: 'O+' } }) }, WRITE_FIRST],
      ['the allergies are written and not ticked', (shown: ReturnType<typeof within>) => write(shown, 'Allergies', 'Penicillin'), TICK_IT],
    ])('saves nothing where %s, and says why at the button', async (_what, change, why) => {
      const { shown, saves, save } = await opened({ allergies: whole, blood_group: 'A+' })
      change(shown)
      await save()
      expect(saves).toEqual([])
      // The reason stands at the button, which keeps the focus: nothing moves away from under the patient.
      expect(document.activeElement).toBe(shown.getByRole('button', { name: 'Save health information' }))
      for (const at of [tick(shown), shown.getByLabelText('Allergies')]) expect(at.getAttribute('aria-describedby')!.split(' ')).toContain(shown.getByText(why).closest('[id]')!.id)
      fireEvent.click(tick(shown))
      expect(shown.queryByText(why)).toBeNull()
    })

    it('says what is missing for the box as it stands now: written in or emptied while the message is there', async () => {
      const { shown, saves, save } = await opened({ allergies: whole })
      await save()
      const said = () => shownText(document.getElementById('health-error')!)
      expect(said()).toBe(WRITE_FIRST)
      write(shown, 'Allergies', 'Penicillin')
      expect(said()).toBe(TICK_IT)
      write(shown, 'Allergies', ' \n\u200b')
      expect(said()).toBe(WRITE_FIRST)
      write(shown, 'Allergies', 'Latex')
      await save()
      expect(said()).toBe(TICK_IT)
      expect(saves).toEqual([])
    })

    it('saves what was written once it is ticked, and says no more of the old text', async () => {
      const { shown, saves, save } = await opened({ allergies: whole, blood_group: 'O+' })
      write(shown, 'Allergies', 'Penicillin, peanuts, latex')
      fireEvent.click(tick(shown))
      await save()
      await waitFor(() => expect(saves).toEqual([sent({ bloodGroup: 'O+', allergies: 'Penicillin, peanuts, latex' })]))
      await waitFor(() => expect(shown.queryByText(AGAIN)).toBeNull())
      expect(shown.queryByRole('checkbox')).toBeNull()
    })

    it('asks before an empty box is saved as no allergies, tick or not', async () => {
      const { shown, saves, save } = await opened({ allergies: whole })
      fireEvent.click(tick(shown))
      await save()
      const asked = within(await screen.findByRole('dialog', { name: 'Your old Health ID lists allergies. Save that you have none?' }))
      expect(asked.getByText('After you save, your old list of allergies no longer counts.')).toBeTruthy()
      expect(asked.queryByText(/see only what you wrote/)).toBeNull()
      // The way back is the button that stands out, and focus is on neither answer but on Close, which goes back too.
      expect(asked.getByRole('button', { name: 'Go back' }).className).toContain('bg-primary-gradient')
      expect(asked.getByRole('button', { name: 'Yes, I have none' }).className).not.toContain('bg-primary-gradient')
      expect(document.activeElement).toBe(asked.getByRole('button', { name: 'Close' }))
      expect(saves).toEqual([])
      await press(asked.getByRole('button', { name: 'Go back' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(saves).toEqual([])
      await waitFor(() => expect(document.activeElement).toBe(shown.getByLabelText('Allergies')))
      await save()
      await press(await screen.findByRole('button', { name: 'Yes, I have none' }))
      await waitFor(() => expect(saves).toEqual([sent({})]))
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it.each([' \n ', '-', '.', '?', '\u200b', 'None'])('asks also where the box holds only %j', async nothing => {
      const { shown, saves, save } = await opened({ allergies: whole })
      write(shown, 'Allergies', nothing)
      fireEvent.click(tick(shown))
      await save()
      expect(await screen.findByRole('dialog', { name: 'Your old Health ID lists allergies. Save that you have none?' })).toBeTruthy()
      expect(saves).toEqual([])
      const close = () => act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
      // The second tap of a double one on Save lands beside the question, and Enter held on Save presses its Close: neither ends it unread.
      await close()
      expect(screen.getByRole('dialog')).toBeTruthy()
      const now = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1_000)
      try {
        await close()
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(saves).toEqual([])
        expect(document.activeElement).toBe(shown.getByLabelText('Allergies'))
      } finally { now.mockRestore() }
    })

    it('asks nothing of an old allergy where health information was saved here before', async () => {
      const { shown, saves, save } = await opened({ allergies: 'Penicillin' }, { ...never, allergies: 'Latex', rowVersion: 3, updatedAt: '2026-12-20T09:00:00.000Z' })
      write(shown, 'Allergies', '')
      await save()
      await waitFor(() => expect(saves).toHaveLength(1))
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it.each(['', ' \n ', 'None'])('asks also where an old allergy that fits was taken out and the box holds only %j', async nothing => {
      const { shown, saves, save } = await opened({ allergies: ' Penicillin\n', blood_group: 'O+' })
      write(shown, 'Allergies', nothing)
      await save()
      const asked = within(await screen.findByRole('dialog', { name: 'Your old Health ID lists allergies. Save that you have none?' }))
      // The box doesn't show it any more, so the question does.
      expect(asked.getByText('Your old Health ID has “Penicillin”.')).toBeTruthy()
      expect(asked.getByText('After you save, your old list of allergies no longer counts.')).toBeTruthy()
      // Both are said as the question opens, in that order.
      expect((screen.getByRole('dialog').getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent))
        .toEqual(['Your old Health ID has “Penicillin”.', 'After you save, your old list of allergies no longer counts.'])
      expect(saves).toEqual([])
      await press(asked.getByRole('button', { name: 'Go back' }))
      expect(screen.queryByRole('dialog')).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(shown.getByLabelText('Allergies')))
      expect(saves).toEqual([])
      await save()
      await press(await screen.findByRole('button', { name: 'Yes, I have none' }))
      await waitFor(() => expect(saves).toEqual([sent({ bloodGroup: 'O+', allergies: nothing.trim() || null })]))
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it.each([
      ['left as it is', { allergies: 'Penicillin' }, null],
      ['changed', { allergies: 'Penicillin' }, 'Latex'],
      ['never there', {}, null],
      ['only that there is none', { allergies: 'None' }, ''],
      ['a longer way to say that there is none', { allergies: 'No known drug allergies' }, ''],
      ['a dash for none', { allergies: '-' }, ''],
      ['N/A for none', { allergies: 'N/A' }, ''],
      ['nothing but spaces and a new line', { allergies: ' \n ' }, ''],
      ['of something else, taken out', { allergies: 'Latex', current_medications: 'Metformin' }, null],
    ])('doesn’t ask where the old answer was %s', async (_what, content: Record<string, string>, written) => {
      const { shown, saves, save } = await opened({ blood_group: 'O+', ...content })
      if (written !== null) write(shown, 'Allergies', written)
      if (content.current_medications) write(shown, 'Current medications', '')
      await save()
      await waitFor(() => expect(saves).toHaveLength(1))
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it.each([['long', whole], ['short', 'Penicillin']])('asks nothing more of a %s old allergy once a save made somewhere else is shown', async (size, text) => {
      const read = (data: HealthProfile) => ({ data, error: null, loading: false, reload: async () => undefined, replace: () => undefined })
      const old = { content: { allergies: text }, updatedAt: null }
      function SavedElsewhere() {
        const [data, setData] = useState(never)
        return <><button type="button" onClick={() => setData(own)}>Saved elsewhere</button><HealthInformationCard resource={read(data)} fromHid1={old} /></>
      }
      await renderPortal(<SavedElsewhere />, gateway({ health: never, old: null }), {}, { parityB3: true })
      const other = screen.getByRole('button', { name: 'Saved elsewhere' })
      if (size === 'long') fireEvent.click(tick(within(document.body)))
      else write(within(document.body), 'Allergies', '')
      await press(screen.getByRole('button', { name: 'Save health information' }))
      expect(screen.getByRole('dialog')).toBeTruthy()
      await press(other)
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('doesn’t take the second click of a double one on Save, or one too soon to have read it, for the answer', async () => {
      const long = 'w'.repeat(1001)
      const { saves, save } = await opened({ allergies: 'Latex', current_medications: long, chronic_conditions: long })
      const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
      try {
        await save()
        const click = (at: number, detail: number) => { now.mockReturnValue(at); fireEvent.click(screen.getByRole('button', { name: /^Yes, I (take|have) none$/ }), { detail }) }
        click(10_250, 2); click(10_300, 1); click(11_500, 2)
        const medicines = { name: 'Your old Health ID lists medicines. Save that you take none?' }
        expect(screen.getByRole('dialog', medicines)).toBeTruthy()
        click(12_000, 1)
        // Two quick taps: the second is not the answer to the next question, which opens in the same place.
        expect(screen.queryByRole('dialog', medicines)).toBeNull()
        click(12_200, 1)
        expect(screen.getByRole('dialog', { name: 'Your old Health ID lists long-term conditions. Save that you have none?' })).toBeTruthy()
        expect(saves).toEqual([])
        click(13_000, 1)
        await waitFor(() => expect(saves).toEqual([sent({ allergies: 'Latex' })]))
      } finally { now.mockRestore() }
    })

    it.each([['Allergies', 'allergies'], ['Current medications', 'current_medications']])('holds all that is pasted in %s, and saves nothing until it is short enough', async (label, field) => {
      const { shown, saves, save } = await opened({ [field]: whole })
      const box = shown.getByLabelText<HTMLTextAreaElement>(label)
      // The browser would cut a paste there without a word.
      expect(box.hasAttribute('maxlength')).toBe(false)
      write(shown, label, whole)
      expect(box.value).toBe(whole)
      if (field === 'allergies') fireEvent.click(tick(shown))
      // Said right under the box: below the whole old text it would be off the screen.
      const count = shown.getByText(`This has ${whole.length.toLocaleString('en-NG')} characters. Up to 1,000 can be saved.`)
      expect(box.nextElementSibling).toBe(count)
      expect(box.getAttribute('aria-describedby')!.split(' ')).toContain(count.id)
      // Spaces and empty lines at the ends are not sent, so they don't count.
      write(shown, label, `${whole} \n\n `)
      expect(box.nextElementSibling!.textContent).toBe(`This has ${whole.length.toLocaleString('en-NG')} characters. Up to 1,000 can be saved.`)
      write(shown, label, whole)
      await save()
      expect(saves).toEqual([])
      expect(shown.getByText('This is too long to save. Shorten the longer answers, then save again.')).toBeTruthy()
      expect(box.getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(box)
      write(shown, label, 'Penicillin, peanuts, latex')
      expect(shown.queryByText(/^This has /)).toBeNull()
      // Shortened, it is no longer what the tick was given for.
      if (field === 'allergies') { expect(tick(shown).checked).toBe(false); fireEvent.click(tick(shown)) }
      await save()
      await waitFor(() => expect(saves).toHaveLength(1))
    })

    it('takes a tick only for the old text it was given for', async () => {
      const resource = { data: never, error: null, loading: false, reload: async () => undefined, replace: () => undefined }
      const first = { content: { allergies: whole }, updatedAt: null }, second = { content: { allergies: `${whole}, bees` }, updatedAt: null }
      function ReadAgain() {
        const [old, setOld] = useState(first)
        return <><button type="button" onClick={() => setOld(second)}>Read again</button><HealthInformationCard resource={resource} fromHid1={old} /></>
      }
      const { sent: requests } = await renderPortal(<ReadAgain />, gateway({ health: never, old: null }), {}, { parityB3: true })
      // Outside the profile page the section is open.
      const shown = within(document.body)
      fireEvent.click(tick(shown))
      expect(tick(shown).checked).toBe(true)
      await press(screen.getByRole('button', { name: 'Read again' }))
      expect(shown.getByRole('region', { name: 'Allergies on your old Health ID' }).textContent).toBe(`${whole}, bees`)
      expect(tick(shown).checked).toBe(false)
      write(shown, 'Allergies', 'Penicillin')
      await press(shown.getByRole('button', { name: 'Save health information' }))
      expect(shown.getByText(TICK_IT)).toBeTruthy()
      expect(requests.filter(request => request.method === 'PUT')).toEqual([])
    })

    it.each([
      ['a name is taken out', 'Penicillin, latex', false],
      ['one is put in place of another', 'Penicillin, latex, eggs', false],
      ['a name is taken out that another one begins with', 'Penicillin, peanuts, latex', false],
      ['all is taken out', '', false],
      ['one is added', 'Penicillin, bees, peanuts, pea, latex', true],
      ['one is written to its end', 'Penicillin, peanuts, peas, latex', true],
      ['only commas and lines change', 'Penicillin\npeanuts\npea\nlatex\n', true],
    ])('keeps the tick only while all it was given for stands there: %s', async (_what, after, stays) => {
      const { shown, saves, save } = await opened({ allergies: whole })
      write(shown, 'Allergies', 'Penicillin, peanuts, pea, latex')
      fireEvent.click(tick(shown))
      write(shown, 'Allergies', after)
      expect(tick(shown).checked).toBe(stays)
      await save()
      expect(saves).toHaveLength(stays ? 1 : 0)
      expect(shown.queryByText(after === '' ? WRITE_FIRST : TICK_IT) !== null).toBe(!stays)
      if (stays) return
      // Put back, it is still the patient who says so.
      write(shown, 'Allergies', 'Penicillin, peanuts, pea, latex')
      expect(tick(shown).checked).toBe(false)
      fireEvent.click(tick(shown))
      await save()
      await waitFor(() => expect(saves).toHaveLength(1))
    })

    it.each([
      // The letters of the first are all in the second, in their order.
      ['Rice', 'Rash from insect bites, cassava, eggs', false], ['Egg', 'Everything with groundnut: gari', false], ['Penicillin, egg', 'Penicillin, everything with groundnut: gari', false],
      // Also where it begins and ends as the first does.
      ['Fish', 'Flour, radish', false], ['Fish, latex', 'Flour, radish, latex', false],
      // What was written still stands there.
      ['Rice', 'Rice, latex', true], ['Rice', 'Latex, rice, Rice', true], ['Latex, eggs', 'Latex, elastic, eggs', true], ['Penicilin, eggs', 'Penicillin, eggs', true], ['Pea', 'Peanut', true], ['Pea nuts', 'Peanuts', true], ['Rice, eggs', 'Rice\neggs\n', true],
    ])('with one paste over %j: %j', async (before, after, stays) => {
      const { shown, saves, save } = await opened({ allergies: whole })
      write(shown, 'Allergies', before)
      fireEvent.click(tick(shown))
      write(shown, 'Allergies', after)
      expect(tick(shown).checked).toBe(stays)
      await save()
      expect(saves).toHaveLength(stays ? 1 : 0)
      expect(shown.queryByText(TICK_IT) !== null).toBe(!stays)
    })

    it.each([['', 'P'], ['', 'Penicillin'], ['', 'None'], ['', '102'], ['-', 'Penicillin'], ['None', 'None, latex'], [' \n', 'no']])(
      'takes away a tick given where nothing was written (%j), as soon as something is: %j', async (before, after) => {
      const { shown, saves, save } = await opened({ allergies: whole })
      write(shown, 'Allergies', before)
      fireEvent.click(tick(shown))
      expect(tick(shown).checked).toBe(true)
      write(shown, 'Allergies', after)
      expect(tick(shown).checked).toBe(false)
      await save()
      expect(saves).toEqual([])
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(shown.getByText(TICK_IT)).toBeTruthy()
    })

    it('keeps a tick over an empty box while nothing is written, needs it before the question, and takes it away after “Go back”', async () => {
      const { shown, saves, save } = await opened({ allergies: whole })
      await save()
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(shown.getByText(WRITE_FIRST)).toBeTruthy()
      fireEvent.click(tick(shown))
      write(shown, 'Allergies', ' \n')
      expect(tick(shown).checked).toBe(true)
      await save()
      await press(within(await screen.findByRole('dialog', { name: 'Your old Health ID lists allergies. Save that you have none?' })).getByRole('button', { name: 'Go back' }))
      expect(tick(shown).checked).toBe(true)
      write(shown, 'Allergies', 'Penicillin')
      expect(tick(shown).checked).toBe(false)
      await save()
      expect(saves).toEqual([])
      fireEvent.click(tick(shown))
      await save()
      await waitFor(() => expect(saves).toEqual([sent({ allergies: 'Penicillin' })]))
    })

    it.each([
      ['current_medications', 'Your old Health ID lists medicines. Save that you take none?', 'Yes, I take none', 'After you save, your old list of medicines no longer counts.'],
      ['chronic_conditions', 'Your old Health ID lists long-term conditions. Save that you have none?', 'Yes, I have none', 'After you save, your old list of conditions no longer counts.'],
      ['medical_notes', 'Your old Health ID has notes for your healthcare providers. Save without any?', 'Yes, save without notes', 'After you save, your old notes no longer count.'],
    ])('says under the question what the answer does to the old %s', async (field, ask, yes, after) => {
      const { save } = await opened({ allergies: 'Latex', [field]: 'w'.repeat(1001) })
      await save()
      const asked = within(await screen.findByRole('dialog', { name: ask }))
      expect(asked.getByText(after)).toBeTruthy()
      expect(asked.getByRole('button', { name: 'Go back' }).className).toContain('bg-primary-gradient')
      expect(asked.getByRole('button', { name: yes }).className).not.toContain('bg-primary-gradient')
    })

    it('needs no tick for the other answers, and asks about each one left empty', async () => {
      const long = 'w'.repeat(1001)
      const { shown, saves, save } = await opened({ allergies: 'Latex', current_medications: long, chronic_conditions: long, medical_notes: long })
      expect(shown.queryByRole('checkbox')).toBeNull()
      expect(document.getElementById('health-currentMedications-old')!.textContent)
        .toBe('Your old Health ID kept more about your medicines than fits here. All of it is shown below. Write every medicine you take now in this box, with the dose if you know it. Don’t leave one out.')
      expect(document.getElementById('health-chronicConditions-old')!.textContent)
        .toBe('Your old Health ID kept more about your long-term conditions than fits here. All of it is shown below. Write every condition again in this box, in fewer words. Don’t leave one out.')
      expect(document.getElementById('health-medicalNotes-old')!.textContent)
        .toBe('Your old Health ID kept more notes for your healthcare providers than fit here. All of it is shown below. Write everything again in this box, in fewer words.')
      expect(shown.queryByText(/still see the old text/)).toBeNull()
      write(shown, 'Current medications', 'Metformin')
      await save()
      await press(within(await screen.findByRole('dialog', { name: 'Your old Health ID lists long-term conditions. Save that you have none?' })).getByRole('button', { name: 'Yes, I have none' }))
      expect(saves).toEqual([])
      await press(within(await screen.findByRole('dialog', { name: 'Your old Health ID has notes for your healthcare providers. Save without any?' })).getByRole('button', { name: 'Yes, save without notes' }))
      await waitFor(() => expect(saves).toEqual([sent({ allergies: 'Latex', currentMedications: 'Metformin' })]))
    })
  })

  it('says an old blood group or genotype that isn’t one of the choices, so that it isn’t lost unseen', async () => {
    await PAGES.Profile({ health: never, old: { content: { blood_group: 'O, Rhesus not known', genotype: 'Unknown', allergies: 'Penicillin' }, updatedAt: null } })
    const shown = await form()
    const blood = await shown.findByLabelText<HTMLSelectElement>('Blood group')
    expect(blood.value).toBe('')
    expect(blood.getAttribute('aria-describedby')).toBe(shown.getByText('Your old Health ID has “O, Rhesus not known”. Choose yours if you know it.').closest('[id]')!.id)
    expect(shown.getByLabelText('Genotype').hasAttribute('aria-describedby')).toBe(false)
  })

  it.each(['0+', '0 +', ' 0+\n'])('says one with only a digit and a plus too (%j), which the card prints as it is written', async text => {
    await PAGES.Profile({ health: never, old: { content: { blood_group: text, genotype: text, allergies: 'Penicillin' }, updatedAt: null } })
    const shown = await form()
    const blood = await shown.findByLabelText<HTMLSelectElement>('Blood group')
    for (const at of [blood, shown.getByLabelText<HTMLSelectElement>('Genotype')]) {
      expect(at.value).toBe('')
      expect(document.getElementById(at.getAttribute('aria-describedby')!)!.textContent).toBe(`Your old Health ID has “${text.trim()}”. Choose yours if you know it.`)
    }
  })

  it.each(['-', '?', 'Unknown'])('says nothing of an old blood group that says nothing (%j)', async text => {
    await PAGES.Profile({ health: never, old: { content: { blood_group: text, allergies: 'Penicillin' }, updatedAt: null } })
    const shown = await form()
    expect((await shown.findByLabelText('Blood group')).hasAttribute('aria-describedby')).toBe(false)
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
      await waitFor(() => expect(within(card()).queryByText(UNAVAILABLE)).toBeNull())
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

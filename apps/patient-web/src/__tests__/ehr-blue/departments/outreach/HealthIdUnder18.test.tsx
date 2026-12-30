import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { aSecondLater, clockBack, renderDept } from '../harness'
import {
  CLAIM_CODE_LOST, CLAIM_CODE_ON_SLIP, CREATE_UNANSWERED, forgetUnservedHealthIdWays, HEALTH_ID_PROBLEMS, MADE_BEFORE, NOT_UNDER_18_YET,
} from '../../../../ehr-blue/departments/outreach/CreateHealthId'
import { AGE_HEALTH_ID_EXISTS } from '../../../../ehr-blue/departments/outreach/correctAge'
import { GUARDIAN_MUST_AGREE, OPEN_WHEN_SENT } from '../../../../ehr-blue/departments/outreach/GetHealthIdNow'
import { forgetLastReadChecks } from '../../../../ehr-blue/departments/outreach/HealthChecks'
import { memoryChecksStore, memoryQueueStore, setOutreachChecksStore, setOutreachQueueStore } from '../../../../ehr-blue/departments/outreach/offlineQueue'
import { Outreach } from '../../../../ehr-blue/departments/outreach/Outreach'
import { GET_HEALTH_ID_LATER_MINOR, KEEP_SLIP, KEEP_SLIP_MINOR, NONE_HERE_MINOR } from '../../../../ehr-blue/departments/outreach/OutreachSlip'
import { forgetOutreachServed } from '../../../../ehr-blue/departments/outreach/outreachServed'
import { forgetOutreachTab } from '../../../../ehr-blue/departments/outreach/tabMemory'

/*
 * A Health ID for someone under 18 at an outreach (owner, 30 Dec 2026), played through the whole Outreach page against a
 * stand-in for Health ID that makes them, and corrects ages, as agreed for outreach-api. Fictional data only.
 */

const place = vi.hoisted(() => ({ roles: ['outreach_volunteer'] }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => staffContext(fakeFacility(['outreach.campaign.read', 'outreach.registration.read', 'outreach.registration.write'],
      { id: 'group-1', name: 'Ajegunle Health Volunteers', roles: place.roles })),
  }
})
const api = vi.hoisted(() => ({
  outreachCampaigns: vi.fn(), outreachCampaignMembers: vi.fn(), outreachCasesPage: vi.fn(), outreachCampaignGovernance: vi.fn(), outreachCampaignStaff: vi.fn(),
  outreachInvitations: vi.fn(), outreachScreening: vi.fn(), createOutreachCase: vi.fn(), correctOutreachAge: vi.fn(),
  createUnverifiedOutreachHealthId: vi.fn(), startOutreachHealthId: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))

const NAME = 'Kemi Balogun'
const CAMPAIGN = { id: 'campaign-1', name: 'Ajegunle health week', status: 'active', services: ['registration'], startsAt: '2026-11-01T00:00:00.000Z', endsAt: null, rowVersion: 2 }
const PERSON = { id: 'case-1', campaignId: 'campaign-1', status: 'identity_resolution_pending', fullName: NAME, sex: 'female', ageYears: 8, temporaryPatientId: 'tmp_1',
  createdAt: '2026-12-29T09:00:00.000Z', rowVersion: 1, hasScreening: false, healthId: null as string | null, healthIdStatus: null as string | null }
type Person = typeof PERSON & { possibleDuplicate?: boolean }
const problem = (status: number, code: string, details?: Record<string, unknown>) => new HidApiError(status, 'x', { code, ...(details ? { details } : {}) })
const NO_SIGNAL = problem(0, 'NETWORK_ERROR')
const CODE = 'K7Q-4MZ'

/** Health ID, standing in: what it holds, and whether it makes Health IDs for under-18s yet. */
const health = { person: PERSON as Person, under18: true, guardian: true }
/** Makes the Health ID, whether or not its answer arrives. */
function make() {
  const { person } = health
  const minor = person.ageYears < 18
  if (person.healthId) throw problem(409, 'OUTREACH_HEALTH_ID_ALREADY_CREATED', { healthId: person.healthId })
  if (minor && !health.under18) throw problem(422, 'OUTREACH_HEALTH_ID_UNDER_18')
  if (minor && !health.guardian) throw problem(422, 'OUTREACH_GUARDIAN_REQUIRED')
  health.person = { ...person, healthId: 'HID-AB12CD', healthIdStatus: minor ? 'made' : 'unclaimed' }
  return { healthId: 'HID-AB12CD', claimCode: minor ? null : CODE, claimExpiresAt: minor ? null : '2027-06-28T12:00:00.000Z', registration: health.person }
}

let print: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.clearAllMocks()
  place.roles = ['outreach_volunteer']
  forgetUnservedHealthIdWays()
  forgetOutreachServed()
  forgetLastReadChecks()
  forgetOutreachTab()
  sessionStorage.clear()
  localStorage.clear()
  print = vi.fn()
  vi.stubGlobal('print', print)
  setOutreachQueueStore({ ...memoryQueueStore(), durable: true })
  setOutreachChecksStore({ ...memoryChecksStore(), durable: true })
  Object.assign(health, { person: PERSON, under18: true, guardian: true })
  api.outreachCampaigns.mockResolvedValue([CAMPAIGN])
  // As Outreach does: only the answer to a registration says whether it may be a duplicate, never the list.
  api.outreachCasesPage.mockImplementation(async () => ({ items: [{ ...health.person, possibleDuplicate: undefined }], nextCursor: null }))
  api.outreachCampaignGovernance.mockResolvedValue({ rule: 'campaign_admins', organiserStatus: 'unverified' })
  api.outreachCampaignMembers.mockResolvedValue([{ id: 'm-1', campaignId: 'campaign-1', membershipId: 'membership-demo-1', role: 'enumerator', createdAt: '2026-11-01T00:00:00.000Z' }])
  api.outreachCampaignStaff.mockResolvedValue({ yourRole: 'enumerator', people: [] })
  api.outreachInvitations.mockResolvedValue({ members: [], invitations: [] })
  api.outreachScreening.mockResolvedValue({ screening: null })
  api.createUnverifiedOutreachHealthId.mockImplementation(async () => make())
  api.createOutreachCase.mockImplementation(async (_facility: string, input: { ageYears: number }) => {
    health.person = { ...health.person, ageYears: input.ageYears }
    return health.person
  })
  api.correctOutreachAge.mockImplementation(async (_facility: string, _case: string, input: { ageYears: number }) => {
    if (health.person.ageYears >= 18 && input.ageYears < 18 && health.person.healthIdStatus === 'verified') throw problem(409, 'OUTREACH_AGE_HEALTH_ID_EXISTS')
    health.person = { ...health.person, ageYears: input.ageYears, rowVersion: health.person.rowVersion + 1 }
    return health.person
  })
})
afterEach(() => { clockBack(); vi.unstubAllGlobals() })

const press = async (button: HTMLElement) => { aSecondLater(); await act(async () => { fireEvent.click(button) }) }
const fill = (box: HTMLElement, value: string) => { act(() => box.focus()); fireEvent.change(box, { target: { value } }) }
const card = () => screen.getByRole('region', { name: 'Create Health ID' })
const create = () => within(card()).queryByRole('button', { name: 'Create Health ID' })
const page = () => document.body.textContent ?? ''
const slip = () => document.querySelector<HTMLElement>('[data-outreach-slip]')!.textContent ?? ''
/** Nothing to choose or tick, no claim code, no sign-up QR code. */
function nothingForAnAdult() {
  expect(within(card()).queryByRole('checkbox')).toBeNull()
  expect(within(card()).queryByRole('radio')).toBeNull()
  expect(page()).not.toMatch(/claim code|this code/i)
  expect(page()).not.toContain(CODE)
  expect(screen.queryByRole('img', { name: /QR code/, hidden: true })).toBeNull()
}

async function openPerson(fields: Partial<Person> = {}) {
  health.person = { ...PERSON, ...fields }
  renderDept(<Outreach />)
  await press(await screen.findByRole('button', { name: new RegExp(NAME) }))
  await screen.findByRole('heading', { level: 1, name: NAME })
}
async function register(age: string) {
  renderDept(<Outreach />)
  await press(await screen.findByRole('button', { name: 'New registration' }))
  await waitFor(() => expect(screen.getByRole('option', { name: CAMPAIGN.name })).toBeTruthy())
  await saveForm(NAME, age)
}
async function saveForm(name: string, age: string, phone = '') {
  fireEvent.change(screen.getByRole('textbox', { name: /Full name/ }), { target: { value: name } })
  if (phone) fireEvent.change(screen.getByRole('textbox', { name: /Phone number/ }), { target: { value: phone } })
  fireEvent.change(screen.getByRole('spinbutton', { name: /Age in years/ }), { target: { value: age } })
  if (Number(age) < 18) {
    await press(screen.getByRole('radio', { name: /Their parent or guardian agreed for them/ }))
    fireEvent.change(screen.getByRole('textbox', { name: /Parent or guardian’s name/ }), { target: { value: 'Tunde Balogun' } })
  }
  await press(screen.getByRole('button', { name: 'Save registration' }))
}
async function correctTo(age: string, guardian?: string) {
  await press(screen.getByRole('button', { name: 'Correct the age' }))
  const form = screen.getByRole('form', { name: 'Correct the age' })
  fill(within(form).getByRole('textbox', { name: /Right age in years/ }), age)
  await press(within(form).getByRole('button', { name: 'Save age' }))
  if (guardian) {
    fill(within(form).getByRole('textbox', { name: /Parent or guardian who agreed/ }), guardian)
    await press(within(form).getByRole('button', { name: 'Save age' }))
  }
}
async function printSlip(where = card()) {
  await press(within(where).getAllByRole('button', { name: 'Print slip' })[0]!)
  const words = slip()
  await act(async () => { window.dispatchEvent(new Event('afterprint')) })
  return words
}

describe('a Health ID for someone under 18', () => {
  it.each(['0', '8', '17'])('at %s, is made by itself as the registration is saved, with nothing more to ask, and its slip has no code', async age => {
    await register(age)
    expect(await within(await screen.findByRole('region', { name: 'Create Health ID' })).findByText('HID-AB12CD')).toBeTruthy()
    expect(api.createUnverifiedOutreachHealthId).toHaveBeenCalledTimes(1)
    expect(MADE_BEFORE).toBe('Their Health ID has been made. Print their slip, or write the Health ID on it.')
    expect(card().textContent).toContain(MADE_BEFORE)
    expect(page()).toContain('Next: check their Health ID below and give them the slip, then their health checks.')
    nothingForAnAdult()
    // Nothing to write down first: the way on is open.
    expect(screen.getByRole('button', { name: 'Next person' }).getAttribute('aria-disabled')).toBeNull()
    const words = await printSlip()
    expect(words).toContain('HID-AB12CD')
    expect(words).toContain(KEEP_SLIP_MINOR)
    expect(words).not.toMatch(/code/i)
  })

  it('at 18, is as before: the claim code is shown, and must be written down', async () => {
    await register('18')
    expect(await screen.findByText(CODE)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Next person' }).getAttribute('aria-disabled')).toBe('true')
    const words = await printSlip()
    expect(words).toContain(CODE)
    expect(words).toContain(KEEP_SLIP)
  })

  it('is made by itself for a parent and each of two children registered one after the other with the parent’s phone', async () => {
    const saved: Person[] = []
    // Outreach's own rule: the same phone, but not for anyone under 18, or the same name and age.
    api.createOutreachCase.mockImplementation(async (_facility: string, input: { fullName: string; ageYears: number; phone?: string }) => {
      const possibleDuplicate = saved.some(other => (input.ageYears >= 18 && (other as { phone?: string }).phone === input.phone)
        || (other.fullName === input.fullName && other.ageYears === input.ageYears))
      health.person = { ...PERSON, ...input, id: `case-${saved.length + 1}`, possibleDuplicate } as Person
      saved.push(health.person)
      return health.person
    })
    renderDept(<Outreach />)
    await press(await screen.findByRole('button', { name: 'New registration' }))
    await waitFor(() => expect(screen.getByRole('option', { name: CAMPAIGN.name })).toBeTruthy())
    for (const [name, age] of [['Bola Balogun', '34'], ['Kemi Balogun', '8'], ['Tayo Balogun', '5']] as const) {
      await saveForm(name, age, '08031234567')
      expect(await within(await screen.findByRole('region', { name: 'Create Health ID' })).findByText('HID-AB12CD')).toBeTruthy()
      expect(screen.getByRole('heading', { level: 1, name })).toBeTruthy()
      expect(page()).not.toContain('This may be someone already registered')
      if (Number(age) >= 18) await printSlip()
      await press(screen.getByRole('button', { name: 'Next person' }))
      await screen.findByRole('textbox', { name: /Full name/ })
    }
    expect(api.createUnverifiedOutreachHealthId.mock.calls.map(([, id]) => id)).toEqual(['case-1', 'case-2', 'case-3'])
  })

  it.each(['8', '34'])('at %s, is not made by itself for a possible duplicate: the button is there, and the warning stays once the list is read again', async age => {
    health.person = { ...PERSON, possibleDuplicate: true }
    await register(age)
    await waitFor(() => expect(api.outreachCasesPage.mock.calls.length).toBeGreaterThan(1))
    await act(async () => { await new Promise(done => setTimeout(done, 20)) })
    expect(screen.getByText('This may be someone already registered')).toBeTruthy()
    expect(api.createUnverifiedOutreachHealthId).not.toHaveBeenCalled()
    if (age === '8') expect(create()).toBeTruthy()
  })

  it('is made with one press for a child registered earlier, and takes the focus', async () => {
    await openPerson()
    expect(page()).toContain('Use Create Health ID below.')
    expect(card().textContent).toContain('Make their Health ID now from this registration.')
    nothingForAnAdult()
    expect(api.createUnverifiedOutreachHealthId).not.toHaveBeenCalled()
    act(() => create()!.focus())
    await press(create()!)
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
    expect(document.activeElement?.id).toBe('outreach-health-id-case-1-made')
    nothingForAnAdult()
  })

  it('opened again later, says it has been made, with no word of a code', async () => {
    await openPerson({ healthId: 'HID-AB12CD', healthIdStatus: 'made' })
    expect(card().textContent).toContain(MADE_BEFORE)
    nothingForAnAdult()
  })

  it('is never said to have been made by email, whatever Outreach answers of it', async () => {
    await openPerson({ healthId: 'HID-AB12CD', healthIdStatus: 'verified' })
    expect(card().textContent).toContain(MADE_BEFORE)
    expect(page()).not.toMatch(/password|email they gave/i)
  })

  it('after a lost answer, pressed again: made, not a code lost', async () => {
    api.createUnverifiedOutreachHealthId.mockImplementationOnce(async () => { make(); throw NO_SIGNAL })
    await register('8')
    expect(await screen.findByText(CREATE_UNANSWERED)).toBeTruthy()
    act(() => create()!.focus())
    await press(create()!)
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
    expect(card().textContent).toContain(MADE_BEFORE)
    expect(document.activeElement?.id).toBe('outreach-health-id-case-1-made')
    expect(within(card()).queryByRole('alert')).toBeNull()
    nothingForAnAdult()
    const [first, second] = api.createUnverifiedOutreachHealthId.mock.calls
    expect(second![2]).toBe(first![2])
  })

  it('with no parent’s or guardian’s name on the registration, says so', async () => {
    health.guardian = false
    await openPerson()
    await press(create()!)
    expect(within(card()).getByRole('alert').textContent).toBe('This registration has no parent’s or guardian’s name, so a Health ID can’t be made from it. Register them again with that name.')
    expect(create()).toBeTruthy()
  })

  it('kept on the phone with no signal: says it is made once sent, and then it is', async () => {
    api.createOutreachCase.mockRejectedValueOnce(NO_SIGNAL)
    api.outreachCasesPage.mockResolvedValue({ items: [], nextCursor: null })
    await register('8')
    const waiting = await screen.findByRole('region', { name: 'Saved on this device' })
    expect(page()).toContain(OPEN_WHEN_SENT)
    expect(screen.queryByRole('img', { name: /QR code/, hidden: true })).toBeNull()
    api.outreachCasesPage.mockImplementation(async () => ({ items: [health.person], nextCursor: null }))
    await press(within(waiting).getByRole('button', { name: 'Send now' }))
    await waitFor(() => expect(page()).not.toContain(OPEN_WHEN_SENT))
    await press(await screen.findByRole('button', { name: new RegExp(NAME) }))
    await press(create()!)
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
  })
})

/** Where none is made for them here: said so, and their parent or guardian can still sign them up, as before. */
function noneHere() {
  expect(card().textContent).toContain(NOT_UNDER_18_YET)
  expect(within(card()).queryByRole('alert')).toBeNull()
  expect(create()).toBeNull()
  const signUp = screen.getByText('Or a parent or guardian can get them a Health ID on their own phone').closest('details')!
  expect(signUp.textContent).toContain(GUARDIAN_MUST_AGREE)
  expect(signUp.textContent).not.toContain('Create Health ID')
  expect(within(signUp).getByRole('img', { name: /QR code/, hidden: true })).toBeTruthy()
}

describe('at a hospital, where Outreach makes no Health IDs', () => {
  beforeEach(() => {
    place.roles = ['nurse']
    api.createUnverifiedOutreachHealthId.mockImplementation(async () => { throw problem(403, 'OUTREACH_HEALTH_ID_NOT_AVAILABLE') })
  })

  it('offers no button that is always refused, but the parent’s own sign-up, and the slip says the same', async () => {
    await openPerson()
    noneHere()
    expect(page()).not.toContain('Use Create Health ID below.')
    const words = await printSlip(document.body)
    expect(words).toContain(NONE_HERE_MINOR)
    expect(words).not.toContain('at this outreach')
    expect(api.createUnverifiedOutreachHealthId).not.toHaveBeenCalled()
  })

  it('shows a Health ID a child already has', async () => {
    await openPerson({ healthId: 'HID-AB12CD', healthIdStatus: 'made' })
    expect(card().textContent).toContain(MADE_BEFORE)
    expect(page()).not.toContain('on their own phone')
  })
})

describe('an Outreach that makes none for under-18s yet', () => {
  beforeEach(() => { health.under18 = false })

  it('keeps the parent’s own sign-up, and the slip doesn’t send them back to this outreach', async () => {
    await register('8')
    await waitFor(() => expect(card().textContent).toContain(NOT_UNDER_18_YET))
    noneHere()
    expect(NONE_HERE_MINOR).toBe('A parent or guardian can get them a Health ID later at any Health ID facility or on the Health ID app.')
    const words = await printSlip(document.body)
    expect(words).toContain(NONE_HERE_MINOR)
    expect(words).not.toContain(GET_HEALTH_ID_LATER_MINOR)
  })

  it('after saving, says it as today, with nothing in red, and lets the volunteer go on', async () => {
    await register('8')
    await waitFor(() => expect(card().textContent).toContain(NOT_UNDER_18_YET))
    expect(NOT_UNDER_18_YET).toBe('A Health ID can’t be created here for under-18s yet.')
    expect(within(card()).queryByRole('alert')).toBeNull()
    expect(within(card()).queryByRole('button')).toBeNull()
    expect(card().textContent).not.toContain('Make their Health ID now')
    expect(page()).toContain('Next: their health checks.')
    expect(page()).toContain(GUARDIAN_MUST_AGREE)
    expect(api.createUnverifiedOutreachHealthId).toHaveBeenCalledTimes(1)
    await press(screen.getByRole('button', { name: 'Next person' }))
    expect(await screen.findByRole('textbox', { name: /Full name/ })).toBeTruthy()
  })

  it('after a press, says it where the button was, and does not ask again for that person', async () => {
    await openPerson()
    act(() => create()!.focus())
    await press(create()!)
    expect(card().textContent).toContain(NOT_UNDER_18_YET)
    expect(document.activeElement?.textContent).toBe(NOT_UNDER_18_YET)
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    await press(await screen.findByRole('button', { name: new RegExp(NAME) }))
    expect(card().textContent).toContain(NOT_UNDER_18_YET)
    expect(page()).toContain(GUARDIAN_MUST_AGREE)
    expect(create()).toBeNull()
    expect(api.createUnverifiedOutreachHealthId).toHaveBeenCalledTimes(1)
    // Corrected to an adult: the usual ways are there.
    await correctTo('28')
    expect(within(card()).getByRole('checkbox', { name: /They want a Health ID/ })).toBeTruthy()
  })

  it('says the same where Health IDs with no email are not served at all', async () => {
    api.createUnverifiedOutreachHealthId.mockRejectedValue(problem(404, 'API_ROUTE_NOT_FOUND'))
    await register('8')
    await waitFor(() => expect(card().textContent).toContain(NOT_UNDER_18_YET))
    expect(within(card()).queryByRole('alert')).toBeNull()
    expect(page()).toContain('Next: their health checks.')
  })
})

describe('the age corrected across 18', () => {
  it('a child’s Health ID stays theirs at 80, and nobody is told to look for a claim code there never was', async () => {
    await register('8')
    expect(await screen.findByText('HID-AB12CD')).toBeTruthy()
    await correctTo('80')
    expect(screen.getByText('80 years · Female')).toBeTruthy()
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
    expect(card().textContent).toContain(MADE_BEFORE)
    expect(page()).not.toMatch(/claim code/i)
    expect(await printSlip()).not.toMatch(/code|child/i)
    // And opened again later.
    await press(screen.getAllByRole('button', { name: 'Back to list' })[0]!)
    await press(await screen.findByRole('button', { name: new RegExp(NAME) }))
    expect(card().textContent).toContain(MADE_BEFORE)
    expect(page()).not.toMatch(/claim code/i)
  })

  it.each([['', false], [', the list not read since', true]])('nor after a lost answer%s', async (_what, unread) => {
    api.createUnverifiedOutreachHealthId.mockImplementationOnce(async () => { make(); throw NO_SIGNAL })
    await register('8')
    await screen.findByText(CREATE_UNANSWERED)
    if (unread) api.outreachCasesPage.mockRejectedValue(NO_SIGNAL)
    await correctTo('80')
    expect(card().textContent).toContain(CREATE_UNANSWERED)
    await press(create()!)
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
    expect(page()).not.toContain(CLAIM_CODE_LOST)
    expect(page()).not.toMatch(/claim code/i)
  })

  it('an adult’s code goes while they are under 18, holds nobody, and is shown again if the correction was the mistake', async () => {
    await register('30')
    expect(await screen.findByText(CODE)).toBeTruthy()
    await correctTo('13', 'Tunde Balogun')
    expect(screen.getByText('13 years · Female')).toBeTruthy()
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
    nothingForAnAdult()
    expect(screen.getByRole('button', { name: 'Next person' }).getAttribute('aria-disabled')).toBeNull()
    expect(await printSlip()).toContain(KEEP_SLIP_MINOR)
    await correctTo('31')
    expect(within(card()).getByText(CODE)).toBeTruthy()
    // Not on the slip printed meanwhile: it is still to be written down.
    expect(screen.getByRole('button', { name: 'Next person' }).getAttribute('aria-disabled')).toBe('true')
    expect(await printSlip()).toContain(CODE)
  })

  it('made as an adult and now 13, opened later: no word of a code; at 18 or over again, to check the slip', async () => {
    await openPerson({ ageYears: 13, healthId: 'HID-AB12CD', healthIdStatus: 'unclaimed' })
    expect(card().textContent).toContain(MADE_BEFORE)
    nothingForAnAdult()
    await correctTo('31')
    expect(card().textContent).toContain(CLAIM_CODE_ON_SLIP)
  })

  it('an adult with no Health ID yet, corrected to 13, gets the button alone, and what was in red for an adult goes', async () => {
    await openPerson({ ageYears: 30 })
    await press(within(card()).getByRole('checkbox', { name: /They want a Health ID/ }))
    await press(within(card()).getByRole('button', { name: 'Send code' }))
    expect(card().textContent).toContain('Enter their email address, like name@example.com.')
    await correctTo('13', 'Tunde Balogun')
    nothingForAnAdult()
    expect(within(card()).queryByRole('alert')).toBeNull()
    await press(create()!)
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
  })

  it('is refused to under 18 for a Health ID made by email, in plain words', async () => {
    await openPerson({ ageYears: 30, healthId: 'HID-AB12CD', healthIdStatus: 'verified' })
    await correctTo('13', 'Tunde Balogun')
    expect(within(screen.getByRole('form', { name: 'Correct the age' })).getByRole('alert').textContent).toBe(AGE_HEALTH_ID_EXISTS)
    expect(AGE_HEALTH_ID_EXISTS).toBe('This person signs in to their own Health ID, so the age can’t be changed to under 18 here. The saved age was not changed. Tell your organiser.')
    expect(screen.getByText('30 years · Female')).toBeTruthy()
  })
})

describe('corrected to under 18 on another phone meanwhile', () => {
  const elsewhere = () => { health.person = { ...health.person, ageYears: 13, rowVersion: 2 } }

  it('by email: the age is read again, and the button alone is left', async () => {
    api.startOutreachHealthId.mockImplementation(async () => { throw problem(422, 'OUTREACH_HEALTH_ID_UNDER_18') })
    await openPerson({ ageYears: 30 })
    elsewhere()
    await press(within(card()).getByRole('checkbox', { name: /They want a Health ID/ }))
    fill(within(card()).getByRole('textbox', { name: /Their email address/ }), 'kemi@example.test')
    await press(within(card()).getByRole('button', { name: 'Send code' }))
    expect(await screen.findByText('13 years · Female')).toBeTruthy()
    nothingForAnAdult()
    await press(create()!)
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
  })

  it('by email, the age not read yet: says what to press', async () => {
    api.startOutreachHealthId.mockImplementation(async () => { throw problem(422, 'OUTREACH_HEALTH_ID_UNDER_18') })
    await openPerson({ ageYears: 30 })
    api.outreachCasesPage.mockRejectedValue(NO_SIGNAL)
    await press(within(card()).getByRole('checkbox', { name: /They want a Health ID/ }))
    fill(within(card()).getByRole('textbox', { name: /Their email address/ }), 'kemi@example.test')
    await press(within(card()).getByRole('button', { name: 'Send code' }))
    expect(within(card()).getByRole('alert').textContent).toBe(HEALTH_ID_PROBLEMS.OUTREACH_HEALTH_ID_UNDER_18)
    expect(create()).toBeTruthy()
  })

  it.each([['', false], [', after a lost answer too', true]])('with no email: made with no code, and none is spoken of%s', async (_what, lost) => {
    await openPerson({ ageYears: 30 })
    elsewhere()
    if (lost) api.createUnverifiedOutreachHealthId.mockImplementationOnce(async () => { make(); throw NO_SIGNAL })
    await press(within(card()).getByRole('checkbox', { name: /They want a Health ID/ }))
    await press(within(card()).getByRole('radio', { name: /^No email/ }))
    await press(create()!)
    if (lost) await press(create()!)
    expect(within(card()).getByText('HID-AB12CD')).toBeTruthy()
    expect(card().textContent).toContain(MADE_BEFORE)
    expect(card().textContent).not.toMatch(/code/i)
  })
})

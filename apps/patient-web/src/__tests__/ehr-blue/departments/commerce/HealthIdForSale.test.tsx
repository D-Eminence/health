import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf } from './billingFixtures'
import { NewRequest } from '../../../../ehr-blue/departments/laboratory/NewRequest'
import { GiveHealthId } from '../../../../ehr-blue/departments/pharmacy/saleAfter'
import { Sales } from '../../../../ehr-blue/departments/pharmacy/Sales'
import { Sell } from '../../../../ehr-blue/departments/pharmacy/Sell'
import type { Bill } from '../../../../ehr-blue/departments/commerce/api'

/*
 * Whose sale, whose request. "Give them a Health ID" sits on one customer's sale (the pharmacy's Sell, and Sales & receipts)
 * or one patient's request (the lab's New request), and a second approver also opens someone else's registration there, by its
 * Registration ID (hid-system 0177). One rule holds for every way to a Health ID there. It is emailed by itself only where staff
 * chose it there just now, and it goes on the sale or the request by itself only where it is also for the one person whose
 * registration was started there. In every other case staff are shown it, and asked: nothing takes it off again. Everyone here
 * is made up: Bola Example is served.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined, rest: '' }))
const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../../../ehr-blue/frame/pageContext', () => ({ useBluePage: () => ({ rest: session.rest }) }))
const api = vi.hoisted(() => ({
  registrationCapabilities: vi.fn(), resolveNin: vi.fn(), registrationCase: vi.fn(), approveNewRegistration: vi.fn(),
  linkExistingRegistration: vi.fn(), enrollRegistration: vi.fn(),
}))
vi.mock('../../../../staff/api', () => ({ staffApi: api, isAllowedPatientLookup: () => false }))

const CASE = 'c0000000-0000-4000-8000-000000000001'
const PATIENT = 'a0000000-0000-4000-8000-000000000001'
const adas = { caseId: CASE, status: 'review_required', version: 1, candidateCount: 1, createdByMe: false, fullName: 'Ada Example', dateOfBirth: '1990-01-02',
  candidates: [{ patientId: PATIENT, fullName: 'Patient One', dateOfBirth: '1990-01-03' }] }
const made = { caseId: CASE, status: 'approved_new_identity', version: 2, candidateCount: 1, patient: { patientId: PATIENT, hid: 'HID-ZDEMAA' } }
const ok = <T,>(data: T) => ({ ok: true as const, data })
const bolas: Bill = billOf({ id: 'bill-of-bola', number: 'B-000600', source: 'pharmacy', status: 'paid', counter: true, patient: null, displayName: 'Bola Example', visit: null,
  dueKobo: 0, hmoCovers: [], hmoCoveredKobo: 0, handedOverAt: '2026-11-26T09:10:00Z' })
const attachPatient = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  commerceApi.attachPatient = attachPatient
  attachPatient.mockResolvedValue(ok({ ...bolas, patient: { patientId: PATIENT, displayName: 'Ada Example', healthIdLast4: 'EMAA' }, version: 2 }))
  session.rest = ''
  session.facility = fakeFacility(['identity.registration.write', 'identity.registration.approve', 'billing.bill.read', 'billing.bill.create',
    'billing.catalogue.read', 'pharmacy.walk-in.create', 'pharmacy.dispensing.create', 'lab.walk-in.create'])
  api.registrationCapabilities.mockResolvedValue({ nin: { enabled: true, state: 'test-only' }, newPatientRegistrationRequiresNin: true })
  api.registrationCase.mockResolvedValue(adas)
  api.approveNewRegistration.mockResolvedValue(made)
  api.enrollRegistration.mockResolvedValue({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false })
})

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const heading = (name: string) => screen.findByRole('heading', { name })

/** Ada's registration, opened by its ID on Bola's sale or request, and decided there: her Health ID is shown, and nothing more. */
async function decideAdas(how: 'sent' | 'not sent') {
  await press('Open a registration')
  type(/^Registration ID/, CASE)
  fireEvent.click(button('Open'))
  await press('Create Health ID')
  await heading('Their Health ID is HID-ZDEMAA')
  if (how === 'sent') { type(/^Email/, 'ada@example.test'); fireEvent.click(button('Send their Health ID')) } else fireEvent.click(button('Use HID-ZDEMAA without sending'))
  await screen.findByText('Health ID for Ada Example', { selector: '[tabindex]' })
}

/** Each place that form is, up to the form itself. */
const PLACES: ReadonlyArray<readonly [string, 'sale' | 'request', string, string, () => Promise<void>]> = [
  ['the sale just made (GiveHealthId)', 'sale', 'bill-of-bola', 'Bola Example · Bill B-000600', async () => {
    renderDept(<GiveHealthId idBase="sale" facilityId="facility-demo" bill={bolas} closeTo="sale-title" onAttached={vi.fn()} />)
    await press('Give them a Health ID')
  }],
  ['Sell, once the sale is complete', 'sale', 'bill-of-bola', 'Bola Example · Bill B-000600', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [{ id: 'cat-ors', kind: 'drug', name: 'Oral rehydration salts', strength: null, form: 'other', prescriptionOnly: false,
      prices: { cashKobo: 0, hmo: [] }, stockKept: false, active: true, version: 1 }], nextPage: null })
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: { ...bolas, handedOverAt: null } })
    commerceApi.handOverSale = async () => ok({ handedOverAt: bolas.handedOverAt, bill: bolas })
    renderDept(<Sell />)
    await press(/^Add: Oral rehydration salts/)
    fireEvent.click((await screen.findAllByRole('button', { name: /^(Take payment|Send to cashier)/ }))[0]!)
    await press('Handed over')
    await screen.findByText('Sale complete')
    await press('Give them a Health ID')
  }],
  ['a sale opened from Sales & receipts', 'sale', 'bill-of-bola', 'Bola Example · Bill B-000600', async () => {
    session.rest = 'bill-of-bola'
    commerceApi.bill = async () => ok(bolas)
    renderDept(<Sales />)
    await press('Give them a Health ID')
  }],
  ['the lab’s New request', 'request', 'lab-bill-of-bola', 'Bola Example · Bill B-000123', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [{ id: 'cat-1', kind: 'lab_test', name: 'Full blood count', prescriptionOnly: false,
      prices: { cashKobo: 500000 }, active: true, version: 1 }] })
    commerceApi.labWalkIn = async () => ok({ workItemIds: ['w-new'], bill: { ...bolas, id: 'lab-bill-of-bola', number: 'B-000123', source: 'lab' } })
    renderDept(<NewRequest />)
    await press(/^Add: Full blood count/)
    fireEvent.click(button('Continue'))
    fireEvent.change(await screen.findByLabelText(/^Full name/), { target: { value: 'Bola Example' } })
    type(/^Age/, '34')
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }))
    type(/^Phone/, '0803 123 4567')
    fireEvent.click(button('Continue'))
    await press('Skip')
    const make = await screen.findByRole('button', { name: /^Make request/ })
    await act(async () => { fireEvent.click(make) })
    await press('Done')
    await press('Make a Health ID')
  }],
]

describe.each(PLACES)('someone else’s registration opened by its ID on %s', (_where, work, bill, subject, open) => {
  it.each(['sent', 'not sent'] as const)('their Health ID, %s, is put on it only when staff say it is theirs, and once', async how => {
    await open()
    await decideAdas(how)
    expect(await heading(`Is this ${work} for Ada Example?`)).toBeTruthy()
    expect(screen.getByText(subject)).toBeTruthy()
    expect(button('Print slip')).toBeTruthy()
    expect(attachPatient).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(button(`Yes, add this ${work} to HID-ZDEMAA`)) })
    expect(attachPatient).toHaveBeenCalledTimes(1)
    expect(attachPatient.mock.calls[0]?.slice(1, 3)).toEqual([bill, 'HID-ZDEMAA'])
    expect(screen.queryByRole('heading', { name: `Is this ${work} for Ada Example?` })).toBeNull()
  })

  it('left as it is, nothing is put on it, and the form is there again for the person it is for', async () => {
    await open()
    await decideAdas('not sent')
    await act(async () => { fireEvent.click(button(`No, leave this ${work} as it is`)) })
    expect(await screen.findByLabelText(/^First name/)).toBe(document.activeElement)
    expect(attachPatient).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('HID-ZDEMAA')
  })

  it('one started there goes on it at once, as before', async () => {
    api.resolveNin.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
    api.registrationCase.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
    await open()
    await start('Bola')
    await waitFor(() => expect(attachPatient).toHaveBeenCalledTimes(1))
    expect(attachPatient.mock.calls[0]?.slice(1, 3)).toEqual([bill, 'HID-ZDEMAA'])
    expect(sent()).toEqual(['bola@example.test'])
    expect(screen.queryByRole('heading', { name: /^Is this/ })).toBeNull()
  })
})

// ---- The rule, for every way to a Health ID ----
const IDS: Readonly<Record<string, string>> = { Ada: CASE, Bola: 'c0000000-0000-4000-8000-000000000002', Efe: 'c0000000-0000-4000-8000-000000000003' }
const Y = { patientId: 'a0000000-0000-4000-8000-00000000000a', fullName: 'Ada Y Example', dateOfBirth: '1990-01-02' }
const X = { patientId: 'a0000000-0000-4000-8000-00000000000b', fullName: 'Ada X Example', dateOfBirth: '1990-01-03' }
/** The new backend says who started a registration under review, and their name; the live one doesn't. */
type Answers = 'new' | 'live'
const review = (first: string, answers: Answers, createdByMe: boolean) => ({ caseId: IDS[first]!, status: 'review_required', version: 1, candidateCount: 2,
  identityEvidence: 'nin', candidates: [Y, X], ...(answers === 'new' ? { createdByMe, fullName: `${first} Example`, dateOfBirth: '1990-01-02' } : {}) })
const DECISION = {
  Y: { status: 'linked_existing', version: 2, candidateCount: 2, identityEvidence: 'nin', patient: { patientId: Y.patientId, hid: 'HID-ZDEMYY' } },
  X: { status: 'linked_existing', version: 2, candidateCount: 2, identityEvidence: 'nin', patient: { patientId: X.patientId, hid: 'HID-ZDEMXX' } },
  new: { status: 'approved_new_identity', version: 2, candidateCount: 2, identityEvidence: 'nin', patient: { patientId: 'a0000000-0000-4000-8000-00000000000c', hid: 'HID-ZDENEW' } },
}
const DECIDED = 'This registration has already been decided. The decision is shown here, and nothing was changed now.'
const refusal = (status: number) => new HidApiError(status, 'Identity’s own text', { code: 'CONFLICT' })
/** The emails a Health ID was sent to, and what was put on the sale or the request. */
const sent = () => api.enrollRegistration.mock.calls.map(call => call[2])
const added = () => attachPatient.mock.calls.map(call => call.slice(1, 3))
const settled = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

/** Someone's registration, filled in and started in the form. */
async function start(first: string) {
  await screen.findByLabelText(/^First name/)
  for (const [label, value] of [[/^First name/, first], [/^Last name/, 'Example'], [/^Date of birth/, '1990-01-02'], [/^NIN/, `0000000000${Object.keys(IDS).indexOf(first)}`],
    [/^Email/, `${first.toLowerCase()}@example.test`], [/^Phone/, '0803 123 4567'], [/^Address/, '3 Example Street'], [/^City or town/, 'Ikeja'], [/^State/, 'LA'],
    [/^Local government area/, 'Ikeja'], [/^Does the patient already have a Health ID/, 'no']] as const) type(label, value)
  const agreed = screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }) as HTMLInputElement
  if (!agreed.checked) fireEvent.click(agreed)
  await act(async () => { fireEvent.click(button('Create Health ID')) })
}

/** An Identity with these registrations under review. Returns the way someone else decides one meanwhile. */
function identity(answers: Answers, startedHere: readonly string[]) {
  const cases = new Map<string, object>(Object.keys(IDS).map(first => [IDS[first]!, review(first, answers, startedHere.includes(first))]))
  const decide = (caseId: string, decision: object) => { const now = { caseId, ...decision }; cases.set(caseId, now); return now }
  api.resolveNin.mockImplementation(async (_facility: string, input: { firstName: string }) => cases.get(IDS[input.firstName]!))
  api.registrationCase.mockImplementation(async (_facility: string, caseId: string) => cases.get(caseId))
  api.approveNewRegistration.mockImplementation(async (_facility: string, item: { caseId: string }) => decide(item.caseId, DECISION.new))
  api.linkExistingRegistration.mockImplementation(async (_facility: string, item: { caseId: string }, patientId: string) => decide(item.caseId, patientId === Y.patientId ? DECISION.Y : DECISION.X))
  api.enrollRegistration.mockImplementation(async (_facility: string, item: { patient: { patientId: string; hid: string } }) => ({ ...item.patient, contactVerificationRequired: true, replayed: false }))
  return (first: string, decision: keyof typeof DECISION, status = 412) => {
    decide(IDS[first]!, DECISION[decision])
    api.approveNewRegistration.mockRejectedValue(refusal(status))
    api.linkExistingRegistration.mockRejectedValue(refusal(status))
  }
}

interface Row {
  readonly from: 'started here' | 'opened by its ID'; readonly people: 1 | 2; readonly press: 'This is them' | 'someone new'
  readonly decided: 'mine' | 'theirs, the same' | 'theirs, someone else' | 'theirs, a new Health ID'; readonly answers: Answers
}
/** Every way through: whoever started it can't say "someone new" on the new backend, and for "someone new" the same is a new one. */
const ROWS: readonly Row[] = (['started here', 'opened by its ID'] as const).flatMap(from => ([1, 2] as const).flatMap(people =>
  (['new', 'live'] as const).flatMap(answers => (['This is them', 'someone new'] as const).flatMap(press =>
    (['mine', 'theirs, the same', 'theirs, someone else', 'theirs, a new Health ID'] as const).map(decided => ({ from, people, press, decided, answers }))))))
  .filter(row => row.press === 'This is them' || (row.decided !== 'theirs, a new Health ID' && !(row.from === 'started here' && row.answers === 'new')))

describe('what is emailed, and what goes on the sale, before anything more is pressed', () => {
  it.each(ROWS.map(row => [`${row.from}, ${row.people} started here, “${row.press}” pressed, the decision ${row.decided} (${row.answers} answers)`, row] as const))('%s', async (_title, { from, people, press: choice, decided, answers }) => {
    const [, , bill, , open] = PLACES[0]!
    const here = from === 'started here'
    const before = here ? (people === 2 ? ['Efe'] : []) : people === 2 ? ['Bola', 'Efe'] : ['Bola']
    const decidedByOther = identity(answers, here ? [...before, 'Ada'] : before)
    await open()
    for (const first of before) { await start(first); await press('Back') }
    if (here) await start('Ada')
    else { await press('Open a registration'); type(/^Registration ID/, CASE); fireEvent.click(button('Open')) }
    await heading('They may already have a Health ID')
    const outcome = decided === 'theirs, someone else' ? 'X' : decided === 'theirs, a new Health ID' || choice === 'someone new' ? 'new' : 'Y'
    if (decided !== 'mine') decidedByOther('Ada', outcome)
    await act(async () => { fireEvent.click(button(choice === 'This is them' ? 'This is them: Ada Y Example' : /^(Someone new|Create Health ID)$/)) })
    await settled()

    const { hid } = DECISION[outcome].patient
    const chosen = decided === 'mine' && here
    const unasked = chosen && people === 1
    expect({ sent: sent(), added: added() }).toEqual({ sent: chosen ? ['ada@example.test'] : [], added: unasked ? [[bill, hid]] : [] })
    expect(document.body.textContent).toContain(hid)
    expect(screen.queryAllByText(DECIDED)).toHaveLength(decided === 'mine' ? 0 : 1)
    if (unasked) { expect(screen.queryByRole('heading', { name: /^Is this sale for/ })).toBeNull(); return }

    // Not what they chose: whose it is, in so many words.
    const differs = decided === 'theirs, a new Health ID' ? 'This is a new Health ID, not the one you chose. You chose Ada Y Example, born 2 Jan 1990.'
      : decided !== 'theirs, someone else' ? '' : choice === 'someone new' ? 'This is not a new Health ID. It is for Ada X Example, born 3 Jan 1990, who already had one.'
        : 'This is another person’s Health ID, not the one you chose. It is for Ada X Example, born 3 Jan 1990. You chose Ada Y Example, born 2 Jan 1990.'
    if (differs) expect(document.body.textContent).toContain(differs)
    else expect(document.body.textContent).not.toMatch(/you chose|not a new Health ID/i)
    if (!chosen) {
      if (screen.queryByLabelText(/^Name/)) type(/^Name/, 'Ada Example')
      fireEvent.click(button(`Use ${hid} without sending`))
    }
    await heading('Is this sale for Ada Example?')
    const why = !here ? 'You opened their registration by its Registration ID' : decided === 'mine' ? 'More than one registration was started here' : 'Their registration had already been decided'
    expect(screen.getByText(`${why}, so nothing has been added yet. ${differs ? `${differs} ` : ''}Adding this sale to their Health ID can’t be undone.`)).toBeTruthy()
    expect(button('Print slip')).toBeTruthy()
    expect(added()).toEqual([])
    await act(async () => { fireEvent.click(button(`Yes, add this sale to ${hid}`)) })
    expect(added()).toEqual([[bill, hid]])
    expect(sent()).toHaveLength(chosen ? 1 : 0)
  })
})

it('an accepted decision that answers with another person than the one pressed is shown, and neither sent nor added', async () => {
  identity('new', ['Ada'])
  api.linkExistingRegistration.mockResolvedValue({ caseId: CASE, ...DECISION.X })
  await PLACES[0]![4]()
  await start('Ada')
  await press('This is them: Ada Y Example')
  await heading('Their Health ID is HID-ZDEMXX')
  await settled()
  expect(screen.getByText(/^This is another person’s Health ID, not the one you chose\./)).toBeTruthy()
  expect([sent(), added()]).toEqual([[], []])
})

describe.each(PLACES)('on %s', (_where, work, bill, _subject, open) => {
  const question = `Is this ${work} for Ada Example?`

  it.each([['new', 'This is them: Ada Y Example', 412], ['live', 'Someone new', 409]] as const)(
    'someone else decided otherwise first (%s answers, %s): shows whose Health ID it is, and sends and adds nothing until each is pressed', async (answers, choice, status) => {
      const decidedByOther = identity(answers, ['Ada'])
      await open()
      await start('Ada')
      decidedByOther('Ada', 'X', status)
      await press(choice)
      await heading('Their Health ID is HID-ZDEMXX')
      await settled()
      expect(screen.getByText(DECIDED)).toBeTruthy()
      expect(screen.getByText(/^This is (another person’s|not a new) Health ID.*It is for Ada X Example, born 3 Jan 1990/)).toBeTruthy()
      expect([sent(), added()]).toEqual([[], []])
      fireEvent.click(button('Send their Health ID'))
      await heading(question)
      expect([sent(), added()]).toEqual([['ada@example.test'], []])
      await act(async () => { fireEvent.click(button(`Yes, add this ${work} to HID-ZDEMXX`)) })
      expect(added()).toEqual([[bill, 'HID-ZDEMXX']])
    })

  it('“Check again” finds the Health ID someone else made: sends and adds nothing by itself', async () => {
    const decidedByOther = identity('new', ['Ada'])
    await open()
    await start('Ada')
    decidedByOther('Ada', 'new')
    await press('Check again')
    await heading('Their Health ID is HID-ZDENEW')
    await settled()
    expect([sent(), added()]).toEqual([[], []])
    fireEvent.click(button('Use HID-ZDENEW without sending'))
    expect(await heading(question)).toBeTruthy()
    expect([sent(), added()]).toEqual([[], []])
  })

  it.each(['decided by someone else', 'decided here'] as const)('two people’s registrations started on it, and back to the first (%s): asks whose it is', async how => {
    const decidedByOther = identity('new', ['Ada', 'Bola'])
    await open()
    for (const first of ['Ada', 'Bola']) { await start(first); await press('Back') }
    if (how === 'decided by someone else') decidedByOther('Ada', 'Y')
    await press('Go back to it: Ada Example')
    if (how === 'decided here') await press('This is them: Ada Y Example')
    else { await heading('Their Health ID is HID-ZDEMYY'); fireEvent.click(button('Send their Health ID')) }
    expect(await heading(question)).toBeTruthy()
    expect(screen.queryByText(/by its Registration ID/)).toBeNull()
    expect(sent()).toEqual(['ada@example.test'])
    expect(added()).toEqual([])
    await act(async () => { fireEvent.click(button(`No, leave this ${work} as it is`)) })
    expect(added()).toEqual([])
    expect(screen.getByRole('button', { name: 'Go back to it: Bola Example' })).toBeTruthy()
  })

  /** A new person whom nobody matches. */
  const nobodyMatches = () => {
    const pending = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
    api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending)
  }

  it('made just now, and the email already has an account: not sent, and says so, on the slip too', async () => {
    nobodyMatches()
    api.enrollRegistration.mockRejectedValue(refusal(409))
    await open()
    await start('Bola')
    expect((await screen.findByText('Health ID not sent')).closest('[data-intent]')?.textContent)
      .toContain('Health ID not sentNothing was sent. There may already be an account for this email, or for them. To type another email, press Back.')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await act(async () => { fireEvent.click(button('Use HID-ZDEMAA without sending')) })
    expect(await screen.findByText('Not sent. Give them the slip: they can ask the registration desk to set up sign-in.')).toBeTruthy()
    expect(document.querySelector('[data-receipt-print="health-id"]')?.textContent).toContain('To sign in: ask at the registration desk to set up your account.')
    expect(document.body.textContent).not.toMatch(/may have been sent/)
    expect(added()).toEqual([[bill, 'HID-ZDEMAA']])
  })

  it('made just now, and the email already has an account: Back, another email, and it is sent and added, with nothing made twice', async () => {
    nobodyMatches()
    api.enrollRegistration.mockRejectedValueOnce(refusal(409))
    await open()
    await start('Bola')
    await screen.findByText('Health ID not sent')
    await press('Back')
    await heading('Their Health ID is HID-ZDEMAA')
    type(/^Email/, 'bola.new@example.test')
    await act(async () => { fireEvent.click(button('Send their Health ID')) })
    expect(await screen.findByText('Sent to bola.new@example.test. They can sign in and see their records.')).toBeTruthy()
    expect(sent()).toEqual(['bola@example.test', 'bola.new@example.test'])
    expect(added()).toEqual([[bill, 'HID-ZDEMAA']])
    expect(api.approveNewRegistration).toHaveBeenCalledTimes(1)
  })

  it('“This is them”, and the email is refused: they may have an account already, and the slip never says to have one set up', async () => {
    identity('new', ['Ada'])
    api.enrollRegistration.mockRejectedValue(refusal(409))
    await open()
    await start('Ada')
    await press('This is them: Ada Y Example')
    await screen.findByText('Health ID not sent')
    await act(async () => { fireEvent.click(button('Use HID-ZDEMYY without sending')) })
    expect(await screen.findByText('Not sent. They may already have an account. If they can’t sign in, they can ask the registration desk.')).toBeTruthy()
    const slip = document.querySelector('[data-receipt-print="health-id"]')!.textContent
    expect(slip).toContain('To sign in: use the email you signed up with. If you can’t, ask at the registration desk.')
    expect(slip).not.toContain('set up your account')
    expect(added()).toEqual([[bill, 'HID-ZDEMYY']])
  })

  it(`the ${work} isn’t added at first: Try again keeps the focus on their Health ID`, async () => {
    nobodyMatches()
    attachPatient.mockResolvedValueOnce({ ok: false, error: 'We couldn’t add it. Try again.' })
    await open()
    await start('Bola')
    const again = await screen.findByRole('button', { name: 'Try again' })
    again.focus()
    await act(async () => { fireEvent.click(again) })
    expect(document.activeElement?.textContent).toBe('Health ID for Bola Example')
    expect(added()).toEqual([[bill, 'HID-ZDEMAA'], [bill, 'HID-ZDEMAA']])
  })

  it('one opened by its ID with no Health ID yet: says that sending creates it, and never that someone else can send it', async () => {
    nobodyMatches()
    await open()
    await press('Open a registration')
    type(/^Registration ID/, CASE)
    fireEvent.click(button('Open'))
    await heading('They can have a new Health ID')
    expect(screen.getByText('Type their email. Sending also creates their Health ID.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Check again|they can send it/)
  })
})

// ---- Once it is added, and when the next customer is there first ----
const SALE_PLACES = [PLACES[1]!, PLACES[2]!]
describe.each(SALE_PLACES)('once it is added, on %s', (where, _work, bill, _subject, open) => {
  it.each(['at once', 'after Yes'] as const)('(%s) the Health ID and its slip stay, with the focus, until staff close them', async how => {
    if (how === 'at once') api.registrationCase.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
    api.resolveNin.mockResolvedValue({ caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 })
    await open()
    if (how === 'at once') await start('Bola')
    else { await decideAdas('not sent'); await press('Yes, add this sale to HID-ZDEMAA') }
    expect(await screen.findByText('This sale is on their Health ID.')).toBeTruthy()
    expect(added()).toEqual([[bill, 'HID-ZDEMAA']])
    expect(screen.getByText('HID-ZDEMAA', { selector: 'p.tabular' })).toBeTruthy()
    expect(button('Print slip')).toBeTruthy()
    expect(document.activeElement?.textContent).toBe(`Health ID for ${how === 'at once' ? 'Bola' : 'Ada'} Example`)
    fireEvent.click(button('Close'))
    expect(document.body.textContent).not.toContain('HID-ZDEMAA')
    expect(screen.queryByRole('button', { name: 'Give them a Health ID' })).toBeNull()
    expect(document.activeElement?.textContent).toBe(where.startsWith('Sell') ? 'Sale complete' : 'Ada Example')
  })
})

describe('the next customer', () => {
  const chidis: Bill = { ...bolas, id: 'bill-of-chidi', number: 'B-000601', displayName: 'Chidi Example' }
  const pending = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
  beforeEach(() => { api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending) })
  /** Chidi's sale, up to its Hand over page. */
  async function sellToChidi() {
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: { ...chidis, handedOverAt: null } })
    commerceApi.handOverSale = vi.fn(async () => ok({ handedOverAt: chidis.handedOverAt, bill: chidis }))
    fireEvent.click(button('New sale'))
    await press(/^Add: Oral rehydration salts/)
    fireEvent.click((await screen.findAllByRole('button', { name: /^(Take payment|Send to cashier)/ }))[0]!)
    await screen.findByText('Chidi Example · Bill B-000601')
  }

  it('on Sell, a Health ID added late goes on its own sale and leaves the one on screen', async () => {
    let answer: (value: object) => void = () => {}
    api.enrollRegistration.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await PLACES[1]![4]()
    await start('Bola')
    await sellToChidi()
    await act(async () => { answer({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false }) })
    await waitFor(() => expect(added()).toEqual([['bill-of-bola', 'HID-ZDEMAA']]))
    await settled()
    expect(screen.getByText('Chidi Example · Bill B-000601')).toBeTruthy()
    await press('Handed over')
    expect((commerceApi.handOverSale as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toBe('bill-of-chidi')
  })

  it('on Sell, the Health ID left on screen is gone from the next sale, which can have its own', async () => {
    await PLACES[1]![4]()
    await start('Bola')
    await screen.findByText('This sale is on their Health ID.')
    await sellToChidi()
    expect(document.body.textContent).not.toContain('HID-ZDEMAA')
    await press('Handed over')
    expect(await screen.findByRole('button', { name: 'Give them a Health ID' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Print slip' })).toBeNull()
  })

  it('in Sales & receipts, another sale opened meanwhile stays on screen, with nothing of the first', async () => {
    let answer: (value: object) => void = () => {}
    api.enrollRegistration.mockReturnValue(new Promise(resolve => { answer = resolve }))
    commerceApi.bill = (async (_facility: string, id: string) => ok(id === chidis.id ? chidis : bolas)) as never
    session.rest = bolas.id
    const page = () => <MemoryRouter><div className="hid-ehr"><Sales /></div></MemoryRouter>
    const view = renderDept(<Sales />)
    await press('Give them a Health ID')
    await start('Bola')
    session.rest = chidis.id
    view.rerender(page())
    await screen.findByRole('heading', { name: 'Chidi Example' })
    await act(async () => { answer({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false }) })
    await waitFor(() => expect(added()).toEqual([['bill-of-bola', 'HID-ZDEMAA']]))
    await settled()
    expect(screen.getByRole('heading', { name: 'Chidi Example' })).toBeTruthy()
    expect(button('Give them a Health ID')).toBeTruthy()
  })
})

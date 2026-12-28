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
 * Registration ID (hid-system 0177). One rule holds for every way to a Health ID there. It is emailed by itself only on the
 * straight way: Create, and then what staff choose on the screen it opened. It goes on the sale or the request by itself only on
 * that same way, and only where that form has had to do with one person. After every way back to a registration, staff are shown
 * whose it is and the email, and asked: nothing takes it off again. Everyone here is made up: Bola Example is served.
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
    expect(await heading(`Is this ${work} for Ada Example, born 2 Jan 1990?`)).toBeTruthy()
    expect(screen.getByText(subject)).toBeTruthy()
    expect(button('Print slip')).toBeTruthy()
    expect(attachPatient).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(button(`Yes, add this ${work} to HID-ZDEMAA`)) })
    expect(attachPatient).toHaveBeenCalledTimes(1)
    expect(attachPatient.mock.calls[0]?.slice(1, 3)).toEqual([bill, 'HID-ZDEMAA'])
    expect(screen.queryByRole('heading', { name: /^Is this/ })).toBeNull()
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
const IDS: Readonly<Record<string, string>> = { Ada: CASE, Bola: 'c0000000-0000-4000-8000-000000000002', Efe: 'c0000000-0000-4000-8000-000000000003',
  // Another Ada Example, born on another day: only that and her NIN tell the two apart.
  'Ada senior': 'c0000000-0000-4000-8000-000000000004' }
const bornOn = (first: string) => first === 'Ada senior' ? '1965-05-06' : '1990-01-02'
const emailOf = (first: string) => `${first.toLowerCase().replace(' ', '.')}@example.test`
const Y = { patientId: 'a0000000-0000-4000-8000-00000000000a', fullName: 'Ada Y Example', dateOfBirth: '1990-01-02' }
const X = { patientId: 'a0000000-0000-4000-8000-00000000000b', fullName: 'Ada X Example', dateOfBirth: '1990-01-03' }
/** The new backend says who started a registration under review, and their name; the live one doesn't. */
type Answers = 'new' | 'live'
const review = (first: string, answers: Answers, createdByMe: boolean) => ({ caseId: IDS[first]!, status: 'review_required', version: 1, candidateCount: 2,
  identityEvidence: 'nin', candidates: [Y, X], ...(answers === 'new' ? { createdByMe, fullName: `${first.split(' ')[0]} Example`, dateOfBirth: bornOn(first) } : {}) })
const DECISION = {
  Y: { status: 'linked_existing', version: 2, candidateCount: 2, identityEvidence: 'nin', patient: { patientId: Y.patientId, hid: 'HID-ZDEMYY' } },
  X: { status: 'linked_existing', version: 2, candidateCount: 2, identityEvidence: 'nin', patient: { patientId: X.patientId, hid: 'HID-ZDEMXX' } },
  new: { status: 'approved_new_identity', version: 2, candidateCount: 2, identityEvidence: 'nin', patient: { patientId: 'a0000000-0000-4000-8000-00000000000c', hid: 'HID-ZDENEW' } },
}
const MORE = 'More than one set of details was used here'
/** Only one person's details were typed, but someone else's registration was opened by its ID. */
const ALSO = 'Another registration was also opened here'
const BY_ID = 'You opened their registration by its Registration ID'
const DECIDED = 'This registration has already been decided. The decision is shown here, and nothing was changed now.'
const refusal = (status: number) => new HidApiError(status, 'Identity’s own text', { code: 'CONFLICT' })
/** The emails a Health ID was sent to, and what was put on the sale or the request. */
const sent = () => api.enrollRegistration.mock.calls.map(call => call[2])
const added = () => attachPatient.mock.calls.map(call => call.slice(1, 3))
const settled = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

/** The registrations the form offers a way back to, as it says them: the title, then the rest. */
const wayBack = () => screen.queryAllByRole('button', { name: /^Go back to it/ }).map(go => {
  const title = go.closest('[data-intent]')!.querySelector('p')!
  return `${title.textContent}: ${title.nextElementSibling?.textContent}`
})
const READY = 'Ada Example has a Health ID: Born 2 Jan 1990. Go back to it to send or use it.'

/** Someone's details, typed in the form over whatever is there. */
async function fill(first: string, email = emailOf(first)) {
  await screen.findByLabelText(/^First name/)
  for (const [label, value] of [[/^First name/, first.split(' ')[0]!], [/^Last name/, 'Example'], [/^Date of birth/, bornOn(first)], [/^NIN/, `0000000000${Object.keys(IDS).indexOf(first)}`],
    [/^Email/, email], [/^Phone/, '0803 123 4567'], [/^Address/, '3 Example Street'], [/^City or town/, 'Ikeja'], [/^State/, 'LA'],
    [/^Local government area/, 'Ikeja'], [/^Does the patient already have a Health ID/, 'no']] as const) type(label, value)
  const agreed = screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }) as HTMLInputElement
  if (!agreed.checked) fireEvent.click(agreed)
}
/** Someone's registration, filled in and started in the form. */
async function start(first: string, email?: string) {
  await fill(first, email)
  await act(async () => { fireEvent.click(button('Create Health ID')) })
}
/** Someone's registration, opened by its Registration ID. */
async function openById(first: string) {
  await press('Open a registration')
  type(/^Registration ID/, IDS[first]!)
  fireEvent.click(button('Open'))
  await heading('They may already have a Health ID')
}

/** An Identity with these registrations under review. Returns the way someone else decides one meanwhile. */
function identity(answers: Answers, startedHere: readonly string[]) {
  const cases = new Map<string, object>(Object.keys(IDS).map(first => [IDS[first]!, review(first, answers, startedHere.includes(first))]))
  const decide = (caseId: string, decision: object) => { const now = { caseId, ...decision }; cases.set(caseId, now); return now }
  api.resolveNin.mockImplementation(async (_facility: string, input: { nin: string }) => cases.get(IDS[Object.keys(IDS)[Number(input.nin.at(-1))]!]!))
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
    // The live backend doesn't say whose one opened by its ID is: only the name typed there is known.
    await heading(here || answers === 'new' ? 'Is this sale for Ada Example, born 2 Jan 1990?' : 'Is this sale for Ada Example?')
    const why = decided !== 'mine' ? 'Their registration had already been decided' : here ? MORE : BY_ID
    expect(screen.getByText(`${why}, so nothing has been added yet. ${differs ? `${differs} ` : ''}Adding this sale to their Health ID can’t be undone.`)).toBeTruthy()
    expect(button('Print slip')).toBeTruthy()
    expect(added()).toEqual([])
    await act(async () => { fireEvent.click(button(`Yes, add this sale to ${hid}`)) })
    expect(added()).toEqual([[bill, hid]])
    expect(sent()).toHaveLength(chosen ? 1 : 0)
  })
})

// ---- The way there, who else was there, and the email ----
const WAYS = ['straight', 'gone back to', 'opened by its ID', 'checked again', 'a colleague’s, opened by its ID'] as const
const OTHERS = ['nobody else', 'another started', 'another’s start lost', 'another’s start refused', 'another’s opened by its ID'] as const
const EMAILS = ['as it was', 'corrected on the form', 'another person’s on the form'] as const
interface There { readonly way: (typeof WAYS)[number]; readonly other: (typeof OTHERS)[number]; readonly email: (typeof EMAILS)[number]; readonly answers: Answers }
/** What is on the form is what goes on the straight way, so nobody else is on it then; the live backend has no "Check again". */
const THERE: readonly There[] = WAYS.flatMap(way => OTHERS.flatMap(other => EMAILS.flatMap(email => (['new', 'live'] as const).map(answers => ({ way, other, email, answers })))))
  .filter(({ way, email, answers }) => !(way === 'straight' && email === 'another person’s on the form') && !(way === 'checked again' && answers === 'live'))

/** The other person here, of the very same name, and what came of them. The form is there again after. */
async function meet(other: There['other']) {
  if (other === 'nobody else') return
  if (other === 'another’s opened by its ID') { await openById('Ada senior'); await press('Back'); return }
  if (other === 'another’s start lost') api.resolveNin.mockRejectedValueOnce(new HidApiError(504, 'lost'))
  if (other === 'another’s start refused') api.resolveNin.mockRejectedValueOnce(refusal(409))
  await start('Ada senior')
  if (other === 'another started') await press('Back')
  else await screen.findByText('No Health ID yet')
}

describe('the way there, who else was there, and the email: what is called before anything more is pressed', () => {
  // Every place in turn: the rule is the form's, and each place's own tests of it are below.
  it.each(THERE.map((row, index) => [`${row.way}, ${row.other}, the email ${row.email} (${row.answers} answers), on ${PLACES[index % PLACES.length]![0]}`, row, PLACES[index % PLACES.length]!] as const))(
    '%s', async (_title, { way, other, email, answers }, [, work, bill, , open]) => {
      const colleagues = way === 'a colleague’s, opened by its ID'
      identity(answers, colleagues ? ['Ada senior'] : other === 'another’s opened by its ID' ? ['Ada'] : ['Ada', 'Ada senior'])
      const first = email === 'corrected on the form' ? 'ada.old@example.test' : 'ada@example.test'
      const back = 'Go back to it: Ada Example, born 2 Jan 1990'
      await open()
      if (way === 'straight' || way === 'checked again') {
        await meet(other)
        await start('Ada', first)
        if (email === 'corrected on the form') { await press('Back'); await start('Ada') }
        if (email === 'another person’s on the form') { await press('Back'); await fill('Ada senior'); await press(back) }
        if (way === 'checked again') { await press('Check again'); await screen.findByText('Nobody has decided yet.') }
      } else {
        if (!colleagues) { await start('Ada', first); await press('Back') }
        await meet(other)
        if (email === 'another person’s on the form') await fill('Ada senior')
        else if (!colleagues || email === 'corrected on the form') await fill('Ada', email === 'as it was' ? first : undefined)
        if (way === 'gone back to') await press(back)
        else await openById('Ada')
      }
      await press('This is them: Ada Y Example')
      await settled()

      const straight = way === 'straight'; const alone = other === 'nobody else'
      const put = [[bill, 'HID-ZDEMYY']]
      expect({ sent: sent(), added: added() }).toEqual({ sent: straight ? ['ada@example.test'] : [], added: straight && alone ? put : [] })
      if (straight && alone) { expect(screen.queryByRole('heading', { name: /^Is this/ })).toBeNull(); return }

      const known = !colleagues || answers === 'new'
      if (!straight) {
        // Whose it is, and their own email or none: never the other person's.
        await heading('Their Health ID is HID-ZDEMYY')
        if (known) expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
        else type(/^Name/, 'Ada Example')
        expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe(colleagues ? '' : 'ada@example.test')
        if (colleagues) type(/^Email/, 'ada@example.test')
        await act(async () => { fireEvent.click(button('Send their Health ID')) })
      }
      await heading(`Is this ${work} for Ada Example${known ? ', born 2 Jan 1990' : ''}?`)
      expect({ sent: sent(), added: added() }).toEqual({ sent: ['ada@example.test'], added: [] })
      expect(api.enrollRegistration.mock.calls[0]?.[1]).toMatchObject({ caseId: CASE })
      const why = straight ? (other === 'another’s opened by its ID' ? ALSO : MORE) : way === 'opened by its ID' || colleagues ? BY_ID
        : way === 'gone back to' || email === 'another person’s on the form' ? 'You went back to their registration' : 'You pressed Check again for their registration'
      expect(screen.getByText(`${why}, so nothing has been added yet. Adding this ${work} to their Health ID can’t be undone.`)).toBeTruthy()
      await act(async () => { fireEvent.click(button(`Yes, add this ${work} to HID-ZDEMYY`)) })
      expect({ sent: sent(), added: added() }).toEqual({ sent: ['ada@example.test'], added: put })
    })
})

it('a mistyped Registration ID is nobody’s: the one person started after it goes through as before', async () => {
  identity('new', ['Ada'])
  const [, , bill, , open] = PLACES[0]!
  await open()
  api.registrationCase.mockRejectedValueOnce(new HidApiError(404, 'Identity’s own text'))
  await press('Open a registration')
  type(/^Registration ID/, IDS.Efe!)
  fireEvent.click(button('Open'))
  await screen.findByText('Not opened')
  await press('Back')
  await start('Ada')
  await press('This is them: Ada Y Example')
  await settled()
  expect([sent(), added()]).toEqual([['ada@example.test'], [[bill, 'HID-ZDEMYY']]])
})

it('a registration that couldn’t be opened is nobody’s either: nothing of it was shown', async () => {
  identity('new', ['Ada'])
  const [, , bill, , open] = PLACES[0]!
  await open()
  api.registrationCase.mockRejectedValueOnce(new HidApiError(503, 'Identity’s own text'))
  await press('Open a registration')
  type(/^Registration ID/, IDS.Efe!)
  fireEvent.click(button('Open'))
  await screen.findByText('Not opened')
  await press('Back')
  await start('Ada')
  await press('This is them: Ada Y Example')
  await settled()
  expect([sent(), added()]).toEqual([['ada@example.test'], [[bill, 'HID-ZDEMYY']]])
})

it('someone started twice, and not sent either time, has one way back: the newer', async () => {
  identity('live', ['Ada'])
  await PLACES[0]![4]()
  await start('Ada')
  await press('Back')
  // Their address was put right, so Identity made another registration for them.
  api.resolveNin.mockResolvedValue({ ...review('Ada', 'live', true), caseId: IDS.Efe })
  await start('Ada')
  await press('Back')
  expect(screen.getAllByRole('button', { name: 'Go back to it: Ada Example, born 2 Jan 1990' })).toHaveLength(1)
  api.registrationCase.mockClear()
  await press('Go back to it: Ada Example, born 2 Jan 1990')
  expect(api.registrationCase.mock.calls.map(call => call[1])).toEqual([IDS.Efe])
})

it('a registration that was turned down hides no other of theirs', async () => {
  identity('live', ['Ada'])
  await PLACES[0]![4]()
  await start('Ada')
  await press('Back')
  api.registrationCase.mockImplementation(async (_facility: string, caseId: string) => ({ ...review('Ada', 'live', true), caseId, status: caseId === CASE ? 'rejected' : 'review_required' }))
  api.resolveNin.mockResolvedValue({ ...review('Ada', 'live', true), caseId: IDS.Efe })
  await start('Ada')
  await press('Back')
  await press('Open a registration')
  type(/^Registration ID/, CASE)
  fireEvent.click(button('Open'))
  await screen.findByText('Not opened')
  await press('Back')
  expect(wayBack()).toEqual(['Ada Example’s registration isn’t finished: Born 2 Jan 1990. It is waiting for a decision.'])
})

it('someone who turns out to have a Health ID already: an older registration of theirs isn’t said to be waiting', async () => {
  identity('live', ['Ada', 'Bola'])
  await PLACES[0]![4]()
  for (const first of ['Ada', 'Bola']) { await start(first); await press('Back') }
  // Decided meanwhile on another approver's screen, so the NIN check finds them now.
  const has = { ...DECISION.Y, caseId: IDS.Efe, status: 'resolved_existing_identity', version: 1, candidateCount: 0 }
  api.resolveNin.mockResolvedValue(has)
  api.registrationCase.mockResolvedValue(has)
  await start('Ada')
  await heading('Their Health ID is HID-ZDEMYY')
  await press('Back')
  expect(wayBack()).toEqual(['Bola Example’s registration isn’t finished: Born 2 Jan 1990. It is waiting for a decision.'])
})

it('someone turned down twice: neither registration is said to be waiting', async () => {
  identity('live', ['Ada'])
  await PLACES[0]![4]()
  await start('Ada')
  await press('Back')
  // The first is turned down elsewhere, and so is the second, while it is on the screen.
  api.resolveNin.mockResolvedValue({ ...review('Ada', 'live', true), caseId: IDS.Efe })
  await start('Ada')
  await press('Back')
  expect(wayBack()).toHaveLength(1)
  api.registrationCase.mockImplementation(async (_facility: string, caseId: string) => ({ ...review('Ada', 'live', true), caseId, status: 'rejected' }))
  await press('Go back to it: Ada Example, born 2 Jan 1990')
  await screen.findByText('Health ID can’t make one for them. Send them to the registration desk.')
  expect(wayBack()).toEqual([])
})

it('each possible match’s button says their date of birth too, as two can have one name', async () => {
  identity('new', ['Ada'])
  await PLACES[0]![4]()
  await start('Ada')
  await heading('They may already have a Health ID')
  const said = (name: string) => document.getElementById(button(`This is them: ${name}`).getAttribute('aria-describedby') ?? '')?.textContent
  expect([said('Ada Y Example'), said('Ada X Example')]).toEqual(['Born 2 Jan 1990', 'Born 3 Jan 1990'])
})

it('one person whose mistyped date of birth is put right is asked about once more, in words that are true', async () => {
  identity('new', ['Ada'])
  await PLACES[0]![4]()
  await fill('Ada')
  type(/^Date of birth/, '1990-01-20')
  api.resolveNin.mockRejectedValueOnce(new HidApiError(422, 'Identity’s own text', { code: 'NIN_VERIFICATION_FAILED' }))
  await act(async () => { fireEvent.click(button('Create Health ID')) })
  await screen.findByText('No Health ID yet')
  await start('Ada')
  await press('This is them: Ada Y Example')
  await heading('Is this sale for Ada Example, born 2 Jan 1990?')
  expect(screen.getByText(`${MORE}, so nothing has been added yet. Adding this sale to their Health ID can’t be undone.`)).toBeTruthy()
  expect([sent(), added()]).toEqual([['ada@example.test'], []])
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
  const question = `Is this ${work} for Ada Example, born 2 Jan 1990?`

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
    await press('Go back to it: Ada Example, born 2 Jan 1990')
    if (how === 'decided here') await press('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    await settled()
    expect([sent(), added()]).toEqual([[], []])
    fireEvent.click(button('Send their Health ID'))
    expect(await heading(question)).toBeTruthy()
    expect(screen.queryByText(/by its Registration ID/)).toBeNull()
    expect(sent()).toEqual(['ada@example.test'])
    expect(added()).toEqual([])
    await act(async () => { fireEvent.click(button(`No, leave this ${work} as it is`)) })
    expect(added()).toEqual([])
    expect(screen.getByRole('button', { name: 'Go back to it: Bola Example, born 2 Jan 1990' })).toBeTruthy()
  })

  // Another Ada Example, started or only typed, and staff come back to the first.
  it.each(['typed', 'started'] as const)('two people of the same name, the second only %s: the first one’s Health ID never goes to the second one’s email', async how => {
    identity('new', ['Ada', 'Ada senior'])
    await open()
    await start('Ada')
    await press('Back')
    await (how === 'typed' ? fill : start)('Ada senior')
    if (how === 'started') await press('Back')
    await press('Go back to it: Ada Example, born 2 Jan 1990')
    await press('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    await settled()
    expect([sent(), added()]).toEqual([[], []])
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('ada@example.test')
  })

  it.each(['opened by its ID', 'gone back to'] as const)('an email put right on the form, then their registration %s: shown before anything goes', async how => {
    identity('live', ['Ada'])
    await open()
    await start('Ada', 'someone.else@example.test')
    await press('Back')
    type(/^Email/, 'ada.right@example.test')
    await (how === 'gone back to' ? press('Go back to it: Ada Example, born 2 Jan 1990') : openById('Ada'))
    await press('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    await settled()
    expect([sent(), added()]).toEqual([[], []])
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('ada.right@example.test')
    fireEvent.click(button('Send their Health ID'))
    await heading(question)
    expect([sent(), added()]).toEqual([['ada.right@example.test'], []])
  })

  it.each(['another’s start lost', 'another’s start refused', 'another’s opened by its ID'] as const)('%s, and then someone else is started: asks whose it is', async other => {
    identity('live', ['Ada', 'Ada senior'])
    await open()
    await meet(other)
    await start('Ada')
    await press('This is them: Ada Y Example')
    await heading(question)
    await settled()
    expect(screen.getByText(`${other === 'another’s opened by its ID' ? ALSO : MORE}, so nothing has been added yet. Adding this ${work} to their Health ID can’t be undone.`)).toBeTruthy()
    expect([sent(), added()]).toEqual([['ada@example.test'], []])
  })

  // Typed again they can be refused: the Health ID that was linked may have another name on it. So the way back stays.
  it.each(['decided here', 'decided by someone else', 'refused as it was sent'] as const)('Back before their Health ID is sent (%s): the way back to it stays, until it is sent', async how => {
    const BOLA = 'Bola Example’s registration isn’t finished: Born 2 Jan 1990. It is waiting for a decision.'
    const decidedByOther = identity('live', ['Ada', 'Bola'])
    await open()
    for (const first of ['Ada', 'Bola']) { await start(first); await press('Back') }
    if (how === 'decided by someone else') decidedByOther('Ada', 'Y')
    const back = 'Go back to it: Ada Example, born 2 Jan 1990'
    await press(back)
    if (how !== 'decided by someone else') await press('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    if (how === 'refused as it was sent') {
      api.enrollRegistration.mockRejectedValueOnce(refusal(409))
      fireEvent.click(button('Send their Health ID'))
      await screen.findByText('Health ID not sent')
      await press('Back')
      await heading('Their Health ID is HID-ZDEMYY')
    }
    await press('Back')
    expect(wayBack().sort()).toEqual([READY, BOLA])
    await press(back)
    await heading('Their Health ID is HID-ZDEMYY')
    await settled()
    expect(added()).toEqual([])
    const before = sent().length
    fireEvent.click(button('Send their Health ID'))
    await heading(question)
    expect(sent().slice(before)).toEqual(['ada@example.test'])
    await press(`No, leave this ${work} as it is`)
    expect(wayBack()).toEqual([BOLA])
    expect(added()).toEqual([])
  })

  it.each(['Create again', 'opened by its ID'] as const)('sent already, and then %s: nothing says it is still to be sent', async how => {
    identity('live', ['Ada'])
    await open()
    await start('Ada')
    await press('Back')
    await press('Go back to it: Ada Example, born 2 Jan 1990')
    await press('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    await press('Send their Health ID')
    await press(`No, leave this ${work} as it is`)
    if (how === 'Create again') await press('Create Health ID')
    else { await press('Open a registration'); type(/^Registration ID/, CASE); fireEvent.click(button('Open')) }
    await heading('Their Health ID is HID-ZDEMYY')
    await press('Back')
    expect(wayBack()).toEqual([])
    expect([sent(), added()]).toEqual([['ada@example.test'], []])
  })

  it('someone matches after all: no notice shows while the registration is read again', async () => {
    nobodyMatches()
    let answer: () => void = () => undefined
    api.approveNewRegistration.mockImplementation(async () => {
      api.registrationCase.mockImplementation(() => new Promise(resolve => { answer = () => resolve(review('Ada', 'new', true)) }))
      throw new HidApiError(409, 'Identity’s own text', { code: 'REGISTRATION_NEW_MATCH_FOUND' })
    })
    await open()
    await start('Ada')
    await waitFor(() => expect(api.approveNewRegistration).toHaveBeenCalled())
    await settled()
    expect(wayBack()).toEqual([])
    await act(async () => answer())
    await heading('They may already have a Health ID')
    expect([sent(), added()]).toEqual([[], []])
  })

  it('a registration made, and then the Health ID couldn’t be: the way back to it is there, and finishes it', async () => {
    nobodyMatches()
    api.approveNewRegistration.mockRejectedValueOnce(new HidApiError(503, 'Identity’s own text'))
    api.approveNewRegistration.mockResolvedValueOnce({ caseId: CASE, ...DECISION.new })
    api.enrollRegistration.mockImplementation(async (_facility: string, item: { patient: object }) => ({ ...item.patient, contactVerificationRequired: true, replayed: false }))
    await open()
    await start('Ada')
    await screen.findByText('No Health ID yet')
    expect(wayBack()).toEqual(['Ada Example’s registration isn’t finished: Born 2 Jan 1990. Go back to it to see what is left to do.'])
    await press('Go back to it: Ada Example, born 2 Jan 1990')
    await heading('They can have a new Health ID')
    expect([sent(), added()]).toEqual([[], []])
    await press('Send their Health ID')
    await heading(question)
    expect([sent(), added()]).toEqual([['ada@example.test'], []])
  })

  // Typed again, the NIN check finds them again.
  it('found by the NIN check, as they already have a Health ID: Back leaves nothing to finish', async () => {
    identity('new', [])
    const found = { caseId: CASE, ...DECISION.Y, status: 'resolved_existing_identity' }
    api.resolveNin.mockResolvedValue(found); api.registrationCase.mockResolvedValue(found)
    await open()
    await start('Ada')
    await heading('Their Health ID is HID-ZDEMYY')
    await press('Back')
    await screen.findByLabelText(/^First name/)
    expect(wayBack()).toEqual([])
  })

  it.each(['refused every time, as someone else sent it', 'lost'] as const)('the sending is %s: the way back says only what is known', async how => {
    const decidedByOther = identity('live', ['Ada'])
    await open()
    await start('Ada')
    await press('Back')
    decidedByOther('Ada', 'Y')
    await press('Go back to it: Ada Example, born 2 Jan 1990')
    await heading('Their Health ID is HID-ZDEMYY')
    api.enrollRegistration.mockRejectedValue(how === 'lost' ? new HidApiError(504, 'lost') : refusal(409))
    await press('Send their Health ID')
    if (how === 'lost') {
      await screen.findByText('Their Health ID may not have been sent')
      await press('Use HID-ZDEMYY without sending')
      await press(`No, leave this ${work} as it is`)
    } else {
      await screen.findByText('Their Health ID is made')
      await press('Back')
      await press('Back')
    }
    expect(wayBack()).toEqual([READY])
    expect(added()).toEqual([])
  })

  it('two people of the same name, both waiting: each is told by their date of birth, all the way to the last question', async () => {
    identity('new', ['Ada', 'Ada senior'])
    await open()
    for (const first of ['Ada', 'Ada senior']) { await start(first); await press('Back') }
    const notices = screen.getAllByText('Ada Example’s registration isn’t finished').map(title => title.closest('[data-intent]')?.textContent)
    expect(notices[0]).toContain('Born 2 Jan 1990. It is waiting for a decision.')
    expect(notices[1]).toContain('Born 6 May 1965. It is waiting for a decision.')
    await press('Go back to it: Ada Example, born 6 May 1965')
    await heading('They may already have a Health ID')
    expect(screen.getByText('Ada Example, born 6 May 1965')).toBeTruthy()
    await press('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    expect(screen.getByText('For Ada Example, born 6 May 1965')).toBeTruthy()
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('ada.senior@example.test')
    fireEvent.click(button('Send their Health ID'))
    expect(await heading(`Is this ${work} for Ada Example, born 6 May 1965?`)).toBeTruthy()
    expect([sent(), added()]).toEqual([['ada.senior@example.test'], []])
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
      .toContain('Health ID not sentNothing was sent. There may already be an account for this email, or for them, or the registration has changed. Press Back to type another email, or to open the registration again.')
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

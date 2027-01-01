import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { flushSync } from 'react-dom'
import type * as Router from 'react-router-dom'
import { BrowserRouter, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import { ageInYears } from '@hid/ui/display'
import { leaveFor, listenForBack } from '../../../../browserBack'
import { fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf } from './billingFixtures'
import { NewRequest } from '../../../../ehr-blue/departments/laboratory/NewRequest'
import { formsUsedOn } from '../../../../ehr-blue/departments/pharmacy/newHealthId'
import { GiveHealthId } from '../../../../ehr-blue/departments/pharmacy/saleAfter'
import { Sales } from '../../../../ehr-blue/departments/pharmacy/Sales'
import { Sell } from '../../../../ehr-blue/departments/pharmacy/Sell'
import type { Bill } from '../../../../ehr-blue/departments/commerce/api'
import { AtLocation, useRouteDrawer } from '../../../../ehr-blue/frame/routeDrawer'
import { AppShell } from '../../../../kasuwa/AppShell'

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
  linkExistingRegistration: vi.fn(), enrollRegistration: vi.fn(), listRegistrationCases: vi.fn(),
}))
const nav = vi.hoisted(() => ({ to: vi.fn() }))
vi.mock('react-router-dom', async importOriginal => {
  const router = await importOriginal<typeof Router>()
  return { ...router, useNavigate: () => { const go = router.useNavigate(); return ((...to: [never]) => { nav.to(...to); return go(...to) }) as typeof go } }
})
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
/** Who the sale or the request on screen is for, and their age where it says one. Bola, unless a test says otherwise. */
const customer = { name: 'Bola Example', born: '1990-01-02' }
const sale = (over: Partial<Bill> = {}): Bill => ({ ...bolas, displayName: customer.name, ...over })
const ada = () => { customer.name = 'Ada Example' }
const WHY = 'Asked for the date of birth and the place they registered.'
/** `inBrowser`: on the browser's own history, with a page before it, in the menus the EHR draws around it. */
const router = { inBrowser: false }
// As main.tsx does before the router starts.
listenForBack(window)
const PLACE_IN_MENU = { to: '/stock', label: 'Stock', icon: () => null }
function Around({ page }: { readonly page: ReactElement }) {
  const { drawer, location } = useRouteDrawer()
  const navigate = useNavigate()
  const at = drawer?.background ?? location
  return <><AtLocation location={at}><AppShell brand="Health ID" switcher={{ name: 'Demo Pharmacy', subtitle: 'Pharmacy' }} nav={[{ items: [PLACE_IN_MENU] }]} tabs={[]}
    create={{ label: 'Start', items: [{ to: '/provider/patients', label: 'Find a patient', hint: 'By Health ID', icon: () => null }] }}
    person={{ name: 'Demo Pharmacist', detail: 'Pharmacist', profileTo: '/profile' }} onSignOut={() => undefined}
    headerActions={<button type="button" onClick={() => leaveFor(() => navigate('/provider/help'))}>Help</button>}>
    <Routes location={at}><Route path="/before" element={<p>The page before</p>} /><Route path="/here" element={<div className="hid-ehr">{page}</div>} /><Route path="*" element={<p>Another page</p>} /></Routes>
  </AppShell></AtLocation>{drawer ? <p>A drawer over it</p> : null}</>
}
const show = (page: ReactElement) => {
  if (!router.inBrowser) return renderDept(page)
  // As the router leaves them: each page it opened is counted.
  window.history.pushState({ idx: 0, key: 'before' }, '', '/before'); window.history.pushState({ idx: 1, key: 'here' }, '', '/here')
  return render(<BrowserRouter><Around page={page} /></BrowserRouter>)
}

beforeEach(() => {
  vi.resetAllMocks()
  formsUsedOn.clear()
  begun.clear()
  router.inBrowser = false
  api.listRegistrationCases.mockResolvedValue({ view: 'mine', nextCursor: null, cases: [] })
  Object.assign(customer, { name: 'Bola Example', born: '1990-01-02' })
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  commerceApi.attachPatient = attachPatient
  attachPatient.mockResolvedValue(ok({ ...bolas, patient: { patientId: PATIENT, displayName: 'Ada Example', healthIdLast4: 'EMAA' }, version: bolas.version + 1 }))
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
/** A decision on the possible matches, with why it was made. */
const decide = async (name: string | RegExp) => {
  await heading('They may already have a Health ID')
  type(/^Why/, WHY)
  await act(async () => { fireEvent.click(button(name)) })
}
const heading = (name: string) => screen.findByRole('heading', { name })

/** Ada's registration, opened by its ID on Bola's sale or request, and decided there: her Health ID is shown, and nothing more. */
async function decideAdas(how: 'sent' | 'not sent') {
  await press('Open a registration')
  type(/^Registration ID/, CASE)
  fireEvent.click(button('Open'))
  await decide('Create Health ID')
  await heading('Their Health ID is HID-ZDEMAA')
  if (how === 'sent') { type(/^Email/, 'ada@example.test'); fireEvent.click(button('Send their Health ID')) } else fireEvent.click(button('Use HID-ZDEMAA without sending'))
  await screen.findByText('Health ID for Ada Example')
}

/** The lab's request on screen, made for the customer, up to the form. */
async function makeLabRequest() {
  await press(/^Add: Full blood count/)
  fireEvent.click(button('Continue'))
  fireEvent.change(await screen.findByLabelText(/^Full name/), { target: { value: customer.name } })
  type(/^Age/, String(ageInYears(customer.born)))
  fireEvent.click(screen.getByRole('radio', { name: 'Female' }))
  type(/^Phone/, '0803 123 4567')
  fireEvent.click(button('Continue'))
  await press('Skip')
  const make = await screen.findByRole('button', { name: /^Make request/ })
  await act(async () => { fireEvent.click(make) })
  await press('Done')
  await press('Make a Health ID')
}

/** Each place that form is, up to the form itself. */
const PLACES: ReadonlyArray<readonly [string, 'sale' | 'request', string, string, () => Promise<void>]> = [
  ['the sale just made (GiveHealthId)', 'sale', 'bill-of-bola', 'Bola Example · Bill B-000600', async () => {
    show(<GiveHealthId idBase="sale" facilityId="facility-demo" bill={sale()} closeTo="sale-title" onAttached={vi.fn()} />)
    await press('Give them a Health ID')
  }],
  ['Sell, once the sale is complete', 'sale', 'bill-of-bola', 'Bola Example · Bill B-000600', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [{ id: 'cat-ors', kind: 'drug', name: 'Oral rehydration salts', strength: null, form: 'other', prescriptionOnly: false,
      prices: { cashKobo: 0, hmo: [] }, stockKept: false, active: true, version: 1 }], nextPage: null })
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: sale({ handedOverAt: null }) })
    commerceApi.handOverSale = async () => ok({ handedOverAt: bolas.handedOverAt, bill: sale() })
    show(<Sell />)
    await press(/^Add: Oral rehydration salts/)
    fireEvent.click((await screen.findAllByRole('button', { name: /^(Take payment|Send to cashier)/ }))[0]!)
    await press('Handed over')
    await screen.findByText('Sale complete')
    await press('Give them a Health ID')
  }],
  ['a sale opened from Sales & receipts', 'sale', 'bill-of-bola', 'Bola Example · Bill B-000600', async () => {
    session.rest = 'bill-of-bola'
    commerceApi.bill = async () => ok(sale())
    show(<Sales />)
    await press('Give them a Health ID')
  }],
  ['the lab’s New request', 'request', 'lab-bill-of-bola', 'Bola Example · Bill B-000123', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [{ id: 'cat-1', kind: 'lab_test', name: 'Full blood count', prescriptionOnly: false,
      prices: { cashKobo: 500000 }, active: true, version: 1 }] })
    commerceApi.labWalkIn = async () => ok({ workItemIds: ['w-new'], bill: sale({ id: 'lab-bill-of-bola', number: 'B-000123', source: 'lab' }) })
    show(<NewRequest />)
    await makeLabRequest()
  }],
]

/**
 * What each page says once their Health ID is put on it. A request is on the person's record; a sale isn't: only the pharmacy's
 * own bill has their name, so nothing here says that it shows in their Health ID.
 */
const putOn = (work: string) => work === 'sale'
  ? 'This sale is under their name at this pharmacy. It doesn’t show in their Health ID yet.' : 'This request is on their Health ID.'
const cantBeUndone = (work: string) => work === 'sale'
  ? 'Putting this sale under their name can’t be undone.' : 'Adding this request to their Health ID can’t be undone.'
/** The button that says it is theirs. */
const yes = (work: string, hid = '') => work === 'sale' ? 'Yes, put this sale under their name' : `Yes, add this request to ${hid}`

describe.each(PLACES)('someone else’s registration opened by its ID on %s', (_where, work, bill, subject, open) => {
  it.each(['sent', 'not sent'] as const)('their Health ID, %s, is put on it only when staff say it is theirs, and once', async how => {
    await open()
    await decideAdas(how)
    expect(await heading(`Is this ${work} for Ada Example, born 2 Jan 1990?`)).toBeTruthy()
    expect(screen.getByText(subject)).toBeTruthy()
    const print = vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('refused') })
    fireEvent.click(button('Print slip'))
    expect(screen.getByText('Not printed. Print it again.')).toBeTruthy()
    print.mockRestore()
    expect(attachPatient).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(button(yes(work, 'HID-ZDEMAA'))) })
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
  'Ada senior': 'c0000000-0000-4000-8000-000000000004',
  // And one born on the same day as the first: only her NIN tells the two apart.
  'Ada twin': 'c0000000-0000-4000-8000-000000000005' }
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
  unlisted: { status: 'linked_existing', version: 2, candidateCount: 2, identityEvidence: 'nin', patient: { patientId: 'a0000000-0000-4000-8000-00000000000d', hid: 'HID-ZDEMQQ' } },
  new: { status: 'approved_new_identity', version: 2, candidateCount: 2, identityEvidence: 'nin', patient: { patientId: 'a0000000-0000-4000-8000-00000000000c', hid: 'HID-ZDENEW' } },
}
const MORE = 'More than one set of details was used here'
/** Only one person's details were typed, but someone else's registration was opened by its ID. */
const ALSO = 'Another registration was also opened here'
const BY_ID = 'You opened their registration by its Registration ID'
const DECIDED = 'This registration has already been decided. The decision is shown here, and nothing was changed now.'
/** What the decision was, said after it: a link says whose from the matches, a new one says that it is new. */
const LINKED = 'It was linked to a Health ID that already existed'
const NEW = 'A new Health ID was made for them.'
const refusal = (status: number) => new HidApiError(status, 'Identity’s own text', { code: 'CONFLICT' })
/** The emails a Health ID was sent to, and what was put on the sale or the request. */
const sent = () => api.enrollRegistration.mock.calls.map(call => call[2])
const added = () => attachPatient.mock.calls.map(call => call.slice(1, 3))
const settled = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

/** The registrations the form offers a way back to, as it says them: the title, then the rest. */
const wayBack = () => screen.queryAllByRole('button', { name: /^Go back to it/ }).map(go => {
  const title = go.closest('[data-intent]')!.querySelector('p')!
  // The Registration ID under it is an element of its own.
  return `${title.textContent}: ${[...title.nextElementSibling!.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim()}`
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

/** The registrations this member started, by case: each Create that reached Identity, and those of an earlier day. */
const begun = new Map<string, string>()
/** An Identity with these registrations under review. Returns the way someone else decides one meanwhile. */
function identity(answers: Answers, startedHere: readonly string[]) {
  const cases = new Map<string, object>(Object.keys(IDS).map(first => [IDS[first]!, review(first, answers, startedHere.includes(first))]))
  const decide = (caseId: string, decision: object) => { const now = { caseId, ...decision }; cases.set(caseId, now); return now }
  api.resolveNin.mockImplementation(async (_facility: string, input: { nin: string }) => {
    const caseId = IDS[Object.keys(IDS)[Number(input.nin.at(-1))]!]!
    if (!begun.has(caseId)) begun.set(caseId, new Date().toISOString())
    return cases.get(caseId)
  })
  api.registrationCase.mockImplementation(async (_facility: string, caseId: string) => cases.get(caseId))
  // The list says whose each is, on both backends: every one at the facility, or the member's own.
  api.listRegistrationCases.mockImplementation(async (_facility: string, { view, status }: { view: string; status?: string }) => ({ view, nextCursor: null,
    cases: Object.keys(IDS).map(first => ({ ...cases.get(IDS[first]!)!, fullName: `${first.split(' ')[0]} Example`, dateOfBirth: bornOn(first), createdAt: begun.get(IDS[first]!) }))
      .filter(item => (view !== 'mine' || item.createdAt !== undefined) && (!status || (item as { status?: string }).status === status)) }))
  api.approveNewRegistration.mockImplementation(async (_facility: string, item: { caseId: string }) => decide(item.caseId, DECISION.new))
  api.linkExistingRegistration.mockImplementation(async (_facility: string, item: { caseId: string }, patientId: string) => decide(item.caseId, patientId === Y.patientId ? DECISION.Y : DECISION.X))
  api.enrollRegistration.mockImplementation(async (_facility: string, item: { patient: { patientId: string; hid: string } }) => ({ ...item.patient, contactVerificationRequired: true, replayed: false }))
  return (first: string, decision: keyof typeof DECISION, status = 412) => {
    decide(IDS[first]!, DECISION[decision])
    api.approveNewRegistration.mockRejectedValue(refusal(status))
    api.linkExistingRegistration.mockRejectedValue(refusal(status))
  }
}

/**
 * Where a choice can be made: "This is them" by whoever started it here, and "Create Health ID" only by another approver, who
 * opened it by its ID. Up to the matches, with the way somebody else decides it meanwhile.
 */
const CHOICES = ['This is them: Ada Y Example', 'Create Health ID'] as const
async function toChoice(choice: (typeof CHOICES)[number], open: () => Promise<void>) {
  const own = choice !== 'Create Health ID'
  const decidedByOther = identity(own ? 'live' : 'new', own ? ['Ada'] : [])
  await open()
  await (own ? start : openById)('Ada')
  return decidedByOther
}

interface Row {
  readonly from: 'started here' | 'opened by its ID'; readonly people: 1 | 2; readonly press: 'This is them' | 'someone new'
  readonly decided: 'mine' | 'theirs, the same' | 'theirs, someone else' | 'theirs, a new Health ID'; readonly answers: Answers
}
/** Every way through: only an approver who didn't start it says "someone new", where the backend says who did, and for "someone new" the same is a new one. */
const ROWS: readonly Row[] = (['started here', 'opened by its ID'] as const).flatMap(from => ([1, 2] as const).flatMap(people =>
  (['new', 'live'] as const).flatMap(answers => (['This is them', 'someone new'] as const).flatMap(press =>
    (['mine', 'theirs, the same', 'theirs, someone else', 'theirs, a new Health ID'] as const).map(decided => ({ from, people, press, decided, answers }))))))
  .filter(row => row.press === 'This is them' || (row.decided !== 'theirs, a new Health ID' && row.from === 'opened by its ID' && row.answers === 'new'))

describe('what is emailed, and what goes on the sale, before anything more is pressed', () => {
  beforeEach(ada)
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
    await decide(choice === 'This is them' ? 'This is them: Ada Y Example' : 'Create Health ID')
    await settled()

    const { hid } = DECISION[outcome].patient
    const chosen = decided === 'mine' && here
    const unasked = chosen && people === 1
    expect({ sent: sent(), added: added() }).toEqual({ sent: chosen ? ['ada@example.test'] : [], added: unasked ? [[bill, hid]] : [] })
    expect(document.body.textContent).toContain(hid)
    const said = decided === 'mine' ? [] : decided !== 'theirs, the same' ? [DECIDED]
      : [`${DECIDED} ${outcome === 'new' ? NEW : `${LINKED}, for Ada Y Example, born 2 Jan 1990.`}`]
    expect(screen.queryAllByText(new RegExp(`^${DECIDED}`)).map(line => line.textContent)).toEqual(said)
    if (unasked) { expect(screen.queryByRole('heading', { name: /^Is this sale for/ })).toBeNull(); return }

    // Not what they chose: whose it is, in so many words.
    const differs = decided === 'theirs, a new Health ID' ? 'This is a new Health ID, not the one you chose. You chose Ada Y Example, born 2 Jan 1990.'
      : decided !== 'theirs, someone else' ? '' : choice === 'someone new' ? 'This is not a new Health ID. It is for Ada X Example, born 3 Jan 1990, who already had one.'
        : 'This is another person’s Health ID, not the one you chose. It is for Ada X Example, born 3 Jan 1990. You chose Ada Y Example, born 2 Jan 1990.'
    if (differs) expect(document.body.textContent).toContain(differs)
    else expect(document.body.textContent).not.toMatch(/you chose|not a new Health ID/i)
    if (!chosen) fireEvent.click(button(`Use ${hid} without sending`))
    // The live backend doesn't say whose one opened by its ID is: the registration list does. Linked to someone else than staff
    // chose, it is that person's Health ID, on the screen and on the slip.
    const [name, born] = decided === 'theirs, someone else' ? ['Ada X Example', '3 Jan 1990'] : ['Ada Example', '2 Jan 1990']
    await heading(`Is this sale for ${name}, born ${born}?`)
    expect(screen.getByText(`Health ID for ${name}`)).toBeTruthy()
    expect(document.querySelector('[data-receipt-print="health-id"]')?.textContent).toContain(`Health ID for${name}${hid}`)
    const why = decided !== 'mine' ? 'Their registration had already been decided' : here ? MORE : BY_ID
    expect(screen.getByText(`${why}, so nothing has been added yet. ${differs ? `${differs} Ask the approver who decided it first. ` : ''}${cantBeUndone('sale')}`)).toBeTruthy()
    expect(button('Print slip')).toBeTruthy()
    expect(added()).toEqual([])
    await act(async () => { fireEvent.click(button(yes('sale'))) })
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
  beforeEach(ada)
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
      await decide('This is them: Ada Y Example')
      await settled()

      const straight = way === 'straight'; const alone = other === 'nobody else'
      const put = [[bill, 'HID-ZDEMYY']]
      expect({ sent: sent(), added: added() }).toEqual({ sent: straight ? ['ada@example.test'] : [], added: straight && alone ? put : [] })
      if (straight && alone) { expect(screen.queryByRole('heading', { name: /^Is this/ })).toBeNull(); return }

      if (!straight) {
        // Whose it is, and their own email or none: never the other person's.
        await heading('Their Health ID is HID-ZDEMYY')
        expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
        expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe(colleagues ? '' : 'ada@example.test')
        if (colleagues) type(/^Email/, 'ada@example.test')
        await act(async () => { fireEvent.click(button('Send their Health ID')) })
      }
      await heading(`Is this ${work} for Ada Example, born 2 Jan 1990?`)
      expect({ sent: sent(), added: added() }).toEqual({ sent: ['ada@example.test'], added: [] })
      expect(api.enrollRegistration.mock.calls[0]?.[1]).toMatchObject({ caseId: CASE })
      const why = straight ? (other === 'another’s opened by its ID' ? ALSO : MORE) : way === 'opened by its ID' || colleagues ? BY_ID
        : way === 'gone back to' || email === 'another person’s on the form' ? 'You went back to their registration' : 'You pressed Check again for their registration'
      expect(screen.getByText(`${why}, so nothing has been added yet. ${cantBeUndone(work)}`)).toBeTruthy()
      await act(async () => { fireEvent.click(button(yes(work, 'HID-ZDEMYY'))) })
      expect({ sent: sent(), added: added() }).toEqual({ sent: ['ada@example.test'], added: put })
    })
})

it('a mistyped Registration ID is nobody’s: the one person started after it goes through as before', async () => {
  ada()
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
  await decide('This is them: Ada Y Example')
  await settled()
  expect([sent(), added()]).toEqual([['ada@example.test'], [[bill, 'HID-ZDEMYY']]])
})

it('a registration that couldn’t be opened is nobody’s either: nothing of it was shown', async () => {
  ada()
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
  await decide('This is them: Ada Y Example')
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
  ada()
  identity('new', ['Ada'])
  await PLACES[0]![4]()
  await fill('Ada')
  type(/^Date of birth/, '1990-01-20')
  api.resolveNin.mockRejectedValueOnce(new HidApiError(422, 'Identity’s own text', { code: 'NIN_VERIFICATION_FAILED' }))
  await act(async () => { fireEvent.click(button('Create Health ID')) })
  await screen.findByText('No Health ID yet')
  await start('Ada')
  await decide('This is them: Ada Y Example')
  await heading('Is this sale for Ada Example, born 2 Jan 1990?')
  expect(screen.getByText(`${MORE}, so nothing has been added yet. ${cantBeUndone('sale')}`)).toBeTruthy()
  expect([sent(), added()]).toEqual([['ada@example.test'], []])
})

it('an accepted decision that answers with another person than the one pressed is shown, and neither sent nor added', async () => {
  identity('new', ['Ada'])
  api.linkExistingRegistration.mockResolvedValue({ caseId: CASE, ...DECISION.X })
  await PLACES[0]![4]()
  await start('Ada')
  await decide('This is them: Ada Y Example')
  await heading('Their Health ID is HID-ZDEMXX')
  await settled()
  expect(screen.getByText(/^This is another person’s Health ID, not the one you chose\./)).toBeTruthy()
  expect(screen.getByText('For Ada X Example, born 3 Jan 1990. The registration was for Ada Example, born 2 Jan 1990.')).toBeTruthy()
  expect([sent(), added()]).toEqual([[], []])
})

it.each(CHOICES)('a colleague linked someone the matches didn’t list (“%s” pressed): nobody can see whose it is, so it can’t be sent or used here', async choice => {
  ada()
  const decidedByOther = await toChoice(choice, PLACES[0]![4])
  decidedByOther('Ada', 'unlisted')
  await decide(choice)
  await heading('Their Health ID is HID-ZDEMQQ')
  await settled()
  expect(screen.getByText(/^This is (another person’s Health ID, not the one you chose|not a new Health ID)\./).textContent)
    .toContain('We couldn’t see whose it is, so it can’t be sent or used here. Ask the approver who decided it.')
  expect(screen.getByText('The registration was for Ada Example, born 2 Jan 1990.')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/For Ada Example|send it/)
  expect(screen.queryByLabelText(/^Email/)).toBeNull()
  expect(screen.queryByRole('button', { name: /send|^Use /i })).toBeNull()
  await press('Back')
  expect([sent(), added()]).toEqual([[], []])
})

it.each([['Go back to it', 'X'], ['opened by its ID', 'X'], ['Go back to it', 'unlisted'], ['opened by its ID', 'unlisted']] as const)(
  'Back from a Health ID that a colleague decided otherwise on, and to it again (%s, %s): still says whose it is, and to ask first', async (way, decision) => {
    ada()
    const decidedByOther = identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada')
    decidedByOther('Ada', decision)
    await decide('This is them: Ada Y Example')
    const title = `Their Health ID is ${DECISION[decision].patient.hid}`
    await heading(title)
    await press('Back')
    // Nothing here says to go on and send it.
    expect(wayBack()).toEqual(['Ada Example’s registration was decided: Born 2 Jan 1990. Go back to it to see what was decided.'])
    if (way === 'Go back to it') await press(/^Go back to it/)
    else { await press('Open a registration'); type(/^Registration ID/, CASE); fireEvent.click(button('Open')) }
    await heading(title)
    await settled()
    expect(screen.getByText(/^This is another person’s Health ID, not the one you chose\./).textContent).toMatch(/Ask the approver who decided it/)
    expect(document.body.textContent).not.toMatch(/For Ada Example|Check their email/)
    if (decision === 'unlisted') expect(screen.queryByRole('button', { name: /^Send|^Use / })).toBeNull()
    else {
      expect(screen.getByText('For Ada X Example, born 3 Jan 1990. The registration was for Ada Example, born 2 Jan 1990.')).toBeTruthy()
      expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
      fireEvent.click(button('Use HID-ZDEMXX without sending'))
      await heading('Is this sale for Ada X Example, born 3 Jan 1990?')
    }
    expect([sent(), added()]).toEqual([[], []])
  })

// ---- What was decided, said each time a registration is read again ----
describe('a registration decided meanwhile', () => {
  beforeEach(ada)
  // Only the new backend says who started it, and so only there the match screen has “Check again”.
  const ways = [['Check again', 'new'], ['Go back to it', 'new'], ['Go back to it', 'live']] as const
  const again = async (way: string) => { if (way === 'Go back to it') await press('Back'); await press(way === 'Check again' ? way : /^Go back to it/) }

  it.each(ways)('“%s” (%s answers), linked to someone else than the registered name: names them, and to ask that approver first', async (way, answers) => {
    const decidedByOther = identity(answers, ['Ada'])
    await PLACES[0]![4]()
    await start('Ada')
    await heading('They may already have a Health ID')
    decidedByOther('Ada', 'Y')
    await again(way)
    await heading('Their Health ID is HID-ZDEMYY')
    expect(screen.getByText('For Ada Y Example, born 2 Jan 1990. The registration was for Ada Example, born 2 Jan 1990.')).toBeTruthy()
    expect(screen.getByText(`${LINKED}, for Ada Y Example, born 2 Jan 1990. Ask the approver who decided it first, before you send it or use it.`)).toBeTruthy()
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
    expect(button('Send their Health ID').className).toBe(button('Use HID-ZDEMYY without sending').className)
    fireEvent.click(button('Use HID-ZDEMYY without sending'))
    await heading('Is this sale for Ada Y Example, born 2 Jan 1990?')
    expect(screen.getByText('Health ID for Ada Y Example')).toBeTruthy()
    expect([sent(), added()]).toEqual([[], []])
  })

  it.each(ways)('“%s” (%s answers), linked to someone of the same name and date of birth: says so, and sending is the main button', async (way, answers) => {
    const decidedByOther = identity(answers, ['Ada'])
    const same = { ...review('Ada', answers, true), candidates: [{ ...Y, fullName: 'ada  Example' }, X] }
    api.registrationCase.mockResolvedValueOnce(same)
    await PLACES[0]![4]()
    await start('Ada')
    await heading('They may already have a Health ID')
    decidedByOther('Ada', 'Y')
    await again(way)
    await heading('Their Health ID is HID-ZDEMYY')
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect(screen.getByText(`${DECIDED} ${LINKED}, for ada  Example, born 2 Jan 1990.`, { normalizer: text => text })).toBeTruthy()
    expect(document.body.textContent).not.toContain('Ask the approver')
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('submit')
  })

  it.each(ways)('“%s” (%s answers), a new Health ID made: says so', async (way, answers) => {
    const decidedByOther = identity(answers, ['Ada'])
    await PLACES[0]![4]()
    await start('Ada')
    await heading('They may already have a Health ID')
    decidedByOther('Ada', 'new')
    await again(way)
    await heading('Their Health ID is HID-ZDENEW')
    expect(screen.getByText(`${DECIDED} ${NEW}`)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Ask the approver')
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('submit')
  })

  it('linked here just now, not sent, and gone back to: it was staff’s own choice, so nobody else is asked first', async () => {
    identity('new', ['Ada'])
    api.enrollRegistration.mockRejectedValue(refusal(409))
    await PLACES[0]![4]()
    await start('Ada')
    await decide('This is them: Ada Y Example')
    await screen.findByText('Health ID not sent')
    await press('Back'); await press('Back')
    await press(/^Go back to it/)
    await heading('Their Health ID is HID-ZDEMYY')
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect(screen.getByText(`${DECIDED} ${LINKED}, for Ada Y Example, born 2 Jan 1990.`)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Ask the approver')
  })

  it.each(PLACES.flatMap(([where, work, , , open]) => (['new', 'live'] as const).map(answers => [answers, where, work, open] as const)))(
    'opened by its Registration ID in a new form (%s answers, %s), linked: says that it can’t show whose, and to ask that approver first', async (answers, _where, work, open) => {
    identity(answers, [])('Ada', 'Y')
    await open()
    await press('Open a registration'); type(/^Registration ID/, CASE); fireEvent.click(button('Open'))
    await heading('Their Health ID is HID-ZDEMYY')
    expect(screen.getByText('The registration was for Ada Example, born 2 Jan 1990.')).toBeTruthy()
    expect(screen.getByText(`${LINKED}. We can’t show here whose it is. Ask the approver who decided it first, before you send it or use it.`)).toBeTruthy()
    expect(document.body.textContent).not.toContain('For Ada Example')
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
    fireEvent.click(button('Use HID-ZDEMYY without sending'))
    // Nobody is said to be its owner: not in the question, on the panel or on the slip, also once it is added.
    await heading(`Is HID-ZDEMYY this ${work === 'sale' ? 'customer' : 'patient'}’s Health ID?`)
    expect(screen.getByText(new RegExp(`${LINKED}. We can’t show here whose it is. Ask the approver who decided it first. ${cantBeUndone(work)}`))).toBeTruthy()
    const registered = () => {
      expect(screen.getByText('Registered as Ada Example')).toBeTruthy()
      expect(document.querySelector('[data-receipt-print="health-id"]')?.textContent).toContain('Registered asAda ExampleHID-ZDEMYY')
      expect(document.body.textContent).not.toMatch(/Health ID for ?Ada/)
    }
    registered()
    await act(async () => { fireEvent.click(button(yes(work, 'HID-ZDEMYY'))) })
    await screen.findByText(putOn(work))
    registered()
  })

  it('opened by its Registration ID in a new form, a new Health ID: says so, and sending is the main button', async () => {
    identity('live', [])('Ada', 'new')
    await PLACES[0]![4]()
    await press('Open a registration'); type(/^Registration ID/, CASE); fireEvent.click(button('Open'))
    await heading('Their Health ID is HID-ZDENEW')
    expect(screen.getByText(`${DECIDED} ${NEW}`)).toBeTruthy()
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('submit')
  })
})

describe('what staff chose, though its answer was lost', () => {
  beforeEach(ada)
  const NOT_YOURS = 'This is another person’s Health ID, not the one you chose. It is for Ada X Example, born 3 Jan 1990. You chose Ada Y Example, born 2 Jan 1990.'
  const ways = [['Check again', 'new'], ['Go back to it', 'new'], ['Go back to it', 'live']] as const
  /** Ada is started, "This is them: Ada Y Example" is pressed, and nothing comes of it that this form hears. */
  async function pressLost(answers: Answers) {
    const decidedByOther = identity(answers, ['Ada'])
    await PLACES[0]![4]()
    await start('Ada')
    api.linkExistingRegistration.mockRejectedValueOnce(new HidApiError(504, 'lost'))
    await decide('This is them: Ada Y Example')
    await screen.findByText('We don’t know yet if this was done')
    return decidedByOther
  }
  const again = async (way: string) => { if (way === 'Go back to it') await press('Back'); await press(way === 'Check again' ? way : /^Go back to it/) }

  it.each(ways)('a colleague linked someone else, seen by “%s” (%s answers): says so, whose it is, and to ask first', async (way, answers) => {
    (await pressLost(answers))('Ada', 'X')
    await again(way)
    await heading('Their Health ID is HID-ZDEMXX')
    expect(screen.getByText(`${NOT_YOURS} Ask the approver who decided it first, before you send it or use it.`)).toBeTruthy()
    expect(screen.getByText('For Ada X Example, born 3 Jan 1990. The registration was for Ada Example, born 2 Jan 1990.')).toBeTruthy()
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
    expect([sent(), added()]).toEqual([[], []])
  })

  it('refused, and it couldn’t be read again just then: what staff chose is remembered all the same', async () => {
    const decidedByOther = identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada')
    decidedByOther('Ada', 'X')
    api.registrationCase.mockRejectedValueOnce(new HidApiError(504, 'lost'))
    await decide('This is them: Ada Y Example')
    await screen.findByText('Not done')
    await again('Go back to it')
    await heading('Their Health ID is HID-ZDEMXX')
    expect(screen.getByText(`${NOT_YOURS} Ask the approver who decided it first, before you send it or use it.`)).toBeTruthy()
  })

  it.each(ways)('a colleague linked someone the matches didn’t list, seen by “%s” (%s answers): it can’t be sent or used here', async (way, answers) => {
    (await pressLost(answers))('Ada', 'unlisted')
    await again(way)
    await heading('Their Health ID is HID-ZDEMQQ')
    expect(screen.queryByRole('button', { name: /^Send|^Use / })).toBeNull()
  })

  it.each(ways)('it had gone through, seen by “%s” (%s answers): nobody else is to be asked, and sending is the main button', async (way, answers) => {
    (await pressLost(answers))('Ada', 'Y')
    await again(way)
    await heading('Their Health ID is HID-ZDEMYY')
    expect(document.body.textContent).not.toMatch(/Ask the approver|you chose/i)
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('submit')
  })

  it('a decision that is another one the next time it is read is held against what staff chose each time', async () => {
    const decidedByOther = await pressLost('live')
    decidedByOther('Ada', 'X')
    await again('Go back to it')
    await heading('Their Health ID is HID-ZDEMXX')
    decidedByOther('Ada', 'new')
    await again('Go back to it')
    await heading('Their Health ID is HID-ZDENEW')
    expect(screen.getByText(/^This is a new Health ID, not the one you chose\. You chose Ada Y Example, born 2 Jan 1990\. Ask the approver who decided it first/)).toBeTruthy()
    decidedByOther('Ada', 'Y')
    await again('Go back to it')
    await heading('Their Health ID is HID-ZDEMYY')
    expect(document.body.textContent).not.toContain('Ask the approver')
    await press('Back')
    expect(wayBack()).toEqual([READY])
  })
})

/** The NIN is on the Health ID a colleague chose by then: the same person typed again, with anything changed, is found by it. */
describe('the same person started again after a colleague decided', () => {
  beforeEach(ada)
  const ANOTHER = 'c0000000-0000-4000-8000-000000000009'
  /** The NIN check finds them by the decision on the first registration; `first`: what reading that one again says. */
  async function createAgain(decision: keyof typeof DECISION, change: () => void = () => type(/^Phone/, '0803 765 4321'),
    first: () => object = () => ({ ...DECISION[decision], caseId: CASE })) {
    const found = { ...DECISION[decision], caseId: ANOTHER, status: 'resolved_existing_identity' }
    api.resolveNin.mockResolvedValue(found)
    api.registrationCase.mockImplementation(async (_facility: string, caseId: string) => (caseId === CASE ? first() : found))
    change()
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await heading(`Their Health ID is ${DECISION[decision].patient.hid}`)
    await settled()
  }
  const cautioned = () => /Ask the approver who decided it/.test(document.body.textContent ?? '')

  it.each([
    ['only their phone changed', () => type(/^Phone/, '0803 765 4321')],
    ['their name spelt right', () => type(/^First name/, 'Adah')],
  ] as const)('after it was said to be somebody else’s (%s): it is said again', async (_how, change) => {
    const decidedByOther = identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); decidedByOther('Ada', 'X'); await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMXX')
    await press('Back')
    await createAgain('X', change)
    expect(screen.getByText(/^This is another person’s Health ID, not the one you chose\. It is for Ada X Example, born 3 Jan 1990\./)).toBeTruthy()
    expect(screen.getByText(/^For Ada X Example, born 3 Jan 1990\. The registration was for/)).toBeTruthy()
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
    fireEvent.click(button('Use HID-ZDEMXX without sending'))
    await heading('Is this sale for Ada X Example, born 3 Jan 1990?')
    expect([sent(), added()]).toEqual([[], []])
  })

  it.each(CHOICES)('after one nobody could see whose it is (“%s” pressed): it still can’t be sent or used', async choice => {
    const decidedByOther = await toChoice(choice, PLACES[0]![4])
    decidedByOther('Ada', 'unlisted'); await decide(choice)
    await heading('Their Health ID is HID-ZDEMQQ')
    await press('Back')
    await fill('Ada')
    await createAgain('unlisted')
    expect(cautioned()).toBe(true)
    expect(screen.queryByRole('button', { name: /^Send|^Use / })).toBeNull()
  })

  it.each(['a colleague', 'staff here'])('one made without a NIN, opened by its ID and linked by %s: typed with the NIN, their Health ID can be sent', async by => {
    identity('new', [])
    const none = { ...review('Ada', 'new', false), identityEvidence: 'none' }, linked = { ...DECISION.Y, caseId: CASE, identityEvidence: 'none' }
    api.registrationCase.mockResolvedValue(none)
    api.linkExistingRegistration.mockImplementation(async () => { api.registrationCase.mockResolvedValue(linked); return linked })
    await PLACES[2]![4]()
    await press('Open a registration'); type(/^Registration ID/, CASE); fireEvent.click(button('Open'))
    await heading('They may already have a Health ID')
    if (by === 'staff here') { await decide('This is them: Ada Y Example'); await heading('Their Health ID is HID-ZDEMYY'); await press(/^Use HID/); await press(/^No, leave/) } else await press('Back')
    await fill('Ada')
    await createAgain('Y', undefined, () => linked)
    expect(screen.getByLabelText(/^Email/)).toBeTruthy()
    expect(button('Send their Health ID')).toBeTruthy()
    expect(document.body.textContent).not.toContain('without a NIN')
  })

  it('one opened by its ID and sent from here: typed again, no way back to it is offered', async () => {
    identity('new', [])
    await PLACES[2]![4]()
    await openById('Ada')
    await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    type(/^Email/, 'ada@example.test')
    await act(async () => { fireEvent.click(button('Send their Health ID')) })
    await press(/^No, leave/)
    await fill('Ada')
    await createAgain('Y')
    await press('Back')
    expect(wayBack()).toEqual([])
    expect(sent()).toEqual(['ada@example.test'])
  })

  it('one that was waiting for a new Health ID when it was opened by its ID, linked by a colleague since: typed again, it is said', async () => {
    identity('new', [])
    const waits = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0, identityEvidence: 'nin', fullName: 'Ada Example', dateOfBirth: '1990-01-02' }
    api.registrationCase.mockResolvedValue(waits)
    await PLACES[2]![4]()
    await press('Open a registration'); type(/^Registration ID/, CASE); fireEvent.click(button('Open'))
    await heading('They can have a new Health ID')
    await press('Back')
    await fill('Ada')
    await createAgain('unlisted')
    expect(cautioned()).toBe(true)
  })

  it('with somebody else typed in between: it is said again', async () => {
    const decidedByOther = identity('live', ['Ada', 'Bola'])
    await PLACES[0]![4]()
    await start('Ada'); decidedByOther('Ada', 'X'); await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMXX')
    await press('Back'); await start('Bola'); await press('Back')
    await fill('Ada')
    await createAgain('X')
    expect(cautioned()).toBe(true)
  })

  it.each(['the answer to what they chose was lost', 'they had only seen the matches'] as const)('and nothing was said of it yet (%s): it is said now', async how => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada')
    await heading('They may already have a Health ID')
    if (how !== 'they had only seen the matches') {
      api.linkExistingRegistration.mockRejectedValueOnce(new HidApiError(504, 'lost'))
      await decide('This is them: Ada Y Example')
      await screen.findByText('We don’t know yet if this was done')
    }
    await press('Back')
    await createAgain('X')
    expect(screen.getByText(how === 'they had only seen the matches' ? /^It was linked to a Health ID that already existed, for Ada X Example, born 3 Jan 1990\. Ask the approver/
      : /^This is another person’s Health ID, not the one you chose\. It is for Ada X Example/)).toBeTruthy()
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
  })

  it.each([[CHOICES[0], 'Y'], [CHOICES[1], 'new']] as const)('and it is what staff chose themselves (%s): nobody else is to be asked', async (choice, decision) => {
    await toChoice(choice, PLACES[0]![4])
    api.enrollRegistration.mockRejectedValue(refusal(409))
    await decide(choice)
    if (choice === 'Create Health ID') { await heading('Their Health ID is HID-ZDENEW'); type(/^Email/, 'ada@example.test'); fireEvent.click(button('Send their Health ID')) }
    await screen.findByText(/^(Health ID not sent|Their Health ID is made)$/)
    await press('Back'); await press('Back')
    await fill('Ada')
    await createAgain(decision)
    expect(cautioned()).toBe(false)
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('submit')
  })

  // Each place, and both kinds of answers: what was decided on the first registration is what counts, whatever staff type next.
  describe.each(PLACES)('on %s', (_where, work, _bill, _subject, open) => {
    it.each(['live', 'new'] as const)('a colleague made them a new Health ID, after “This is them” was refused (%s answers): it is theirs, and it can be used', async answers => {
      const decidedByOther = identity(answers, ['Ada'])
      await open()
      await start('Ada')
      api.linkExistingRegistration.mockRejectedValueOnce(new HidApiError(503, 'busy'))
      await decide('This is them: Ada Y Example')
      await screen.findByText('We don’t know yet if this was done')
      decidedByOther('Ada', 'new')
      await press('Back')
      await createAgain('new')
      expect(screen.getByText(/^This is a new Health ID, not the one you chose\. You chose Ada Y Example, born 2 Jan 1990\. Ask the approver/)).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/another person’s/)
      await press('Back')
      expect(wayBack()).toEqual(['Ada Example’s registration was decided: Born 2 Jan 1990. Go back to it to see what was decided.'])
      await press(/^Go back to it/)
      fireEvent.click(await screen.findByRole('button', { name: 'Use HID-ZDENEW without sending' }))
      await heading(`Is this ${work} for Ada Example, born 2 Jan 1990?`)
      expect([sent(), added()]).toEqual([[], []])
    })

    it.each(['live', 'new'] as const)('a colleague linked them to somebody not listed, and the answer to “new” was lost (%s answers): it can’t be sent or used', async answers => {
      identity(answers, ['Ada'])
      const pending = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
      api.resolveNin.mockResolvedValueOnce(pending); api.registrationCase.mockResolvedValueOnce(pending)
      api.approveNewRegistration.mockRejectedValueOnce(new HidApiError(504, 'lost'))
      await open()
      await start('Ada')
      await screen.findByText('No Health ID yet')
      await createAgain('unlisted')
      expect(screen.getByText('This is not a new Health ID. We couldn’t see whose it is, so it can’t be sent or used here. Ask the approver who decided it.')).toBeTruthy()
      expect(screen.queryByRole('button', { name: /^Send|^Use / })).toBeNull()
      expect([sent(), added()]).toEqual([[], []])
    })
  })

  it('the first registration can’t be read just then: nobody is said to be somebody else, the approver is asked first, and the way back stays', async () => {
    const decidedByOther = identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada')
    api.linkExistingRegistration.mockRejectedValueOnce(new HidApiError(503, 'busy'))
    await decide('This is them: Ada Y Example')
    await screen.findByText('We don’t know yet if this was done')
    decidedByOther('Ada', 'new')
    await press('Back')
    await createAgain('new', undefined, () => { throw new HidApiError(504, 'lost') })
    expect(screen.getByText('We can’t show here whose it is. Ask the approver who decided it first, before you send it or use it.')).toBeTruthy()
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
    expect(button('Use HID-ZDENEW without sending')).toBeTruthy()
    await press('Back')
    expect(wayBack()).toHaveLength(1)
  })

  it('first opened by its Registration ID, then typed with another spelling: whose Health ID it is stays said', async () => {
    const decidedByOther = identity('live', [])
    await PLACES[0]![4]()
    await openById('Ada'); decidedByOther('Ada', 'X'); await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMXX')
    await press('Back')
    await fill('Ada'); type(/^First name/, 'Adaeze')
    await createAgain('X')
    expect(screen.getByText('For Ada X Example, born 3 Jan 1990. The registration was for Adaeze Example, born 2 Jan 1990.')).toBeTruthy()
    expect(cautioned()).toBe(true)
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
  })

  it('first opened by its Registration ID with nobody seeing whose it is, then typed with another spelling: that is still said', async () => {
    const decidedByOther = identity('live', [])
    await PLACES[0]![4]()
    await openById('Ada'); decidedByOther('Ada', 'unlisted'); await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMQQ')
    await press('Back')
    await fill('Ada'); type(/^First name/, 'Adaeze')
    await createAgain('unlisted')
    expect(cautioned()).toBe(true)
    expect(document.body.textContent).not.toContain('You chose')
    expect((button('Send their Health ID') as HTMLButtonElement).type).toBe('button')
  })

  it('once theirs is sent, an earlier one of the same NIN with another spelling is not called unfinished', async () => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    type(/^First name/, 'Adah')
    const pending = { caseId: ANOTHER, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
    api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending)
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await heading('Is this sale for Adah Example, born 2 Jan 1990?')
    fireEvent.click(button('No, leave this sale as it is'))
    await screen.findByLabelText(/^First name/)
    expect(wayBack()).toEqual([])
  })

  it('another person of the same name and another NIN keeps nothing of it', async () => {
    const decidedByOther = identity('live', ['Ada', 'Ada senior'])
    await PLACES[0]![4]()
    await start('Ada'); decidedByOther('Ada', 'X'); await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMXX')
    await press('Back')
    await fill('Ada senior')
    await createAgain('unlisted')
    expect(cautioned()).toBe(false)
    expect(screen.getByText('For Ada Example, born 6 May 1965')).toBeTruthy()
  })
})

// ---- Another person, another form ----
describe('somebody else in the form', () => {
  const CONTACT = [/^Email/, /^Phone/, /^Address/, /^City or town/, /^State/, /^Local government area/, /^Does the patient already have a Health ID/] as const
  const box = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement
  const agreed = () => screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }) as HTMLInputElement
  const values = () => [...CONTACT.map(label => box(label).value), agreed().checked]
  const EMPTY = ['', '', '', '', '', '', '', false]
  const ADAS = ['ada@example.test', '0803 123 4567', '3 Example Street', 'Ikeja', 'LA', 'Ikeja', 'no', true]
  const NOTE = 'The details above changed, so the rest was emptied. Fill it in for this person, and ask if they agree.'
  const change = (label: RegExp, value: string) => { type(label, value); fireEvent.blur(box(label)) }

  it.each(PLACES)('after “No”, the form is empty, on %s', async (_where, work, _bill, _subject, open) => {
    identity('new', ['Ada'])
    await open()
    await start('Ada'); await decide('This is them: Ada Y Example')
    fireEvent.click(await screen.findByRole('button', { name: `No, leave this ${work} as it is` }))
    await screen.findByLabelText(/^First name/)
    expect([/^First name/, /^Last name/, /^Date of birth/, /^NIN/].map(label => box(label).value)).toEqual(['', '', '', ''])
    expect(values()).toEqual(EMPTY)
    expect(screen.queryByText(NOTE)).toBeNull()
    expect(document.activeElement).toBe(box(/^First name/))
  })

  it.each([
    ['their name and NIN (a twin)', [[/^First name/, 'Bola'], [/^NIN/, '00000000001']]],
    ['their date of birth and NIN (someone of the same name)', [[/^NIN/, '00000000001'], [/^Date of birth/, '1988-04-05']]],
    ['their name and date of birth, then their NIN', [[/^First name/, 'Bola'], [/^Date of birth/, '1988-04-05'], [/^NIN/, '00000000001']]],
  ] as const)('%s changed: the email, phone, address, stated Health ID and consent are asked for again', async (_what, changes) => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    expect(values()).toEqual(ADAS)
    for (const [label, value] of changes) change(label, value)
    expect(values()).toEqual(EMPTY)
    expect(screen.getByText(NOTE).closest('[role="status"]')).toBeTruthy()
    api.resolveNin.mockClear()
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    expect(api.resolveNin).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(box(/^Email/))
  })

  it('details typed and never sent off are asked for again too', async () => {
    await PLACES[0]![4]()
    await fill('Ada')
    change(/^Last name/, 'Sample'); change(/^NIN/, '00000000001')
    expect(values()).toEqual(EMPTY)
  })

  it.each([
    ['the name put right', [[/^First name/, 'Adah']]],
    ['the date of birth put right', [[/^Date of birth/, '1990-01-12']]],
    ['the same NIN typed again', [[/^NIN/, '0000000000'], [/^NIN/, '00000000000']]],
    ['the same name in other letters, and the date put right', [[/^First name/, ' ADA'], [/^Date of birth/, '1990-01-12']]],
  ] as const)('%s: it is the same person, and nothing is asked for again', async (_what, changes) => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    for (const [label, value] of changes) change(label, value)
    expect(values()).toEqual(ADAS)
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  /** The NIN of the second of two people of one name and one date of birth: nothing else on the form tells them apart. */
  const TWINS = `0000000000${Object.keys(IDS).indexOf('Ada twin')}`
  /** Nobody matches the second one: her Health ID is made and sent as she is started. */
  function nobodyMatchesTwin() {
    const pending = { caseId: IDS['Ada twin']!, status: 'pending_new_identity_approval', version: 1, candidateCount: 0, identityEvidence: 'nin' }
    const read = api.registrationCase.getMockImplementation()!
    api.resolveNin.mockResolvedValue(pending)
    api.registrationCase.mockImplementation(async (facility: string, caseId: string) => (caseId === pending.caseId ? pending : read(facility, caseId)))
  }
  it.each(PLACES.flatMap(([where, , , , open]) => (['new', 'live'] as const).map(answers => [answers, where, open] as const)))(
    'once theirs was started, another whole NIN is another person, though the name and the date of birth are the same (%s answers), on %s', async (answers, _where, open) => {
    identity(answers, ['Ada', 'Ada twin'])
    await open()
    await start('Ada'); await heading('They may already have a Health ID'); await press('Back')
    // Not whole yet: it says nothing.
    type(/^NIN/, '000000000')
    expect(values()).toEqual(ADAS)
    type(/^NIN/, TWINS)
    expect(values()).toEqual(EMPTY)
    expect([/^First name/, /^Date of birth/, /^NIN/].map(label => box(label).value)).toEqual(['Ada', '1990-01-02', TWINS])
    expect(screen.getByText(NOTE).closest('[role="status"]')).toBeTruthy()
    // Nothing goes until it is filled in for the second one, and then it is hers that is used.
    nobodyMatchesTwin()
    api.resolveNin.mockClear()
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    expect(api.resolveNin).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(box(/^Email/))
    await start('Ada twin')
    await waitFor(() => expect(sent()).toEqual(['ada.twin@example.test']))
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it.each(PLACES.flatMap(([where, , , , open]) => (['new', 'live'] as const).map(answers => [answers, where, open] as const)))(
    'the NIN of one that was started, typed back over the next one’s: the form is for the first one again, with nothing of the next one’s (%s answers), on %s', async (answers, _where, open) => {
    const decidedByOther = identity(answers, ['Ada'])
    await open()
    await start('Ada'); await heading('They may already have a Health ID'); await press('Back')
    // The next one, of the same name and date of birth: filled in, not started.
    type(/^NIN/, TWINS); await fill('Ada twin')
    expect(box(/^Email/).value).toBe('ada.twin@example.test')
    type(/^NIN/, '00000000000')
    expect(values()).toEqual(EMPTY)
    expect(screen.getByText(NOTE)).toBeTruthy()
    decidedByOther('Ada', 'Y')
    await press(/^Go back to it/); await heading('Their Health ID is HID-ZDEMYY')
    expect(box(/^Email/).value).toBe('ada@example.test')
    await press('Use HID-ZDEMYY without sending'); await settled(); await press(/^No, leave/); await settled()
    await press(/^Go back to it/); await heading('Their Health ID is HID-ZDEMYY')
    expect(box(/^Email/).value).toBe('ada@example.test')
  })

  it.each(PLACES.flatMap(([where, , , , open]) => (['new', 'live'] as const).map(answers => [answers, where, open] as const)))(
    'the first one typed back whole over someone born on another day, and “Go back to it” pressed straight from the last box: their own email is in it (%s answers), on %s', async (answers, _where, open) => {
    const decidedByOther = identity(answers, ['Ada'])
    await open()
    await start('Ada'); await heading('They may already have a Health ID'); await press('Back')
    type(/^NIN/, TWINS); type(/^Date of birth/, '1965-05-06'); fireEvent.blur(box(/^Date of birth/))
    expect(values()).toEqual(EMPTY)
    type(/^NIN/, TWINS); type(/^Email/, 'ada.twin@example.test'); type(/^Phone/, '0803 765 4321')
    type(/^NIN/, '00000000000'); type(/^Date of birth/, '1990-01-02')
    decidedByOther('Ada', 'Y')
    const back = screen.getAllByRole('button', { name: /^Go back to it/ })[0]!
    fireEvent.pointerDown(back); fireEvent.mouseDown(back); fireEvent.blur(box(/^Date of birth/))
    fireEvent.pointerUp(back); fireEvent.mouseUp(back)
    await act(async () => { fireEvent.click(back) })
    await heading('Their Health ID is HID-ZDEMYY')
    expect(box(/^Email/).value).toBe('ada@example.test')
  })

  it.each([['got no answer', 504], ['was refused, as one is started for that NIN already', 409]] as const)(
    'a Create that %s: that NIN is somebody’s too, so another whole one is another person', async (_how, status) => {
    identity('live', ['Ada', 'Ada twin'])
    api.resolveNin.mockRejectedValueOnce(refusal(status))
    await PLACES[0]![4]()
    await start('Ada'); await screen.findByText('No Health ID yet')
    type(/^NIN/, TWINS)
    expect(values()).toEqual(EMPTY)
    expect([box(/^NIN/).value, screen.queryByText(NOTE) !== null]).toEqual([TWINS, true])
  })

  it('an email of theirs typed once the rest was cleared away goes with another whole NIN too', async () => {
    const decidedByOther = identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    for (const label of CONTACT) type(label, '')
    fireEvent.click(agreed())
    decidedByOther('Ada', 'Y')
    await press(/^Go back to it/); await heading('Their Health ID is HID-ZDEMYY')
    type(/^Email/, 'ada.right@example.test')
    await press('Back')
    expect(box(/^Email/).value).toBe('ada.right@example.test')
    type(/^NIN/, TWINS)
    expect(values()).toEqual(EMPTY)
  })

  it('a NIN put right and then started with is theirs: once the next one’s details are typed over, it goes too', async () => {
    identity('live', ['Ada twin'])
    api.resolveNin.mockRejectedValueOnce(refusal(422))
    await PLACES[0]![4]()
    await start('Ada'); await screen.findByText('No Health ID yet')
    change(/^NIN/, TWINS)
    expect(values()).toEqual(ADAS)
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await heading('They may already have a Health ID'); await press('Back')
    expect(values()).toEqual(ADAS)
    change(/^First name/, 'Bola'); change(/^Date of birth/, '1988-04-05')
    expect([values(), box(/^NIN/).value]).toEqual([EMPTY, ''])
  })

  it('what is typed for the new person stays, whatever else of theirs is typed after it', async () => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    change(/^First name/, 'Bola'); change(/^Date of birth/, '1988-04-05'); change(/^NIN/, '00000000001')
    change(/^Email/, 'bola@example.test'); change(/^Phone/, '0803 999 0000')
    change(/^Last name/, 'Sample')
    expect(values().slice(0, 2)).toEqual(['bola@example.test', '0803 999 0000'])
  })

  it('only the name and the date of birth typed over: the NIN of the one before goes too, and is asked for', async () => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    change(/^First name/, 'Bola'); change(/^Date of birth/, '1988-04-05')
    expect(values()).toEqual(EMPTY)
    expect(box(/^NIN/).value).toBe('')
    for (const [label, value] of [[/^Email/, 'bola@example.test'], [/^Phone/, '0803 999 0000']] as const) change(label, value)
    // Their own NIN, typed last, is no other person's.
    change(/^NIN/, '00000000001')
    expect(values().slice(0, 2)).toEqual(['bola@example.test', '0803 999 0000'])
  })

  it('emptied once: a date of birth put right after it keeps what was given for the new person', async () => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    change(/^First name/, 'Bola'); change(/^NIN/, '00000000001')
    expect(values()).toEqual(EMPTY)
    change(/^Email/, 'bola@example.test'); change(/^Date of birth/, '1988-04-05')
    expect(values()[0]).toBe('bola@example.test')
    // And the one after them is someone else again.
    change(/^First name/, 'Efe'); change(/^NIN/, '00000000002')
    expect(values()).toEqual(EMPTY)
  })

  it.each(PLACES)('a wrong NIN put right after it was refused, with nothing started: nothing is asked for again, and the right one goes, on %s', async (_where, _work, _bill, _subject, open) => {
    await open()
    api.resolveNin.mockRejectedValueOnce(refusal(422))
    await start('Ada')
    await screen.findByText('No Health ID yet')
    change(/^NIN/, '00000000009')
    expect(values()).toEqual(ADAS)
    api.resolveNin.mockClear()
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    expect(api.resolveNin.mock.calls[0]?.[1]).toMatchObject({ nin: '00000000009', firstName: 'Ada', phone: '+2348031234567' })
  })

  /** From Ada to the next person, one box at a time, with Create pressed after each but the last: that one empties the rest. */
  const HALFWAY: ReadonlyArray<readonly [string, ReadonlyArray<readonly [RegExp, string]>]> = [
    ['two people', [[/^First name/, 'Bola'], [/^Date of birth/, '1988-04-05']]],
    ['two people with one birthday', [[/^First name/, 'Bola'], [/^NIN/, '00000000001']]],
    ['a father and a son of one name', [[/^Date of birth/, '1965-05-06'], [/^NIN/, '00000000003']]],
  ]
  it.each(PLACES.flatMap(([where, , , , open]) => HALFWAY.map(([who, boxes]) => [who, where, boxes, open] as const)))(
    'a Create refused halfway to the next person doesn’t make the rest theirs: %s, on %s', async (_who, _where, boxes, open) => {
    identity('live', ['Ada'])
    await open()
    await start('Ada'); await heading('They may already have a Health ID'); await press('Back')
    for (const [index, [label, value]] of boxes.entries()) {
      change(label, value)
      if (index === boxes.length - 1) break
      expect(values()).toEqual(ADAS)
      api.resolveNin.mockRejectedValueOnce(refusal(422))
      await act(async () => { fireEvent.click(button('Create Health ID')) })
      await screen.findByText('No Health ID yet')
    }
    expect(values()).toEqual(EMPTY)
    expect(screen.getByText(NOTE)).toBeTruthy()
    // Nothing goes until it is filled in for them.
    api.resolveNin.mockClear()
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    expect(api.resolveNin).not.toHaveBeenCalled()
    expect([sent(), added()]).toEqual([[], []])
  })

  it('a wrong NIN refused first, then the name and the date of birth, each with a refused Create: emptied before the NIN', async () => {
    await PLACES[0]![4]()
    api.resolveNin.mockRejectedValue(refusal(422))
    await start('Ada'); await screen.findByText('No Health ID yet')
    change(/^First name/, 'Bola')
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await screen.findByText('No Health ID yet')
    expect(values()).toEqual(ADAS)
    change(/^Date of birth/, '1988-04-05')
    expect([values(), box(/^NIN/).value]).toEqual([EMPTY, ''])
    change(/^NIN/, '00000000001')
    expect(values()).toEqual(EMPTY)
  })

  it('a Create that found the first person by the NIN still there doesn’t make the rest the next one’s', async () => {
    identity('live', ['Ada'])
    const found = { ...DECISION.Y, caseId: IDS.Efe, status: 'resolved_existing_identity', version: 1, candidateCount: 0 }
    api.resolveNin.mockResolvedValue(found); api.registrationCase.mockResolvedValue(found)
    await PLACES[0]![4]()
    await start('Ada'); await heading('Their Health ID is HID-ZDEMYY'); await press('Back')
    change(/^First name/, 'Bola')
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await heading('Their Health ID is HID-ZDEMYY'); await press('Back')
    change(/^Date of birth/, '1988-04-05')
    expect(values()).toEqual(EMPTY)
  })

  it.each(PLACES)('“No” to someone else’s registration keeps the details of the person on the form, on %s', async (_where, work, _bill, _subject, open) => {
    await open()
    await fill('Bola')
    await decideAdas('not sent')
    fireEvent.click(await screen.findByRole('button', { name: `No, leave this ${work} as it is` }))
    await screen.findByLabelText(/^First name/)
    expect([/^First name/, /^Date of birth/, /^NIN/].map(label => box(label).value)).toEqual(['Bola', '1990-01-02', '00000000001'])
    expect(values()).toEqual(['bola@example.test', ...ADAS.slice(1)])
  })

  it('“No” with the next one’s name typed over Ada’s, and her NIN still there: the form stays as it is', async () => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    change(/^First name/, 'Bola')
    await press(/^Go back to it/); await decide('This is them: Ada Y Example')
    await press('Use HID-ZDEMYY without sending'); await press(/^No, leave/)
    expect([/^First name/, /^NIN/].map(label => box(label).value)).toEqual(['Bola', '00000000000'])
  })

  it('“No” to another of the same name and birth date, opened by her ID: a form with a NIN typed stays as it is', async () => {
    identity('new', [])
    await PLACES[0]![4]()
    await fill('Ada')
    await openById('Ada'); await decide('This is them: Ada Y Example')
    await press('Use HID-ZDEMYY without sending'); await press(/^No, leave/)
    expect([/^First name/, /^NIN/].map(label => box(label).value)).toEqual(['Ada', '00000000000'])
    expect(values()).toEqual(ADAS)
  })

  it('their sex goes too, where it is all that was given', async () => {
    await PLACES[0]![4]()
    await screen.findByLabelText(/^First name/)
    for (const [label, value] of [[/^First name/, 'Ada'], [/^Last name/, 'Example'], [/^Date of birth/, '1990-01-02'], [/^Sex/, 'female'], [/^NIN/, '00000000000']] as const) change(label, value)
    expect(box(/^Sex/).value).toBe('female')
    change(/^First name/, 'Bola'); change(/^Date of birth/, '1988-04-05')
    expect(box(/^Sex/).value).toBe('')
  })

  it('after “No”, the same person typed again and gone back to: the email given with their registration is in the box', async () => {
    identity('live', ['Ada'])
    api.linkExistingRegistration.mockResolvedValue({ caseId: CASE, ...DECISION.Y })
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    for (const [label, value] of [[/^Email/, ''], [/^Phone/, '']] as const) change(label, value)
    await press(/^Go back to it/)
    await decide('This is them: Ada Y Example')
    await waitFor(() => expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('ada@example.test'))
    expect(sent()).toEqual([])
  })

  it('changed and Create pressed at once, with no step out of the box: still asked for, and nothing sent off', async () => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    type(/^First name/, 'Bola'); type(/^Date of birth/, '1988-04-05')
    api.resolveNin.mockClear()
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    expect(api.resolveNin).not.toHaveBeenCalled()
    expect(values()).toEqual(EMPTY)
  })

  // jsdom lays nothing out: that the button stays where it is was seen in a browser. Here: that nothing is drawn until the press is over.
  it.each(PLACES)('a button pressed straight from the box that was typed in stays where it is: the rest is emptied once the press is over, on %s', async (_where, _work, _bill, _subject, open) => {
    identity('live', ['Ada'])
    await open()
    await start('Ada'); await press('Back')
    change(/^First name/, 'Bola'); type(/^Date of birth/, '1988-04-05')
    api.resolveNin.mockClear()
    const create = button('Create Health ID')
    fireEvent.pointerDown(create); fireEvent.mouseDown(create)
    fireEvent.blur(box(/^Date of birth/))
    await settled()
    expect(values()).toEqual(ADAS)
    expect(screen.queryByText(NOTE)).toBeNull()
    fireEvent.pointerUp(create); fireEvent.mouseUp(create)
    expect(screen.queryByText(NOTE)).toBeNull()
    fireEvent.click(create)
    // The press did what it does, and what is drawn after it doesn't bring the first one's details back.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(values()).toEqual(EMPTY)
    expect([screen.queryByText(NOTE) !== null, screen.queryByText('Type their email: their Health ID is sent there.') !== null]).toEqual([true, true])
    expect(document.activeElement).toBe(box(/^NIN/)) // The first one's went too.
    expect(api.resolveNin).not.toHaveBeenCalled()
  })

  it.each([['they agreed', true], ['nobody was asked yet', false]] as const)(
    '“They agree” pressed straight from the box that was typed in, where %s: the page stays as it is until then, and the tick is the new person’s', async (_when, ticked) => {
      await PLACES[0]![4]()
      await fill('Ada')
      if (!ticked) fireEvent.click(agreed())
      change(/^First name/, 'Bola'); type(/^Date of birth/, '1988-04-05')
      box(/^Date of birth/).focus()
      const words = screen.getByText('They agree to get a Health ID')
      // What a browser does with a press: the box that has the focus is left as the button goes down, unless the page keeps it there.
      fireEvent.pointerDown(words)
      if (fireEvent.mouseDown(words)) act(() => box(/^Date of birth/).blur())
      await settled()
      expect(screen.queryByText(NOTE)).toBeNull()
      expect(values()).toEqual([...ADAS.slice(0, -1), ticked])
      fireEvent.pointerUp(words); fireEvent.mouseUp(words)
      // And some give the tick box the focus before they tick it, so that the box before it is left first.
      const first = (event: MouseEvent) => { if (event.target === words && !event.defaultPrevented) flushSync(() => agreed().focus()) }
      document.addEventListener('click', first)
      fireEvent.click(words)
      document.removeEventListener('click', first)
      await settled()
      expect(screen.getByText(NOTE)).toBeTruthy()
      // A tick that was there was the first one's: pressed, it goes. A new one is this person's, and stays.
      expect(values()).toEqual([...EMPTY.slice(0, -1), !ticked])
      expect(document.activeElement).toBe(agreed())
      act(() => agreed().blur()); await settled()
      expect(values()).toEqual([...EMPTY.slice(0, -1), !ticked])
    })

  it('a press that is let go somewhere else: the rest is emptied then', async () => {
    await PLACES[0]![4]()
    await fill('Ada')
    change(/^First name/, 'Bola'); type(/^Date of birth/, '1988-04-05')
    fireEvent.pointerDown(button('Create Health ID'))
    fireEvent.blur(box(/^Date of birth/))
    expect(values()).toEqual(ADAS)
    fireEvent.pointerUp(document.body)
    await waitFor(() => expect(values()).toEqual(EMPTY))
    expect(screen.getByText(NOTE)).toBeTruthy()
  })
})

describe.each(PLACES)('on %s', (_where, work, bill, _subject, open) => {
  beforeEach(ada)
  const bola = () => { customer.name = 'Bola Example' }
  const question = `Is this ${work} for Ada Example, born 2 Jan 1990?`

  it.each([[CHOICES[0], 412], [CHOICES[1], 409]] as const)(
    'someone else decided otherwise first (%s): shows whose Health ID it is, and sends and adds nothing until each is pressed', async (choice, status) => {
      const decidedByOther = await toChoice(choice, open)
      decidedByOther('Ada', 'X', status)
      await decide(choice)
      await heading('Their Health ID is HID-ZDEMXX')
      await settled()
      expect(screen.getByText(DECIDED)).toBeTruthy()
      expect(screen.getByText(/^This is (another person’s|not a new) Health ID.*It is for Ada X Example, born 3 Jan 1990/)).toBeTruthy()
      expect([sent(), added()]).toEqual([[], []])
      // They are asked first, so nothing here says to go on and send it.
      expect(screen.getByText(`If they confirm it, ${choice === 'Create Health ID' ? 'type their' : 'check the'} email, then send it.`)).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/(Check|Type) their email(,| to)/)
      if (choice === 'Create Health ID') type(/^Email/, 'ada@example.test')
      fireEvent.click(button('Send their Health ID'))
      const asked = await heading(`Is this ${work} for Ada X Example, born 3 Jan 1990?`)
      expect(asked).toBe(document.activeElement)
      // The question comes before the Health ID, so a small screen shows it.
      expect(asked.compareDocumentPosition(screen.getByText('Health ID for Ada X Example')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect([sent(), added()]).toEqual([['ada@example.test'], []])
      await act(async () => { fireEvent.click(button(yes(work, 'HID-ZDEMXX'))) })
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
    if (how === 'decided here') await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    await settled()
    expect([sent(), added()]).toEqual([[], []])
    fireEvent.click(button('Send their Health ID'))
    // Linked by someone else to a Health ID with another name on it: it is asked by that name.
    expect(await heading(how === 'decided here' ? question : question.replace('Ada Example', 'Ada Y Example'))).toBeTruthy()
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
    await decide('This is them: Ada Y Example')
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
    await decide('This is them: Ada Y Example')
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
    await decide('This is them: Ada Y Example')
    await heading(question)
    await settled()
    expect(screen.getByText(`${other === 'another’s opened by its ID' ? ALSO : MORE}, so nothing has been added yet. ${cantBeUndone(work)}`)).toBeTruthy()
    expect([sent(), added()]).toEqual([['ada@example.test'], []])
  })

  // Typed again they can be refused: the Health ID that was linked may have another name on it. So the way back stays.
  it.each(['decided here', 'decided by someone else', 'refused as it was sent'] as const)('Back before their Health ID is sent (%s): the way back to it stays, until it is sent', async how => {
    const BOLA = 'Bola Example’s registration isn’t finished: Born 2 Jan 1990. It is waiting for a decision.'
    const decidedByOther = identity('live', ['Ada', 'Bola'])
    await open()
    for (const first of ['Ada', 'Bola']) { await start(first); await press('Back') }
    if (how === 'decided by someone else') decidedByOther('Ada', 'new')
    const theirs = `Their Health ID is ${how === 'decided by someone else' ? 'HID-ZDENEW' : 'HID-ZDEMYY'}`
    const back = 'Go back to it: Ada Example, born 2 Jan 1990'
    await press(back)
    if (how !== 'decided by someone else') await decide('This is them: Ada Y Example')
    await heading(theirs)
    if (how === 'refused as it was sent') {
      api.enrollRegistration.mockRejectedValueOnce(refusal(409))
      fireEvent.click(button('Send their Health ID'))
      await screen.findByText('Health ID not sent')
      await press('Back')
      await heading(theirs)
    }
    await press('Back')
    expect(wayBack().sort()).toEqual([READY, BOLA])
    await press(back)
    await heading(theirs)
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
    await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    await press('Send their Health ID')
    await press(`No, leave this ${work} as it is`)
    if (how === 'Create again') await start('Ada')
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
    decidedByOther('Ada', 'new')
    await press('Go back to it: Ada Example, born 2 Jan 1990')
    await heading('Their Health ID is HID-ZDENEW')
    api.enrollRegistration.mockRejectedValue(how === 'lost' ? new HidApiError(504, 'lost') : refusal(409))
    await press('Send their Health ID')
    if (how === 'lost') {
      await screen.findByText('Their Health ID may not have been sent')
      await press('Use HID-ZDENEW without sending')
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
    await decide('This is them: Ada Y Example')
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
    bola()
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
    bola()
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
    await decide('This is them: Ada Y Example')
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
    bola()
    await open()
    await start('Bola')
    const again = await screen.findByRole('button', { name: 'Try again' })
    // No answer came, so it is not said that it wasn't added.
    expect(document.body.textContent).not.toContain('This sale is not under their name')
    again.focus()
    await act(async () => { fireEvent.click(again) })
    expect(document.activeElement?.textContent).toBe('Health ID for Bola Example')
    expect(added()).toEqual([[bill, 'HID-ZDEMAA'], [bill, 'HID-ZDEMAA']])
  })

  it('one opened by its ID with no Health ID yet: says that sending creates it, and never that someone else can send it', async () => {
    nobodyMatches()
    api.listRegistrationCases.mockResolvedValue({ view: 'facility', nextCursor: null, cases: [{ caseId: CASE, fullName: 'Ada Example', dateOfBirth: '1990-01-02' }] })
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
    else { await decideAdas('not sent'); await press(yes('sale')) }
    expect(await screen.findByText(putOn('sale'))).toBeTruthy()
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

// ---- The name and the age on the sale or the request ----
describe('the name and the age on the sale or the request', () => {
  beforeEach(() => {
    const pending = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
    api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending)
  })
  const SAYS = 'The name on this sale is different'
  it.each([
    ['Ada Example', ''], ['ADA  example', ''], ['Example, Ada', ''], ['Ada', ''], ['Counter sale', ''], [null, ''], ['', ''], ['Ádá Exámple', ''],
    ['Bola Example', SAYS], ['Example', SAYS], ['Mrs Ada Example', SAYS], ['Ada Exampel', SAYS], ['Ada Bola Example', SAYS], ['A. Example', SAYS], ['Adaeze Example', SAYS],
  ] as const)('a sale for %j, and Ada Example started on it: asked only where the name isn’t theirs', async (name, why) => {
    renderDept(<GiveHealthId idBase="sale" facilityId="facility-demo" bill={{ ...bolas, displayName: name }} closeTo="sale-title" onAttached={vi.fn()} />)
    await press('Give them a Health ID')
    await start('Ada')
    if (!why) { await waitFor(() => expect(added()).toEqual([['bill-of-bola', 'HID-ZDEMAA']])); return }
    await heading('Is this sale for Ada Example, born 2 Jan 1990?')
    expect(screen.getByText(`${why}, so nothing has been added yet. ${cantBeUndone('sale')}`)).toBeTruthy()
    expect([sent(), added()]).toEqual([['ada@example.test'], []])
  })

  it.each([[0, false], [1, true], [-1, true], [30, true]] as const)('a lab request %s years from their age: asked %s', async (off, asks) => {
    customer.name = 'Ada Example'; customer.born = `${1990 - off}-01-02`
    await PLACES[3]![4]()
    await start('Ada')
    if (!asks) { await waitFor(() => expect(added()).toEqual([['lab-bill-of-bola', 'HID-ZDEMAA']])); return }
    await heading('Is this request for Ada Example, born 2 Jan 1990?')
    const age = ageInYears('1990-01-02')!
    expect(screen.getByText(`The age on this request is ${age + off}, not ${age}, so nothing has been added yet. Adding this request to their Health ID can’t be undone.`)).toBeTruthy()
    expect([sent(), added()]).toEqual([['ada@example.test'], []])
  })
})

// ---- The email of each ----
describe.each(PLACES)('an email put right on the form, on %s', (_where, work, _bill, _subject, open) => {
  beforeEach(ada)
  const emailBox = () => (screen.getByLabelText(/^Email/) as HTMLInputElement).value
  const goBack = async () => { await press(/^Go back to it/); await heading('Their Health ID is HID-ZDEMYY') }

  it.each(['new', 'live'] as const)('is kept with their registration once it was shown there, also after “No” (%s answers)', async answers => {
    const decidedByOther = identity(answers, ['Ada'])
    await open()
    await start('Ada', 'ada.wrong@example.test'); await press('Back')
    type(/^Email/, 'ada.right@example.test')
    decidedByOther('Ada', 'Y')
    await goBack()
    expect(emailBox()).toBe('ada.right@example.test')
    await press('Use HID-ZDEMYY without sending')
    await press(`No, leave this ${work} as it is`)
    await waitFor(() => expect(emailBox()).toBe(''))
    await goBack()
    expect(emailBox()).toBe('ada.right@example.test')
    fireEvent.click(button('Send their Health ID'))
    await waitFor(() => expect(sent()).toEqual(['ada.right@example.test']))
  })
})

describe('whose email is in the box', () => {
  const back = 'Go back to it: Ada Example, born 2 Jan 1990'
  const box = () => (screen.getByLabelText(/^Email/) as HTMLInputElement).value
  const toBox = async () => { await press(back); await decideOnce(); await heading('Their Health ID is HID-ZDEMYY') }
  const decideOnce = async () => { if (await screen.findByRole('heading', { name: /^(They may already|Their Health ID is)/ }).then(at => at.textContent!.startsWith('They may'))) await decide('This is them: Ada Y Example') }
  beforeEach(async () => { ada(); identity('live', ['Ada', 'Bola']); await PLACES[0]![4](); await start('Ada', 'ada.old@example.test'); await press('Back') })

  it('one left beside their details on the form isn’t theirs while the box hasn’t shown it', async () => {
    await fill('Ada', 'bola@example.test')
    await press(back)
    await press('Back')
    await fill('Bola')
    await toBox()
    expect(box()).toBe('ada.old@example.test')
  })

  it.each(['with them still on the form', 'with someone else on the form'] as const)('one put right in the box is theirs from then on (%s)', async how => {
    await toBox()
    type(/^Email/, 'ada.right@example.test')
    await press('Back')
    if (how === 'with someone else on the form') await fill('Bola')
    else expect(box()).toBe('ada.right@example.test')
    await toBox()
    expect(box()).toBe('ada.right@example.test')
    if (how === 'with someone else on the form') { await press('Back'); expect(box()).toBe('bola@example.test') }
  })
})

// ---- A sale left and opened again ----
describe('a sale left and opened again', () => {
  const nameless = { ...bolas, displayName: null }
  const show = () => renderDept(<GiveHealthId idBase="sale" facilityId="facility-demo" bill={nameless} closeTo="sale-title" onAttached={vi.fn()} />)

  it('somebody was started on it before: asks whose it is', async () => {
    identity('live', ['Ada', 'Bola'])
    const first = show()
    await press('Give them a Health ID'); await start('Bola')
    first.unmount()
    show()
    await press('Give them a Health ID'); await start('Ada'); await decide('This is them: Ada Y Example')
    await heading('Is this sale for Ada Example, born 2 Jan 1990?')
    expect(screen.getByText(`A Health ID was started on this sale before, so nothing has been added yet. ${cantBeUndone('sale')}`)).toBeTruthy()
    expect(added()).toEqual([])
  })

  it('the first one’s answer comes once somebody else was started on it: it isn’t added', async () => {
    const pending = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
    api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending)
    let answer: (value: object) => void = () => {}
    api.enrollRegistration.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    const first = show()
    await press('Give them a Health ID'); await start('Ada')
    first.unmount()
    show()
    await press('Give them a Health ID'); await start('Bola')
    await act(async () => { answer({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false }) })
    await settled()
    expect(added()).toEqual([])
  })

  it('opened again, and nobody started on it before: goes on at once', async () => {
    identity('live', ['Ada'])
    const first = show()
    await press('Give them a Health ID'); await screen.findByLabelText(/^First name/)
    first.unmount()
    show()
    await press('Give them a Health ID'); await start('Ada'); await decide('This is them: Ada Y Example')
    await waitFor(() => expect(added()).toEqual([['bill-of-bola', 'HID-ZDEMYY']]))
  })
})

// ---- Before the next sale or request takes the form away ----
const NEXT = [[PLACES[1]!, 'New sale', /^Add: Oral rehydration salts/], [PLACES[3]!, 'New request', /^Add: Full blood count/]] as const
describe.each(NEXT)('%s: “%s” asks first', ([, work, bill, , open], next, first) => {
  const dialog = () => screen.findByRole('dialog', { name: `${next}?` })
  beforeEach(ada)

  it('while a registration started here waits: with its Registration ID, and only then goes on', async () => {
    identity('live', ['Ada', 'Bola'])
    await open()
    await start('Ada')
    fireEvent.click(button(next))
    const asked = await dialog()
    expect(asked.textContent).toContain('This registration isn’t finished. Copy its Registration ID or write it down, to open it again.')
    expect(asked.textContent).toContain(`Ada Example, born 2 Jan 1990Registration ID${CASE}`)
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await heading('They may already have a Health ID')
    // Back on the form, and with another waiting too: both are there.
    await press('Back'); await start('Bola'); await press('Back')
    fireEvent.click(button(next))
    const both = await dialog()
    expect(both.textContent).toContain('These registrations aren’t finished. Copy their Registration IDs or write them down, to open them again.')
    expect(within(both).getAllByRole('button', { name: /^Copy the Registration ID of/ }).map(copy => copy.getAttribute('aria-label'))).toEqual([
      'Copy the Registration ID of Ada Example, born 2 Jan 1990', 'Copy the Registration ID of Bola Example, born 2 Jan 1990'])
    fireEvent.click(within(both).getByRole('button', { name: next }))
    expect(await screen.findByRole('button', { name: first })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('while “Is this for…?” is not answered', async () => {
    await open()
    await decideAdas('sent')
    fireEvent.click(button(next))
    expect((await dialog()).textContent).toContain(`You haven’t said whether this ${work} is for Ada Example, born 2 Jan 1990. If you go on, it stays without a Health ID.`)
    expect(added()).toEqual([])
  })

  it('while “Is this Health ID theirs?” is not answered, where nobody can see whose it is', async () => {
    identity('new', [])('Ada', 'Y')
    await open()
    await press('Open a registration'); type(/^Registration ID/, CASE); fireEvent.click(button('Open'))
    await press('Use HID-ZDEMYY without sending')
    fireEvent.click(button(next))
    const asked = (await dialog()).textContent
    expect(asked).toContain(`You haven’t said whether HID-ZDEMYY is this ${work === 'sale' ? 'customer' : 'patient'}’s Health ID. If you go on, this ${work} stays without one.`)
    expect(asked).not.toContain('for Ada Example')
    expect(added()).toEqual([])
  })

  it('while Health ID hasn’t answered', async () => {
    api.resolveNin.mockReturnValue(new Promise(() => {}))
    await open()
    await start('Ada')
    fireEvent.click(button(next))
    expect((await dialog()).textContent).toContain('Health ID hasn’t answered yet. Wait for the answer first.')
  })

  it('and Health ID answers meanwhile: the focus stays in the question, which says what is left', async () => {
    identity('live', ['Ada'])
    let answer: (value: unknown) => void = () => {}
    api.resolveNin.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    await open()
    await start('Ada')
    fireEvent.click(button(next))
    const asked = await dialog()
    await waitFor(() => expect(asked.contains(document.activeElement)).toBe(true))
    await act(async () => { answer(review('Ada', 'live', true)) })
    await screen.findByText('They may already have a Health ID')
    expect(asked.contains(document.activeElement)).toBe(true)
    expect(within(asked).getAllByRole('status').map(status => status.textContent)).toContain(
      'This registration isn’t finished. Copy its Registration ID or write it down, to open it again.')
  })

  // jsdom lays nothing out: that the buttons stay where they are was seen in a browser. Here: that an answer is drawn once the press is over.
  const hold = (on: HTMLElement) => { fireEvent.pointerDown(on); fireEvent.mouseDown(on) }
  const letGo = (on: HTMLElement) => { fireEvent.pointerUp(on); fireEvent.mouseUp(on); fireEvent.click(on) }

  it('pressed as Health ID answers: the answer is shown once the press is over, and the press works', async () => {
    identity('live', ['Ada'])
    let answer: (value: unknown) => void = () => {}
    api.resolveNin.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    await open()
    await start('Ada')
    const go = button(next)
    hold(go)
    await act(async () => { answer(review('Ada', 'live', true)) }); await settled()
    expect(screen.queryByText('They may already have a Health ID')).toBeNull()
    expect(button('Making their Health ID…')).toBeTruthy()
    letGo(go)
    const asked = await dialog()
    await screen.findByText('They may already have a Health ID')
    await waitFor(() => expect(asked.textContent).toContain('This registration isn’t finished. Copy its Registration ID or write it down, to open it again.'))
  })

  it('and its own button is pressed as Health ID answers: it works, and the Health ID that was made still goes on it', async () => {
    const pending = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
    api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending)
    let answer: (value: object) => void = () => {}
    api.enrollRegistration.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await open()
    await start('Ada')
    fireEvent.click(button(next))
    const asked = await dialog()
    const go = within(asked).getByRole('button', { name: next })
    hold(go)
    await act(async () => { answer({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false }) }); await settled()
    expect(asked.textContent).toContain('Health ID hasn’t answered yet. Wait for the answer first.')
    letGo(go)
    expect(await screen.findByRole('button', { name: first })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(added()).toEqual([[bill, 'HID-ZDEMAA']]))
  })

  it('and their Health ID is made and added meanwhile: the focus stays in the question, which says that all is finished', async () => {
    const pending = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
    api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending)
    let answer: (value: object) => void = () => {}
    api.enrollRegistration.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await open()
    await start('Ada')
    fireEvent.click(button(next))
    const asked = await dialog()
    await waitFor(() => expect(asked.contains(document.activeElement)).toBe(true))
    await act(async () => { answer({ patientId: PATIENT, hid: 'HID-ZDEMAA', contactVerificationRequired: true, replayed: false }) })
    await screen.findByText(putOn(work))
    expect(asked.contains(document.activeElement)).toBe(true)
    expect(within(asked).getAllByRole('status').map(status => status.textContent)).toContain('Everything here is finished.')
  })

  it('while their Health ID couldn’t be added yet, and not once it is', async () => {
    identity('live', ['Ada'])
    attachPatient.mockResolvedValueOnce({ ok: false, error: 'It couldn’t be added. Try again.', code: 'PATIENT_NOT_FOUND', status: 404 })
    await open()
    await start('Ada'); await decide('This is them: Ada Y Example')
    await screen.findByText('It couldn’t be added. Try again.')
    fireEvent.click(button(next))
    const asked = await dialog()
    expect(asked.textContent).toContain(work === 'sale' ? 'This sale isn’t under their name yet. If you go on now, it may stay that way.' : 'This request isn’t on their Health ID yet. If you go on now, it may stay without one.')
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }))
    await press('Try again')
    await screen.findByText(putOn(work))
    fireEvent.click(button(next))
    expect(await screen.findByRole('button', { name: first })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('after the answer to putting it there was lost: never that it isn’t, as it may be, and to press Try again first', async () => {
    identity('live', ['Ada'])
    attachPatient.mockResolvedValueOnce({ ok: false, error: 'Couldn’t reach Health ID. Check the connection and try again.', status: 0 })
    const unknown = work === 'sale' ? 'We don’t know yet if this sale is under their name' : 'We don’t know yet if this request is on their Health ID'
    await open()
    await start('Ada'); await decide('This is them: Ada Y Example')
    expect(await screen.findByText(unknown)).toBeTruthy()
    fireEvent.click(button(next))
    const asked = await dialog()
    expect(asked.textContent).toContain(`${unknown}. Press Try again first.`)
    expect(asked.textContent).not.toContain('isn’t')
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }))
    await press('Try again')
    await screen.findByText(putOn(work))
    fireEvent.click(button(next))
    expect(await screen.findByRole('button', { name: first })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('and it stays unknown after an answer that says nothing of the one before it', async () => {
    identity('live', ['Ada'])
    attachPatient.mockResolvedValueOnce({ ok: false, error: 'x', status: 0 }).mockResolvedValueOnce({ ok: false, notAvailable: true, error: 'Not here.' })
    const unknown = work === 'sale' ? 'We don’t know yet if this sale is under their name' : 'We don’t know yet if this request is on their Health ID'
    await open()
    await start('Ada'); await decide('This is them: Ada Y Example')
    await screen.findByText(unknown)
    await press('Try again')
    await waitFor(() => expect(attachPatient).toHaveBeenCalledTimes(2)); await settled()
    expect(screen.getByText(unknown)).toBeTruthy()
    fireEvent.click(button(next))
    expect((await dialog()).textContent).toContain(`${unknown}. Press Try again first.`)
  })

  it.each(['the first time', 'again, after a refusal'] as const)('while it is being put there, %s: to wait for the answer, never that it isn’t', async when => {
    identity('live', ['Ada'])
    if (when !== 'the first time') attachPatient.mockResolvedValueOnce({ ok: false, error: 'It couldn’t be added. Try again.', code: 'PATIENT_NOT_FOUND', status: 404 })
    let answer: () => void = () => {}
    attachPatient.mockReturnValueOnce(new Promise(resolve => { answer = () => resolve(ok({ ...bolas, patient: { patientId: PATIENT, displayName: 'Ada Example', healthIdLast4: 'EMAA' }, version: bolas.version + 1 })) }))
    await open()
    await start('Ada'); await decide('This is them: Ada Y Example')
    if (when !== 'the first time') await press('Try again')
    await waitFor(() => expect(attachPatient).toHaveBeenCalledTimes(when === 'the first time' ? 1 : 2))
    fireEvent.click(button(next))
    const asked = await dialog()
    expect(asked.textContent).toContain('Health ID hasn’t answered yet. Wait for the answer first.')
    expect(asked.textContent).not.toContain('isn’t')
    await act(async () => { answer() }); await settled()
    expect(asked.textContent).toContain('Everything here is finished.')
  })

  it('goes on at once from the very moment it is said to be on their Health ID', async () => {
    identity('live', ['Ada'])
    let add: () => void = () => {}
    attachPatient.mockReturnValueOnce(new Promise(resolve => { add = () => resolve(ok({ ...bolas, patient: { patientId: PATIENT, displayName: 'Ada Example', healthIdLast4: 'EMAA' }, version: bolas.version + 1 })) }))
    await open()
    await start('Ada'); await decide('This is them: Ada Y Example')
    await waitFor(() => expect(attachPatient).toHaveBeenCalled())
    // Pressed in the same moment as the words appear, before anything else can run.
    const said = putOn(work)
    const pressed = new Promise<void>(resolve => {
      const seen = new MutationObserver(() => {
        if (!document.body.textContent?.includes(said)) return
        seen.disconnect(); fireEvent.click(button(next)); resolve()
      })
      seen.observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    add()
    await waitFor(() => pressed)
    expect(await screen.findByRole('button', { name: first })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each(['can’t be added here', 'sent already, and on screen again'] as const)('goes on at once where nothing more can be done (%s)', async how => {
    identity('live', ['Ada'])
    if (how === 'can’t be added here') attachPatient.mockResolvedValue({ ok: false, notAvailable: true, error: 'Not here.' })
    await open()
    await start('Ada')
    if (how === 'can’t be added here') { await decide('This is them: Ada Y Example'); await screen.findByText(/^This sale stays on its receipt only|^This request couldn’t be put on their Health ID here/) }
    else {
      await press('Back'); await press(/^Go back to it/); await decide('This is them: Ada Y Example')
      await press('Send their Health ID'); await press(`No, leave this ${work} as it is`)
      await start('Ada')
      await heading('Their Health ID is HID-ZDEMYY')
    }
    fireEvent.click(button(next))
    expect(await screen.findByRole('button', { name: first })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('once theirs is added, while somebody else’s started here is still waiting', async () => {
    identity('live', ['Ada', 'Bola'])
    await open()
    await start('Bola'); await press('Back')
    await start('Ada'); await decide('This is them: Ada Y Example')
    await press(yes(work, 'HID-ZDEMYY'))
    await screen.findByText(putOn(work))
    fireEvent.click(button(next))
    const asked = await dialog()
    expect(asked.textContent).toContain(`Bola Example, born 2 Jan 1990Registration ID${IDS.Bola}`)
    expect(asked.textContent).not.toContain(CASE)
  })

  it('goes on at once once theirs is added, also after an earlier registration of the same person', async () => {
    identity('live', ['Ada'])
    await open()
    await start('Ada'); await press('Back')
    // The first was turned down elsewhere meanwhile, so another is made for them.
    const pending = { caseId: IDS.Efe, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
    api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending)
    type(/^Phone/, '0803 765 4321')
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await screen.findByText(putOn(work))
    fireEvent.click(button(next))
    expect(await screen.findByRole('button', { name: first })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each(['nobody started', 'theirs added'] as const)('goes on at once where nothing is left to do (%s)', async how => {
    identity('live', ['Ada'])
    await open()
    if (how === 'theirs added') { await start('Ada'); await decide('This is them: Ada Y Example'); await screen.findByText(putOn(work)) }
    fireEvent.click(button(next))
    expect(await screen.findByRole('button', { name: first })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

it('an answer to the lab’s request before this one goes on that one, and this one’s “New request” still asks about its own', async () => {
  ada()
  identity('live', ['Ada', 'Bola'])
  let answer: () => void = () => {}
  const late = { caseId: IDS.Ada, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
  api.resolveNin.mockReturnValueOnce(new Promise(resolve => { answer = () => { api.registrationCase.mockResolvedValueOnce(late); resolve(late) } }))
  await PLACES[3]![4]()
  await start('Ada')
  fireEvent.click(button('New request'))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'New request?' })).getByRole('button', { name: 'New request' }))
  customer.name = 'Bola Example'
  commerceApi.labWalkIn = async () => ok({ workItemIds: ['w-new'], bill: sale({ id: 'lab-bill-two', number: 'B-000124', source: 'lab' }) })
  await makeLabRequest()
  await start('Bola'); await press('Back')
  await act(async () => { answer() })
  await waitFor(() => expect(added()).toEqual([['lab-bill-of-bola', 'HID-ZDENEW']]))
  await settled()
  fireEvent.click(button('New request'))
  expect((await screen.findByRole('dialog', { name: 'New request?' })).textContent).toContain(`Bola Example, born 2 Jan 1990Registration ID${IDS.Bola}`)
})

it('the lab’s “Open work list” asks first too, and goes on at once where nothing is left to do', async () => {
  ada()
  identity('live', ['Ada'])
  await PLACES[3]![4]()
  await start('Ada')
  fireEvent.click(button('Open work list'))
  const asked = await screen.findByRole('dialog', { name: 'Open work list?' })
  expect(asked.textContent).toContain(`Ada Example, born 2 Jan 1990Registration ID${CASE}`)
  expect(nav.to).not.toHaveBeenCalled()
  fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }))
  await decide('This is them: Ada Y Example')
  await screen.findByText('This request is on their Health ID.')
  fireEvent.click(button('Open work list'))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(nav.to).toHaveBeenCalledTimes(1)
})

it('the lab’s form opens with the focus on its own title', async () => {
  await PLACES[3]![4]()
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Give them a Health ID' }))
})

describe('the next customer', () => {
  const chidis: Bill = { ...bolas, id: 'bill-of-chidi', number: 'B-000601', displayName: 'Chidi Example' }
  const pending = { caseId: CASE, status: 'pending_new_identity_approval', version: 1, candidateCount: 0 }
  beforeEach(() => { api.resolveNin.mockResolvedValue(pending); api.registrationCase.mockResolvedValue(pending) })
  /** Chidi's sale, up to its Hand over page. */
  async function sellToChidi(asked = false) {
    commerceApi.pharmacyWalkIn = async () => ok({ workItemIds: [], bill: { ...chidis, handedOverAt: null } })
    commerceApi.handOverSale = vi.fn(async () => ok({ handedOverAt: chidis.handedOverAt, bill: chidis }))
    fireEvent.click(button('New sale'))
    if (asked) fireEvent.click(within(await screen.findByRole('dialog', { name: 'New sale?' })).getByRole('button', { name: 'New sale' }))
    await press(/^Add: Oral rehydration salts/)
    fireEvent.click((await screen.findAllByRole('button', { name: /^(Take payment|Send to cashier)/ }))[0]!)
    await screen.findByText('Chidi Example · Bill B-000601')
  }

  it('on Sell, a Health ID added late goes on its own sale and leaves the one on screen', async () => {
    let answer: (value: object) => void = () => {}
    api.enrollRegistration.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await PLACES[1]![4]()
    await start('Bola')
    await sellToChidi(true)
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
    await screen.findByText(putOn('sale'))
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

// ---- A registration that isn't finished is found again ----
const lostWith = (status: number) => { api.resolveNin.mockImplementationOnce(async () => { begun.set(CASE, new Date().toISOString()); throw status === 409 ? refusal(409) : new HidApiError(status, 'x') }) }
/** Hers for certain: the same NIN was typed here. Else a name and a date of birth are all there is to go by, and two people can share both. */
const HERS = 'A registration for Ada Example, born 2 Jan 1990, was started here on 5 Jan 2026. Go back to it to finish it.'
const OFFERED = 'You started a registration for someone with this name and date of birth today. Check that it is the same person before you go on.'
const SEVERAL = 'You started more than one registration with this name and date of birth. Look under “Open a registration”, and check that it is the same person before you go on.'
const notMade = async () => (await screen.findByText('No Health ID yet')).closest('[data-intent]') as HTMLElement
const LIST = 'Started by you, waiting for a decision'
const own = () => screen.queryByRole('list', { name: LIST })
const OPEN_ADAS = /^Open the registration of Ada Example, born 2 Jan 1990, started today, \d\d:\d\d$/
/** Refused, as one is started for that NIN already. */
const refusedOnce = () => api.resolveNin.mockRejectedValueOnce(refusal(409))
const EARLIER = '2026-01-05T09:15:00Z'
/** One read for each state they wait in. The first before the second, which it moves to once a match is found. */
const mineRead = ['pending_new_identity_approval', 'review_required'].map(status => [expect.anything(), { view: 'mine', status, limit: 100 }, expect.anything()])

describe.each(PLACES)('the registrations a member started and didn’t finish, on %s', (_where, work, bill, _subject, open) => {
  beforeEach(ada)
  it.each(['new', 'live'] as const)('“Open a registration” lists them, read only then, and opens one as every other way back does (%s answers)', async answers => {
    const decidedByOther = identity(answers, ['Ada', 'Bola', 'Efe'])
    for (const first of ['Ada', 'Bola', 'Efe']) begun.set(IDS[first]!, first === 'Efe' ? '2026-01-05T09:15:00Z' : new Date().toISOString())
    decidedByOther('Bola', 'new')
    api.linkExistingRegistration.mockResolvedValue({ caseId: CASE, ...DECISION.Y })
    await open()
    await fill('Ada', 'someone.else@example.test')
    expect(api.listRegistrationCases).not.toHaveBeenCalled()
    await press('Open a registration')
    await screen.findByRole('button', { name: OPEN_ADAS })
    expect(api.listRegistrationCases.mock.calls).toEqual(mineRead)
    // One of another day says which, and the one with a Health ID isn't there.
    expect(within(own()!).getAllByRole('listitem').map(one => one.textContent)).toEqual([
      expect.stringMatching(/^Ada ExampleBorn 2 Jan 1990 · Started today, \d\d:\d\dOpen$/), 'Efe ExampleBorn 2 Jan 1990 · Started 5 Jan 2026, 10:15Open'])
    fireEvent.click(button(OPEN_ADAS))
    await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    await settled()
    expect([sent(), added()]).toEqual([[], []])
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    // Whose email is on the form isn't known: two people can share a name and a birthday.
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('')
    expect(document.body.textContent).not.toContain('If someone else started this registration')
    type(/^Email/, 'ada@example.test')
    fireEvent.click(button('Send their Health ID'))
    await heading(`Is this ${work} for Ada Example, born 2 Jan 1990?`)
    expect(screen.getByText(`You opened their registration from the ones you started, so nothing has been added yet. ${cantBeUndone(work)}`)).toBeTruthy()
    expect(api.enrollRegistration.mock.calls[0]?.[3]).toBe(`At the ${work === 'sale' ? 'pharmacy' : 'lab'}: opened again by the member who started it, to send them their Health ID.`)
    expect([sent(), added()]).toEqual([['ada@example.test'], []])
    await press(`No, leave this ${work} as it is`)
    // Sent from here: nothing offers it again.
    expect(wayBack()).toEqual([])
  })

  it.each(['new', 'live'] as const)('no answer to Create, though it was started: it is offered, and “Go back to it” sends nothing by itself (%s answers)', async answers => {
    identity(answers, ['Ada'])
    await open()
    lostWith(504)
    await start('Ada')
    expect((await notMade()).textContent).toContain(OFFERED)
    expect(api.listRegistrationCases.mock.calls).toEqual(mineRead)
    // It waits as one started in the form does, with its Registration ID.
    expect(screen.getByText('Ada Example’s registration isn’t finished').closest('[data-intent]')?.textContent).toContain(`Registration ID${CASE}`)
    fireEvent.click(within(await notMade()).getByRole('button', { name: 'Go back to it: Ada Example, born 2 Jan 1990' }))
    await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    await settled()
    expect([sent(), added()]).toEqual([[], []])
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('')
  })

  it('“Try again” after no answer is the same request, and goes on as if nothing had happened', async () => {
    identity('new', ['Ada'])
    await open()
    lostWith(504)
    await start('Ada')
    await notMade()
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await decide('This is them: Ada Y Example')
    await waitFor(() => expect(added()).toEqual([[bill, 'HID-ZDEMYY']]))
    expect(sent()).toEqual(['ada@example.test'])
    expect(api.resolveNin.mock.calls[1]?.[2]).toBe(api.resolveNin.mock.calls[0]?.[2])
  })
})

describe('the registration offered after Create', () => {
  beforeEach(ada)
  it.each([0, 408, 409, 500, 503])('after %s it is, with what is said today', async status => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    lostWith(status)
    await start('Ada')
    const says = (await notMade()).textContent!
    expect(says.endsWith(`${OFFERED}Go back to it`)).toBe(true)
    expect(says.length).toBeGreaterThan(`No Health ID yet${OFFERED}Go back to it`.length + 20)
  })

  it('it is in a browser that can’t set a time limit by itself too', async () => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    // Safari before 16.
    const limit = AbortSignal.timeout
    Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: undefined })
    try {
      lostWith(504)
      await start('Ada')
      await waitFor(() => expect(document.body.textContent).toContain(OFFERED))
    } finally { Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: limit }) }
  })

  it('one of another day says which day', async () => {
    identity('live', ['Ada'])
    begun.set(CASE, '2026-01-05T09:15:00Z')
    await PLACES[0]![4]()
    api.resolveNin.mockRejectedValueOnce(refusal(409))
    await start('Ada')
    expect((await notMade()).textContent).toContain('You started a registration for someone with this name and date of birth on 5 Jan 2026. Check that it is the same person before you go on.')
  })

  const row = (over: object) => ({ ...review('Ada', 'live', true), fullName: 'Ada Example', dateOfBirth: '1990-01-02', createdAt: new Date().toISOString(), ...over })
  it.each([
    ['born on another day', row({ dateOfBirth: '1990-01-03' })], ['of another name', row({ fullName: 'Ada Sample' })], ['with a Health ID already', row(DECISION.new)],
    ['turned down', row({ status: 'rejected' })], ['made without a NIN', row({ identityEvidence: 'none' })], ['without a name', row({ fullName: ' ' })],
  ])('one %s isn’t: the words stay as they are today', async (_how, item) => {
    identity('live', ['Ada'])
    api.listRegistrationCases.mockImplementation(async (_facility: string, { status }: { status?: string }) => ({ view: 'mine', nextCursor: null, cases: status === item.status ? [item] : [] }))
    await PLACES[0]![4]()
    api.resolveNin.mockRejectedValueOnce(new HidApiError(504, 'lost'))
    await start('Ada')
    expect((await notMade()).textContent).not.toMatch(/was started|You started|Go back to it/)
    expect(wayBack()).toEqual([])
  })

  it('the list can’t be read: the words stay as they are today, and nothing else is said of it', async () => {
    identity('live', ['Ada'])
    api.listRegistrationCases.mockRejectedValue(new HidApiError(503, 'x'))
    await PLACES[0]![4]()
    lostWith(504)
    await start('Ada')
    expect((await notMade()).textContent).not.toMatch(/was started|You started|couldn’t show/)
    expect(api.listRegistrationCases).toHaveBeenCalledTimes(1)
  })

  it('details that were refused (422): the list isn’t read', async () => {
    identity('live', ['Ada'])
    await PLACES[0]![4]()
    lostWith(422)
    await start('Ada')
    await notMade()
    expect(api.listRegistrationCases).not.toHaveBeenCalled()
  })

  it('is gone once somebody else’s Create is refused, and Ada’s still waits', async () => {
    identity('live', ['Ada', 'Efe'])
    await PLACES[0]![4]()
    lostWith(504)
    await start('Ada'); await notMade()
    await fill('Efe')
    api.resolveNin.mockRejectedValueOnce(refusal(422))
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    expect((await notMade()).textContent).not.toMatch(/was started|You started/)
    expect(wayBack()).toEqual(['Ada Example’s registration isn’t finished: Born 2 Jan 1990. It is waiting for a decision.'])
  })
})

describe.each(PLACES)('two people of one name and one date of birth, on %s', (_where, work, _bill, _subject, open) => {
  beforeEach(ada)
  const waits = 'Ada Example’s registration isn’t finished: Born 2 Jan 1990. It is waiting for a decision.'
  const emailBox = () => (screen.getByLabelText(/^Email/) as HTMLInputElement).value

  it.each(['new', 'live'] as const)('the first one’s, typed here with her own NIN, is never offered for the second, and stays the first one’s to the end (%s answers)', async answers => {
    identity(answers, ['Ada', 'Ada twin'])
    await open()
    await start('Ada'); await press('Back')
    refusedOnce()
    await start('Ada twin')
    const says = await notMade()
    expect(says.textContent).not.toMatch(/was started here|You started|Go back to it/)
    // The one above says her name too: so it says that it isn’t this one’s.
    expect(says.textContent).toMatch(/The registration above, started today, \d\d:\d\d, has another NIN\.$/)
    expect(within(says).queryByRole('button')).toBeNull()
    // Hers still waits, as before, and says when it was started.
    expect(wayBack()).toEqual([waits])
    expect(screen.getByText('Ada Example’s registration isn’t finished').closest('[data-intent]')?.textContent).toMatch(/Started today, \d\d:\d\d/)
    await press(/^Go back to it/)
    await heading('They may already have a Health ID')
    expect(screen.getByText('Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect(screen.getByText(/^Started today, \d\d:\d\d$/)).toBeTruthy()
    await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect(screen.getByText(/^Started today, \d\d:\d\d$/)).toBeTruthy()
    // Nothing typed for the second one goes with it.
    expect(emailBox()).toBe('ada@example.test')
    await settled()
    expect([sent(), added()]).toEqual([[], []])
    api.enrollRegistration.mockRejectedValueOnce(refusal(422))
    fireEvent.click(button('Send their Health ID'))
    await screen.findByText('Health ID not sent')
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
    await press('Back')
    await heading('Their Health ID is HID-ZDEMYY')
    fireEvent.click(button('Send their Health ID'))
    await heading(`Is this ${work} for Ada Example, born 2 Jan 1990?`)
    expect(screen.getByText(/^Their registration was started today, \d\d:\d\d\.$/)).toBeTruthy()
    expect([sent(), added()]).toEqual([['ada@example.test', 'ada@example.test'], []])
    // The second one’s details stay on the form.
    await press(`No, leave this ${work} as it is`)
    await waitFor(() => expect(emailBox()).toBe('ada.twin@example.test'))
  })

  it('more than one started, and none typed here: none is offered, and it says where to look', async () => {
    identity('new', ['Ada', 'Ada twin'])
    begun.set(IDS.Ada!, EARLIER); begun.set(IDS['Ada twin']!, new Date().toISOString())
    await open()
    refusedOnce()
    await start('Ada')
    const says = await notMade()
    expect(says.textContent!.endsWith(SEVERAL)).toBe(true)
    expect(within(says).queryByRole('button')).toBeNull()
    expect(wayBack()).toEqual([])
  })

  it.each(['new', 'live'] as const)('one not typed here is offered as somebody’s of that name, says when it was started, and takes nothing from the form (%s answers)', async answers => {
    identity(answers, ['Ada'])
    begun.set(CASE, EARLIER)
    await open()
    refusedOnce()
    await start('Ada')
    const says = (await notMade()).textContent!
    expect(says).toContain('You started a registration for someone with this name and date of birth on 5 Jan 2026. Check that it is the same person before you go on.')
    fireEvent.click(within(await notMade()).getByRole('button', { name: 'Go back to it: Ada Example, born 2 Jan 1990' }))
    await heading('They may already have a Health ID')
    expect(screen.getByText('Ada Example, born 2 Jan 1990')).toBeTruthy()
    expect(screen.getByText('Started 5 Jan 2026, 10:15')).toBeTruthy()
    await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    expect(screen.getByText('Started 5 Jan 2026, 10:15')).toBeTruthy()
    expect(emailBox()).toBe('')
    fireEvent.click(button('Send their Health ID'))
    expect(screen.getByText('Type an email like ada@example.com.')).toBeTruthy()
    expect([sent(), added()]).toEqual([[], []])
  })
})

describe('whose registration is offered after Create', () => {
  beforeEach(ada)
  it('the one typed here with the same NIN is theirs, whoever else of that name is listed, and was started when the list says', async () => {
    identity('live', ['Ada', 'Ada twin'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    begun.set(CASE, EARLIER) // This device's clock isn't Health ID's.
    begun.set(IDS['Ada twin']!, new Date().toISOString())
    refusedOnce()
    type(/^City or town/, 'Epe')
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    const says = await notMade()
    expect(says.textContent).toContain(HERS)
    expect(screen.getByText('Started 5 Jan 2026, 10:15')).toBeTruthy()
    await act(async () => { fireEvent.click(within(says).getByRole('button', { name: /^Go back to it/ })) })
    await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    expect((screen.getByLabelText(/^Email/) as HTMLInputElement).value).toBe('ada@example.test')
  })

  it('with the first one’s typed here, the only other one listed is offered to the second, to be checked', async () => {
    identity('live', ['Ada', 'Ada twin'])
    await PLACES[0]![4]()
    await start('Ada'); await press('Back')
    begun.set(IDS['Ada twin']!, new Date().toISOString())
    refusedOnce()
    await start('Ada twin')
    const says = await notMade()
    expect(says.textContent).toContain(OFFERED)
    // Both are above: which of them has another NIN is said.
    expect(says.textContent).toMatch(/The registration above, started today, \d\d:\d\d, has another NIN\./)
    await act(async () => { fireEvent.click(within(says).getByRole('button')) })
    await heading('They may already have a Health ID')
    expect(api.registrationCase.mock.calls.at(-1)?.[1]).toBe(IDS['Ada twin'])
  })
})

// ---- When it was started: only what is known of that registration itself ----
/** Every start on screen, as it is said. */
const starts = () => document.body.textContent!.match(/[Ss]tarted (?:today|on|\d)[^.]*?\d\d:\d\d/g) ?? []
describe.each(PLACES)('an earlier registration that Create leads on to, on %s', (_where, work, _bill, _subject, open) => {
  beforeEach(ada)
  it.each(['new', 'live'] as const)('is never said to be started when the new one was (%s answers)', async answers => {
    const decidedByOther = identity(answers, [])
    begun.set(CASE, '2026-11-02T09:00:00.000Z')
    await open()
    // A colleague's, of an earlier day.
    await openById('Ada'); await press('Back')
    decidedByOther('Ada', 'Y')
    const found = { caseId: IDS.Efe!, status: 'resolved_existing_identity', version: 1, candidateCount: 0, identityEvidence: 'nin', patient: DECISION.Y.patient }
    const read = api.registrationCase.getMockImplementation()!
    api.resolveNin.mockResolvedValueOnce(found)
    api.registrationCase.mockImplementation(async (facility: string, caseId: string) => (caseId === found.caseId ? found : read(facility, caseId)))
    await start('Ada')
    await heading('Their Health ID is HID-ZDEMYY')
    expect(starts()).toEqual([])
    await press('Back')
    expect(wayBack()).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Go back to it: Ada Example, born 2 Jan 1990' }).closest('[data-intent]')?.textContent).toContain(`Registration ID${CASE}`)
    expect(starts()).toEqual([])
    await press(/^Go back to it/); await press('Use HID-ZDEMYY without sending')
    await heading(`Is this ${work} for Ada Y Example, born 2 Jan 1990?`)
    expect(starts()).toEqual([])
  })
})

describe.each(PLACES)('the same Create pressed again later, on %s', (_where, _work, _bill, _subject, open) => {
  const FIRST = new Date('2026-12-14T21:50:00Z'), AGAIN = new Date('2026-12-14T22:04:00Z')
  beforeEach(() => { ada(); vi.useFakeTimers({ toFake: ['Date'], now: FIRST }) })
  afterEach(() => { vi.useRealTimers() })
  it.each([
    ['refused at first (422): it was started by the second press', 422, 'Started today, 23:04'],
    ['refused at first, as one was started for that NIN (409): it was started by the second press', 409, 'Started today, 23:04'],
    ['no answer at first (504): it may have been started by the first press', 504, 'Started today, 22:50'],
  ] as const)('%s', async (_how, status, says) => {
    identity('new', ['Ada'])
    api.listRegistrationCases.mockRejectedValue(new HidApiError(503, 'x')) // Else the list says when.
    await open()
    api.resolveNin.mockRejectedValueOnce(refusal(status))
    await start('Ada'); await screen.findByText('No Health ID yet')
    vi.setSystemTime(AGAIN)
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await heading('They may already have a Health ID')
    expect(api.resolveNin.mock.calls[1]?.[2]).toBe(api.resolveNin.mock.calls[0]?.[2])
    await press('Back')
    expect(screen.getByText('Ada Example’s registration isn’t finished').closest('[data-intent]')?.textContent).toContain(says)
  })
})

// ---- One that wasn’t typed here stays until it is done itself ----
describe.each(NEXT)('%s: one opened from the list, and then another person of the same name and birth date typed', ([, , bill, , open], next) => {
  beforeEach(ada)
  const waits = 'Ada Example’s registration isn’t finished: Born 2 Jan 1990. It is waiting for a decision.'
  async function both() {
    identity('live', ['Ada', 'Ada twin'])
    begun.set(CASE, EARLIER)
    await open()
    await press('Open a registration')
    await press(/^Open the registration of Ada Example/)
    await heading('They may already have a Health ID')
    await press('Back')
    expect(wayBack()).toEqual([waits])
    await start('Ada twin')
    await heading('They may already have a Health ID')
  }

  it('keeps its own way back, and is offered when its name is typed again', async () => {
    await both()
    await press('Back')
    expect(wayBack()).toEqual([waits, waits])
    // Told apart by when each was started, for a screen reader too.
    const names = screen.getAllByRole('button', { name: /^Go back to it/ }).map(go => go.getAttribute('aria-label'))
    expect(names).toEqual(['Go back to it: Ada Example, born 2 Jan 1990, started 5 Jan 2026, 10:15', expect.stringMatching(/^Go back to it: Ada Example, born 2 Jan 1990, started today, \d\d:\d\d$/)])
    expect(new Set(screen.getAllByRole('button', { name: /^Copy the Registration ID of/ }).map(copy => copy.getAttribute('aria-label'))).size).toBe(2)
    refusedOnce()
    await start('Ada')
    expect((await notMade()).textContent).toContain('You started a registration for someone with this name and date of birth on 5 Jan 2026.')
  })

  it(`is still asked about at “${next}” once the other one’s Health ID is sent`, async () => {
    await both()
    await decide('This is them: Ada Y Example')
    await press(/^Yes, (add|put) this/)
    await waitFor(() => expect(added()).toEqual([[bill, 'HID-ZDEMYY']]))
    await settled()
    fireEvent.click(button(next))
    expect((await screen.findByRole('dialog', { name: `${next}?` })).textContent).toContain(`Ada Example, born 2 Jan 1990Registration ID${CASE}`)
  })

  it('is gone once it is sent itself', async () => {
    await both()
    await press('Back')
    await press(/^Go back to it: .*, started 5 Jan 2026, 10:15$/)
    await decide('This is them: Ada Y Example')
    await heading('Their Health ID is HID-ZDEMYY')
    type(/^Email/, 'ada@example.test')
    fireEvent.click(button('Send their Health ID'))
    await press(/^No, leave this/)
    expect(wayBack()).toEqual([waits])
    fireEvent.click(button(next))
    expect((await screen.findByRole('dialog', { name: `${next}?` })).textContent).toContain(`Registration ID${IDS['Ada twin']}`)
  })
})

// ---- “Go back to it” beside what went wrong ----
describe.each(PLACES)('“Go back to it” beside what went wrong, on %s', (_where, _work, _bill, _subject, open) => {
  beforeEach(ada)
  it('keeps the focus while the registration is read, and where it can’t be opened, and gives it to the registration once it is', async () => {
    identity('live', ['Ada'])
    await open()
    lostWith(504)
    await start('Ada')
    const goBack = within(await notMade()).getByRole('button', { name: /^Go back to it/ })
    goBack.focus()
    let refuse: () => void = () => {}
    api.registrationCase.mockReturnValueOnce(new Promise((_resolve, reject) => { refuse = () => reject(new HidApiError(503, 'x')) }))
    fireEvent.click(goBack)
    await settled()
    expect(document.activeElement).toBe(goBack)
    expect(goBack.getAttribute('aria-disabled')).toBe('true')
    await act(async () => { refuse() })
    expect(document.activeElement).toBe(goBack)
    expect((await notMade()).textContent).not.toContain('We couldn’t make their Health ID')
    expect((await notMade()).textContent).toContain(OFFERED)
    fireEvent.click(goBack)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'They may already have a Health ID' })))
    // Nothing of what went wrong is said of the registration.
    expect(screen.queryByText('Not done')).toBeNull()
  })

  it('and one that was turned down meanwhile: it is gone, and the focus is where the form starts', async () => {
    identity('live', ['Ada'])
    await open()
    lostWith(504)
    await start('Ada')
    const goBack = within(await notMade()).getByRole('button', { name: /^Go back to it/ })
    goBack.focus()
    api.registrationCase.mockResolvedValueOnce({ caseId: CASE, status: 'rejected', version: 2, candidateCount: 0 })
    await act(async () => { fireEvent.click(goBack) })
    expect((await notMade()).textContent).toBe('Error: No Health ID yetHealth ID can’t make one for them. Send them to the registration desk.')
    expect(document.activeElement).toBe(screen.getByLabelText(/^First name/))
  })
})

// ---- One registration is one person ----
it.each(PLACES)('gone back to, and then found by Create itself: one person, so it goes on as any other, on %s', async (_where, work, bill, _subject, open) => {
  ada()
  identity('live', ['Ada'])
  await open()
  lostWith(504)
  await start('Ada')
  await act(async () => { fireEvent.click(within(await notMade()).getByRole('button', { name: /^Go back to it/ })) })
  await heading('They may already have a Health ID')
  await press('Back')
  await act(async () => { fireEvent.click(button('Create Health ID')) })
  await decide('This is them: Ada Y Example')
  await waitFor(() => expect(added()).toEqual([[bill, 'HID-ZDEMYY']]))
  expect(sent()).toEqual(['ada@example.test'])
  expect(screen.queryByRole('heading', { name: `Is this ${work} for Ada Example, born 2 Jan 1990?` })).toBeNull()
})

// ---- A form that was left ----
describe.each(NEXT)('%s: once “%s” took the form away', ([, , , , open], next) => {
  beforeEach(ada)
  const goOn = async () => { fireEvent.click(button(next)); fireEvent.click(within(await screen.findByRole('dialog', { name: `${next}?` })).getByRole('button', { name: next })); await settled() }

  it('a Create that fails then reads no list', async () => {
    identity('live', ['Ada'])
    let fail: () => void = () => {}
    api.resolveNin.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = () => reject(new HidApiError(504, 'lost')) }))
    await open()
    await start('Ada')
    await goOn()
    await act(async () => { fail() })
    await settled()
    expect(api.listRegistrationCases).not.toHaveBeenCalled()
  })

  it('a registration that answers then isn’t looked up in the list', async () => {
    identity('live', ['Ada'])
    let answer: () => void = () => {}
    await open()
    await press('Open a registration'); await settled()
    api.listRegistrationCases.mockClear()
    api.registrationCase.mockReturnValueOnce(new Promise(resolve => { answer = () => resolve(review('Ada', 'live', true)) }))
    type(/^Registration ID/, CASE)
    fireEvent.click(button('Open'))
    await goOn()
    await act(async () => { answer() })
    await settled()
    expect(api.listRegistrationCases).not.toHaveBeenCalled()
  })
})

describe('the list of the ones they started', () => {
  const toList = async () => { await PLACES[0]![4](); await press('Open a registration') }
  it('with none waiting says so', async () => {
    identity('new', [])
    await toList()
    expect(await screen.findByText('None of the ones you started here is waiting for a decision. Ones already decided aren’t shown. Open them by their Registration ID.')).toBeTruthy()
    expect(own()).toBeNull()
  })

  it.each(['new', 'live'] as const)('one a colleague decided meanwhile isn’t in it, and it says how that one is opened (%s answers)', async answers => {
    const decidedByOther = identity(answers, ['Ada', 'Bola'])
    begun.set(IDS.Ada!, new Date().toISOString()); begun.set(IDS.Bola!, new Date().toISOString())
    decidedByOther('Ada', 'new')
    await toList()
    await screen.findByRole('button', { name: /^Open the registration of Bola Example/ })
    expect(screen.queryByRole('button', { name: OPEN_ADAS })).toBeNull()
    expect(screen.getByText('Ones already decided aren’t shown. Open them by their Registration ID.')).toBeTruthy()
    type(/^Registration ID/, CASE)
    fireEvent.click(button('Open'))
    await heading('Their Health ID is HID-ZDENEW')
    expect(screen.getByText('For Ada Example, born 2 Jan 1990')).toBeTruthy()
  })

  it('two of one name and one date of birth: each button says which, as the list does, the newest first', async () => {
    identity('new', ['Ada', 'Ada twin'])
    begun.set(IDS.Ada!, EARLIER); begun.set(IDS['Ada twin']!, new Date().toISOString())
    await toList()
    await screen.findByRole('button', { name: OPEN_ADAS })
    expect(within(own()!).getAllByRole('button').map(one => one.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(OPEN_ADAS), 'Open the registration of Ada Example, born 2 Jan 1990, started 5 Jan 2026, 10:15'])
  })

  it.each(['listed', 'opened by its ID'] as const)('their own without a NIN, on an Identity that doesn’t say who started it (%s): another approver must decide, and here is its Registration ID', async how => {
    identity('live', ['Ada'])
    begun.set(CASE, new Date().toISOString())
    // Whoever started it isn’t shown who may be the same person.
    const without = { ...review('Ada', 'live', true), identityEvidence: 'none', ninStatus: 'not_verified', candidates: [] }
    api.registrationCase.mockResolvedValue(without)
    api.listRegistrationCases.mockImplementation(async (_facility: string, { view }: { view: string }) => ({ view, nextCursor: null,
      cases: [{ ...without, candidates: undefined, fullName: 'Ada Example', dateOfBirth: '1990-01-02', createdAt: begun.get(CASE), createdByMe: true }] }))
    await toList()
    if (how === 'listed') await press(OPEN_ADAS); else { type(/^Registration ID/, CASE); fireEvent.click(button('Open')) }
    const decides = async () => {
      await heading('They may already have a Health ID')
      const says = screen.getByText('Someone else? Another approver must decide').closest('[data-intent]')!.textContent
      expect(says).toContain('You started this registration, so another approver here must create their Health ID.')
      expect(says).toContain(`Registration ID${CASE}`)
      expect(screen.queryByRole('button', { name: /^(Someone new|Create Health ID)$/ })).toBeNull()
      expect(document.body.textContent).not.toMatch(/registration desk|Pick them if they’re here/)
    }
    await decides()
    await act(async () => { fireEvent.click(button('Check again')) })
    await screen.findByText('Nobody has decided yet.')
    await decides()
    if (how === 'opened by its ID') return
    await press('Back'); await press(/^Go back to it/)
    await decides()
  })

  it.each(['pending_new_identity_approval', 'review_required'])('longer than one page (%s) says how the older ones are opened, and reads no more', async longer => {
    identity('new', ['Ada'])
    begun.set(CASE, new Date().toISOString())
    const list = api.listRegistrationCases.getMockImplementation()!
    api.listRegistrationCases.mockImplementation(async (facility: string, query: { status?: string }) => ({ ...await list(facility, query), nextCursor: query.status === longer ? 'more' : null }))
    await toList()
    expect(await screen.findByText('Some older ones, and ones already decided, aren’t shown. Open them by their Registration ID.')).toBeTruthy()
    expect(button(OPEN_ADAS)).toBeTruthy()
    expect(api.listRegistrationCases).toHaveBeenCalledTimes(2)
  })

  it('shows one that still waits behind a hundred newer ones that are decided, and the newest first whichever state they wait in', async () => {
    const at = (day: number) => `2026-01-${String(day).padStart(2, '0')}T09:15:00Z`
    const one = (name: string, status: string, day: number) => ({ ...review('Ada', 'live', true), caseId: `c0000000-0000-4000-8000-0000000001${String(day).padStart(2, '0')}`, fullName: name, dateOfBirth: '1990-01-02', status, createdAt: at(day) })
    const rows = [...Array.from({ length: 100 }, () => one('Finished Example', 'approved_new_identity', 28)), one('Efe Example', 'review_required', 20),
      one('Bola Example', 'pending_new_identity_approval', 12), one('Ada Example', 'review_required', 4)]
    api.listRegistrationCases.mockImplementation(async (_facility: string, { status, limit }: { status?: string; limit: number }) => {
      const found = rows.filter(row => !status || row.status === status)
      return { view: 'mine', nextCursor: found.length > limit ? 'more' : null, cases: found.slice(0, limit) }
    })
    await toList()
    await waitFor(() => expect(own()).toBeTruthy())
    expect(within(own()!).getAllByRole('listitem').map(item => /^\w+ Example/.exec(item.textContent!)?.[0])).toEqual(['Efe Example', 'Bola Example', 'Ada Example'])
    expect(screen.queryByText(/[Oo]lder ones/)).toBeNull()
  })

  it('one for which a match is found between the two reads is there once', async () => {
    identity('new', ['Ada'])
    begun.set(CASE, new Date().toISOString())
    const list = api.listRegistrationCases.getMockImplementation()!
    api.listRegistrationCases.mockImplementation(async (facility: string, query: { status?: string }) => {
      const { cases, ...rest } = await list(facility, { ...query, status: 'review_required' }) as { cases: object[] }
      return { ...rest, cases: cases.map(row => ({ ...row, status: query.status })) }
    })
    await toList()
    await waitFor(() => expect(own()).toBeTruthy())
    expect(within(own()!).getAllByRole('listitem')).toHaveLength(1)
  })

  it('that couldn’t be read says so, “Try again” reads it again, and one can still be opened by its ID', async () => {
    identity('new', ['Ada'])
    begun.set(CASE, new Date().toISOString())
    api.listRegistrationCases.mockRejectedValueOnce(new HidApiError(503, 'Identity’s own text'))
    await toList()
    expect(await screen.findByText('We couldn’t show the ones you started. You can still open one by its Registration ID.')).toBeTruthy()
    await press('Try again')
    expect(document.activeElement?.textContent).toBe(LIST)
    await screen.findByRole('button', { name: OPEN_ADAS })
    await press('Back')
    expect(wayBack()).toEqual([])
    await openById('Ada')
  })

  it('one that can’t be opened just then says so, and is still there to press', async () => {
    identity('new', ['Ada'])
    begun.set(CASE, new Date().toISOString())
    await toList()
    api.registrationCase.mockRejectedValueOnce(new HidApiError(503, 'Identity’s own text'))
    await press(OPEN_ADAS)
    await screen.findByText('Not opened')
    await press(OPEN_ADAS)
    await heading('They may already have a Health ID')
  })

  it('one opened from it is gone back to as any other, and the one who started it is told where to find it', async () => {
    identity('new', ['Ada'])
    begun.set(CASE, new Date().toISOString())
    await toList()
    await press(OPEN_ADAS)
    await heading('They may already have a Health ID')
    expect(document.body.textContent).toContain('Once it is decided, you need it too. Until then you can also look under “Open a registration”.')
    await press('Back')
    expect(wayBack()).toEqual(['Ada Example’s registration isn’t finished: Born 2 Jan 1990. It is waiting for a decision.'])
  })
})

describe.each(NEXT)('%s: “%s” asks first for one that was found', ([, , , , open], next) => {
  beforeEach(ada)
  it.each(['offered after no answer', 'opened from the list'] as const)('%s', async how => {
    identity('live', ['Ada'])
    await open()
    if (how === 'offered after no answer') { lostWith(504); await start('Ada'); await notMade() }
    else { begun.set(CASE, new Date().toISOString()); await press('Open a registration'); await press(OPEN_ADAS); await heading('They may already have a Health ID'); await press('Back') }
    fireEvent.click(button(next))
    expect((await screen.findByRole('dialog', { name: `${next}?` })).textContent).toContain(`Ada Example, born 2 Jan 1990Registration ID${CASE}`)
  })
})

// ---- Another page, the page before, and the menu ----
describe.each([[PLACES[1]!, null], [PLACES[2]!, 'Back to sales'], [PLACES[3]!, 'Back to the work list']] as const)('leaving %s', ([, work, , , open], backLink) => {
  beforeEach(() => { ada(); router.inBrowser = true })
  const asked = () => screen.findByRole('dialog', { name: 'Leave this page?' })
  const stay = async () => { fireEvent.click(within(await asked()).getByRole('button', { name: 'Cancel' })); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()) }
  const leave = async () => { fireEvent.click(within(await asked()).getByRole('button', { name: 'Leave this page' })) }
  const goBack = () => act(async () => { window.history.back(); await new Promise(resolve => setTimeout(resolve, 50)) })
  const link = (name: string) => screen.getByRole('link', { name })
  // On a phone the Menu itself takes the page's place.
  const ways = [['another page chosen in the menu', () => { fireEvent.click(link('Stock')) }, 'Another page'], ['a phone’s Menu', () => { fireEvent.click(button('Menu')) }, 'Menu'],
    ['Help in the top bar', () => { fireEvent.click(button('Help')) }, 'Another page'],
    ['the browser’s Back', goBack, 'The page before'],
    ...(backLink ? [[backLink, () => { fireEvent.click(link(backLink)) }, 'Another page'] as const] : [])] as const

  it.each(ways)('%s: asks first while a registration isn’t finished, stays on Cancel, and goes on once told to', async (_way, go, there) => {
    identity('live', ['Ada'])
    await open()
    await start('Ada'); await heading('They may already have a Health ID')
    await go()
    expect((await asked()).textContent).toContain(`Ada Example, born 2 Jan 1990Registration ID${CASE}`)
    await stay()
    expect(window.location.pathname).toBe('/here')
    expect(screen.getByText('They may already have a Health ID')).toBeTruthy()
    // Asked each time, not only once.
    await go(); await leave()
    expect(await (there === 'Menu' ? screen.findByRole('heading', { name: there }) : screen.findByText(there))).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each(ways)('%s: goes at once where nothing is unfinished', async (_way, go, there) => {
    identity('live', ['Ada'])
    await open()
    await start('Ada'); await decide('This is them: Ada Y Example')
    await screen.findByText(putOn(work))
    await go()
    expect(await (there === 'Menu' ? screen.findByRole('heading', { name: there }) : screen.findByText(there))).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a link opened in another tab is left alone', async () => {
    identity('live', ['Ada'])
    await open()
    await start('Ada'); await heading('They may already have a Health ID')
    // Held back here only, as jsdom has no other tab.
    const seen: boolean[] = []
    const held = (event: Event) => { seen.push(event.defaultPrevented); event.preventDefault() }
    document.addEventListener('click', held)
    fireEvent.click(link('Stock'), { ctrlKey: true })
    document.removeEventListener('click', held)
    expect(seen).toEqual([false])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Back closes a drawer over the page without asking, and asks once it is this page it leaves', async () => {
    identity('live', ['Ada'])
    await open()
    await start('Ada'); await heading('They may already have a Health ID')
    fireEvent.click(button('Start')); fireEvent.click(screen.getByRole('link', { name: /^Find a patient/ }))
    await leave()
    expect(await screen.findByText('A drawer over it')).toBeTruthy()
    await goBack()
    expect(screen.queryByText('A drawer over it')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    await heading('They may already have a Health ID')
    await goBack()
    await asked()
    expect(window.location.pathname).toBe('/here')
  })

  it.each([['Start', /^Find a patient/, 'Start'], ['Demo Pharmacist: account', 'Your profile', null]] as const)(
    'asked over “%s”: Tab and Escape are the question’s alone, and closing it gives the focus back to the link', async (menu, item, under) => {
      identity('live', ['Ada'])
      await open()
      await start('Ada'); await heading('They may already have a Health ID')
      fireEvent.click(button(menu))
      const pressed = screen.getByRole('link', { name: item })
      pressed.focus()
      const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name })
      const ask = async () => { fireEvent.pointerDown(pressed); fireEvent.click(pressed); return asked() }
      const question = await ask()
      for (const name of [/^Copy the Registration ID/, 'Cancel']) {
        const stop = within(question).getByRole('button', { name })
        stop.focus()
        // Between its own controls Tab is the browser’s.
        expect(key('Tab')).toBe(true)
        expect(document.activeElement).toBe(stop)
      }
      key('Escape')
      expect(screen.queryByRole('dialog', { name: 'Leave this page?' })).toBeNull()
      expect(document.activeElement).toBe(pressed)
      expect(screen.queryAllByRole('dialog').map(one => one.getAttribute('aria-label'))).toEqual(under ? [under] : [])
      // Cancel is the same, for a finger or a mouse.
      const cancel = within(await ask()).getByRole('button', { name: 'Cancel' })
      fireEvent.pointerDown(cancel); fireEvent.click(cancel)
      expect(document.activeElement).toBe(pressed)
      // And then the menu’s keys are its own again.
      key('Escape')
      expect(pressed.isConnected).toBe(false)
      expect(document.activeElement).toBe(button(menu))
    })

  it('Health ID answers while it is asked: the way out still works, and says what is left', async () => {
    let answer: (value: unknown) => void = () => {}
    identity('live', ['Ada'])
    api.resolveNin.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    await open()
    await start('Ada')
    await goBack()
    expect((await asked()).textContent).toContain('Health ID hasn’t answered yet. Wait for the answer first.')
    await act(async () => { answer(review('Ada', 'live', true)) })
    expect((await asked()).textContent).toContain('This registration isn’t finished.')
    await leave()
    expect(await screen.findByText('The page before')).toBeTruthy()
  })
})

describe('Sales & receipts, with the sale not found when it is read again', () => {
  beforeEach(() => { ada(); router.inBrowser = true })
  /** The hand over is refused as the sale changed, and it isn’t there to be read again. */
  async function openAndLose(before: () => Promise<void>) {
    session.rest = bolas.id
    commerceApi.bill = async () => ok(sale({ handedOverAt: null }))
    commerceApi.handOverSale = async () => ({ ok: false, code: 'VERSION_CONFLICT', status: 412, error: 'x' })
    show(<Sales />)
    await press('Give them a Health ID')
    await before()
    commerceApi.bill = async () => ({ ok: false, notAvailable: true })
    await act(async () => { fireEvent.click(button('Handed over')) })
    await settled()
    expect(screen.queryByRole('button', { name: 'Handed over' })).toBeNull()
  }

  it.each(['Back to sales', 'Stock'])('“%s” still asks, with the Registration ID, and goes on once told to', async link => {
    identity('live', ['Ada'])
    await openAndLose(async () => { await start('Ada'); await heading('They may already have a Health ID') })
    fireEvent.click(screen.getByRole('link', { name: link }))
    const asked = await screen.findByRole('dialog', { name: 'Leave this page?' })
    expect(asked.textContent).toContain(`Ada Example, born 2 Jan 1990Registration ID${CASE}`)
    fireEvent.click(within(asked).getByRole('button', { name: 'Leave this page' }))
    expect(await screen.findByText('Another page')).toBeTruthy()
  })

  it('nobody is told to wait for an answer that nothing on the page can show', async () => {
    identity('live', ['Ada'])
    api.resolveNin.mockReturnValueOnce(new Promise(() => {}))
    await openAndLose(async () => { await start('Ada') })
    fireEvent.click(screen.getByRole('link', { name: 'Back to sales' }))
    expect(await screen.findByText('Another page')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

// ---- A sale or a request that already has one ----
describe.each(PLACES)('it already has a Health ID, on %s', (where, work, bill, _subject, open) => {
  beforeEach(ada)
  const taken = { ok: false as const, error: 'This isn’t a counter sale.', code: 'BILL_NOT_A_COUNTER_SALE', status: 409 }
  const now = (over: Partial<Bill>) => { commerceApi.bill = vi.fn(async () => ok(sale(over))) as never }
  const add = async () => {
    identity('live', ['Ada'])
    await start('Ada'); await decide('This is them: Ada Y Example')
  }

  it('says whose it is on, with Close and no “Try again”', async () => {
    attachPatient.mockResolvedValue(taken)
    await open()
    now({ patient: { patientId: PATIENT, displayName: 'Efe Example', healthIdLast4: '7Q2K' } })
    await add()
    const says = (await screen.findByText(`This ${work} already has a Health ID`)).closest('[data-intent]') as HTMLElement
    expect(says.textContent).toContain(work === 'sale' ? 'It is under the name of Efe Example, Health ID ending 7Q2K. It doesn’t show in their Health ID yet.' : 'It is on the record of Efe Example, Health ID ending 7Q2K.')
    expect((commerceApi.bill as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]).toBe(bill)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/is on their Health ID\.|is under their name at this pharmacy/)
    // Theirs stands, with its slip, until staff close it.
    expect(button('Print slip')).toBeTruthy()
    fireEvent.click(button('Close'))
    expect(document.body.textContent).not.toContain('HID-ZDEMYY')
    expect(attachPatient).toHaveBeenCalledTimes(1)
    if (where.startsWith('Sell') || work === 'request') {
      fireEvent.click(button(work === 'sale' ? 'New sale' : 'New request'))
      expect(screen.queryByRole('dialog')).toBeNull()
    }
  })

  it.each(['it has none', 'it can’t be read'] as const)('refused for another reason (%s): “Try again” stays, and is the same request', async how => {
    attachPatient.mockResolvedValueOnce(taken)
    await open()
    if (how === 'it has none') now({ patient: null })
    else commerceApi.bill = (async () => ({ ok: false, error: 'x', status: 503 })) as never
    await add()
    await screen.findByText('This isn’t a counter sale.')
    await press('Try again')
    await screen.findByText(putOn(work))
    expect(attachPatient.mock.calls[1]).toEqual(attachPatient.mock.calls[0])
  })
})

// ---- The email in full, and a refusal in view ----
it.each(PLACES)('the whole email is shown under its box before anything is sent, as it will be used, on %s', async (_where, _work, _bill, _subject, open) => {
  ada()
  identity('new', [])
  const long = ` ${'a.long.name.'.repeat(5)}Example@Example.test `, shown = long.trim().toLowerCase()
  await open()
  await screen.findByLabelText(/^First name/)
  expect(document.body.textContent).not.toContain('It will be sent to:')
  type(/^Email/, 'ada@')
  expect(document.body.textContent).not.toContain('It will be sent to:')
  type(/^Email/, long)
  expect(screen.getByText(shown).parentElement?.textContent).toContain(`It will be sent to:${shown}`)
  await openById('Ada'); await decide('This is them: Ada Y Example')
  await heading('Their Health ID is HID-ZDEMYY')
  expect(document.body.textContent).not.toContain('It will be sent to:')
  type(/^Email/, long)
  expect(screen.getByText(shown)).toBeTruthy()
  expect(sent()).toEqual([])
})

describe('a refusal is brought into view', () => {
  const shown: string[] = []
  beforeEach(() => { shown.length = 0; Element.prototype.scrollIntoView = function (this: Element) { shown.push(this.textContent ?? '') } })
  afterEach(() => { delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView })

  it.each(PLACES)('each time, on %s', async (_where, _work, _bill, _subject, open) => {
    ada()
    identity('live', ['Ada'])
    await open()
    api.resolveNin.mockRejectedValueOnce(refusal(422))
    await start('Ada')
    await notMade()
    expect(shown).toEqual([expect.stringContaining('No Health ID yet')])
    // The same again is brought back too: they may have scrolled away.
    api.resolveNin.mockRejectedValueOnce(refusal(422))
    await act(async () => { fireEvent.click(button('Create Health ID')) })
    await notMade()
    expect(shown).toHaveLength(2)
    await start('Ada')
    api.linkExistingRegistration.mockRejectedValueOnce(new HidApiError(503, 'x'))
    await decide('This is them: Ada Y Example')
    await screen.findByText('We don’t know yet if this was done')
    await waitFor(() => expect(shown.at(-1)).toContain('We don’t know yet if this was done'))
    api.enrollRegistration.mockRejectedValueOnce(refusal(422))
    attachPatient.mockResolvedValueOnce({ ok: false, error: 'It couldn’t be added.' })
    await decide('This is them: Ada Y Example')
    await screen.findByText('Health ID not sent')
    await waitFor(() => expect(shown.at(-1)).toContain('Health ID not sent'))
    await press(/^Use HID/)
    await screen.findByText('It couldn’t be added.')
    await waitFor(() => expect(shown.at(-1)).toContain('It couldn’t be added.'))
  })

  it.each(PLACES)('with its own “Go back to it”, once that has an answer, on %s', async (_where, _work, _bill, _subject, open) => {
    ada()
    identity('live', ['Ada'])
    await open()
    lostWith(504)
    await start('Ada')
    await notMade()
    expect(shown).toHaveLength(1)
    api.registrationCase.mockRejectedValueOnce(new HidApiError(503, 'x'))
    await act(async () => { fireEvent.click(within(await notMade()).getByRole('button', { name: /^Go back to it/ })) })
    expect(shown).toHaveLength(2)
    expect(shown[1]).toBe((await notMade()).textContent)
    expect(shown[1]).not.toBe(shown[0])
  })

  it('for a Registration ID that isn’t here too', async () => {
    await PLACES[2]![4]()
    await press('Open a registration')
    api.registrationCase.mockRejectedValueOnce(new HidApiError(404, 'x'))
    type(/^Registration ID/, CASE); fireEvent.click(button('Open'))
    await screen.findByText('Not opened')
    expect(shown).toEqual([expect.stringContaining('Not opened')])
  })
})

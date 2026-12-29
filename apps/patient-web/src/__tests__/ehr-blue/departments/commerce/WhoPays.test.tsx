import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Payments } from '../../../../ehr-blue/departments/commerce/Payments'
import { Receipt } from '../../../../ehr-blue/departments/commerce/Receipt'
import { TakePayment } from '../../../../ehr-blue/departments/commerce/TakePayment'
import { PaymentStep } from '../../../../ehr-blue/departments/pharmacy/pointOfCare'
import type { Bill, BillLine, BillPayer } from '../../../../ehr-blue/departments/commerce/api'
import { DEMO_HOSPITAL_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, HMO_ID, off, ok, refused, settingsOf, unpaidBill } from './billingFixtures'

/**
 * Who pays a bill (hid-system 0183 and 0184): named and chosen on the bill, said where money is asked for, and apart on
 * Outstanding. An answer without the new fields changes nothing. Every facility, person, bill and code is fictional.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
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

const READER = ['billing.bill.read', 'billing.payment.record']
const CASHIER = [...READER, 'billing.bill.create', 'billing.catalogue.read', 'billing.shift.own']
const OFFICER = [...CASHIER, 'billing.bill.adjust', 'billing.payment.void', 'billing.report.read']
const as = (permissions: string[]) => { session.facility = fakeFacility(permissions, { id: DEMO_HOSPITAL_ID, name: 'Demo Hospital', roles: ['cashier'] }) }

const PATIENT: BillPayer = { kind: 'patient', facility: null, hmo: null }
const CLINIC: BillPayer = { kind: 'referring_facility', facility: { id: 'f-1', name: 'Example Clinic' }, hmo: null }
const HMO: BillPayer = { kind: 'hmo', facility: null, hmo: { id: HMO_ID, name: 'Demo HMO', reference: 'AUTH-77' } }
const OPEN = { open: true, patientWithheld: false }
const TEST: BillLine = { id: 'line-test', catalogueItemId: 'cat-fbc', name: 'Full blood count', kind: 'lab_test', quantity: 1, unitKobo: 300000, totalKobo: 300000,
  workItemId: 'lab-work-1', origin: 'lab', cancelled: false, hmoCoveredKobo: 0, waivedKobo: 0 }
/** A bill with a consultation, medicine and one referred test, nothing paid. */
const referredBill = (patch: Partial<Bill> = {}) => unpaidBill({ lines: [...unpaidBill().lines, TEST], totalKobo: 950000, dueKobo: 950000, payer: PATIENT, referral: OPEN, ...patch })
const testOff = (patch: Partial<Bill> = {}) => referredBill({ lines: [...unpaidBill().lines, { ...TEST, cancelled: true }], totalKobo: 650000, dueKobo: 650000, ...patch })

const FIRST = 'Choose who pays for the referred test before you take the first payment. After that, the referring facility can’t be chosen on this bill.'
const LEFT = 'The referred test is off this bill. Example Clinic is still named as the payer. Check who pays for the rest.'
const NO_NAME = 'Don’t write the patient’s name here.'
const lost = () => refused('NETWORK_ERROR', 'Couldn’t reach Health ID. Check the connection and try again.', 0)

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  as(CASHIER)
  commerceApi.paymentSettings = async () => ok(settingsOf({ hmos: [{ id: HMO_ID, name: 'Demo HMO', active: true }, { id: 'hmo-old', name: 'Old HMO', active: false }] }))
})

async function openBill(bill: Bill) {
  commerceApi.bills = async () => ok({ items: [bill], nextPage: null })
  commerceApi.bill ??= async () => ok(bill)
  renderDept(<Payments />)
  fireEvent.click(await screen.findByRole('button', { name: 'Open bill' }))
  return screen.findByRole('dialog')
}
async function openChoice(bill: Bill) {
  const drawer = await openBill(bill)
  fireEvent.click(within(drawer).getByRole('button', { name: 'Change who pays' }))
  return screen.findByRole('dialog', { name: 'Who pays this bill?' })
}
const save = (sheet: HTMLElement) => fireEvent.click(within(sheet).getByRole('button', { name: 'Save who pays' }))
const whoPays = (drawer: HTMLElement) => within(drawer).getByRole('group', { name: 'Who pays' })

describe('who pays, on a bill', () => {
  it.each([
    ['the patient', PATIENT, ['The patient'], /Don’t ask/],
    ['the referring facility by name', CLINIC, ['Example Clinic', 'The facility that referred the test', 'Don’t ask the patient for this money.'], /The patient/],
    ['an HMO by name and reference', HMO, ['Demo HMO', 'HMO · reference AUTH-77', 'Don’t ask the patient for this money.'], /The patient/],
  ] as const)('names %s', async (_who, payer, says, never) => {
    const drawer = await openBill(referredBill({ payer }))
    for (const words of says) expect(whoPays(drawer).textContent).toContain(words)
    expect(whoPays(drawer).textContent).not.toMatch(never)
  })

  it('says and offers nothing where the answer has no payer, or one it can’t read', async () => {
    for (const payer of [undefined, null, { kind: 'someone' }, { kind: 'hmo', hmo: null }]) {
      const { payer: _payer, referral: _referral, ...older } = referredBill()
      const drawer = await openBill((payer === undefined ? older : { ...older, payer }) as Bill)
      expect(within(drawer).queryByRole('group', { name: 'Who pays' })).toBeNull()
      expect(document.body.textContent).not.toMatch(/who pays|pays this bill/i)
      document.body.innerHTML = ''
    }
  })

  it('can be changed only while nothing was recorded, on a bill not cancelled, by a role that makes bills', async () => {
    const voided = { ...billOf().payments[0]!, voided: true }
    for (const [bill, permissions] of [[referredBill({ payments: [voided] }), CASHIER], [referredBill(), READER]] as const) {
      as([...permissions])
      const drawer = await openBill(bill)
      expect(whoPays(drawer)).toBeTruthy()
      expect(within(drawer).queryByRole('button', { name: 'Change who pays' })).toBeNull()
      document.body.innerHTML = ''
    }
  })

  it('offers the referring facility only with a referred test on the bill, and only the HMOs in use', async () => {
    const sheet = await openChoice(referredBill())
    expect(within(sheet).getAllByRole('radio').map(radio => radio.closest('label')!.textContent)).toEqual(['The patient', 'The facility that referred the test', 'An HMO'])
    fireEvent.click(within(sheet).getByLabelText('An HMO'))
    expect(within(sheet).getAllByRole('option').map(option => option.textContent)).toEqual(['Choose the HMO', 'Demo HMO'])
    document.body.innerHTML = ''
    // Its test came off, or the bill never had one.
    for (const bill of [testOff(), unpaidBill({ payer: PATIENT, referral: null })]) {
      const other = await openChoice(bill)
      expect(within(other).getAllByRole('radio').map(radio => radio.closest('label')!.textContent)).toEqual(['The patient', 'An HMO'])
      document.body.innerHTML = ''
    }
  })

  it('names the referring facility with the version read, and shows it from the answer', async () => {
    const setPayer = vi.fn(async (..._args: unknown[]) => ok(referredBill({ payer: CLINIC, version: 6 })))
    commerceApi.setPayer = setPayer
    const sheet = await openChoice(referredBill())
    fireEvent.click(within(sheet).getByLabelText('The facility that referred the test'))
    save(sheet)
    await waitFor(() => expect(setPayer).toHaveBeenCalledTimes(1))
    expect(setPayer.mock.calls[0]!.slice(1, 4)).toEqual([referredBill().id, { kind: 'referring_facility' }, 5])
    expect(setPayer.mock.calls[0]![4]).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(whoPays(screen.getByRole('dialog')).textContent).toContain('Example Clinic'))
  })

  it('asks for the HMO and a reference with three letters or digits before it sends anything', async () => {
    const setPayer = vi.fn(async (..._args: unknown[]) => ok(referredBill({ payer: HMO, version: 6 })))
    commerceApi.setPayer = setPayer
    const sheet = await openChoice(referredBill())
    fireEvent.click(within(sheet).getByLabelText('An HMO'))
    save(sheet)
    expect(within(sheet).getByText('Choose the HMO.')).toBeTruthy()
    fireEvent.change(within(sheet).getByLabelText('HMO'), { target: { value: HMO_ID } })
    const reference = within(sheet).getByLabelText('HMO reference')
    for (const typed of ['', 'A-1', '- / -']) {
      fireEvent.change(reference, { target: { value: typed } })
      save(sheet)
      expect(within(sheet).getByText('Type the HMO’s reference: at least 3 letters or digits.')).toBeTruthy()
    }
    expect(setPayer).not.toHaveBeenCalled()
    fireEvent.change(reference, { target: { value: '  AUTH-77 ' } })
    save(sheet)
    await waitFor(() => expect(setPayer).toHaveBeenCalledTimes(1))
    expect(setPayer.mock.calls[0]![2]).toEqual({ kind: 'hmo', hmoId: HMO_ID, reference: 'AUTH-77' })
  })

  it('a payer that can’t be chosen any more is not chosen again for the user', async () => {
    const setPayer = vi.fn()
    commerceApi.setPayer = setPayer
    const sheet = await openChoice(testOff({ payer: CLINIC }))
    save(sheet)
    expect(within(sheet).getByText('Choose who pays.')).toBeTruthy()
    expect(setPayer).not.toHaveBeenCalled()
  })

  it.each(['PAYER_LOCKED', 'PAYER_NOT_REFERRED', 'BILL_VOID', 'HMO_NOT_FOUND', 'BILLING_NOT_ALLOWED'])('%s: says so, saves nothing and closes nothing', async code => {
    const { BILLING_WORDS } = await import('../../../../ehr-blue/departments/commerce/api')
    commerceApi.setPayer = async () => refused(code, BILLING_WORDS[code]!)
    const sheet = await openChoice(referredBill())
    fireEvent.click(within(sheet).getByLabelText('The facility that referred the test'))
    save(sheet)
    expect(await within(sheet).findByText('Not saved')).toBeTruthy()
    expect(within(sheet).getByText(BILLING_WORDS[code]!)).toBeTruthy()
  })

  it('a refused reference is marked at its box, and a server without the route says nothing was saved', async () => {
    commerceApi.setPayer = vi.fn().mockImplementationOnce(async () => refused('VALIDATION_FAILED', 'This wasn’t accepted.', 400, 'payer')).mockImplementation(async () => off())
    const sheet = await openChoice(referredBill({ payer: HMO }))
    save(sheet)
    await waitFor(() => expect(within(sheet).getByLabelText('HMO reference').getAttribute('aria-invalid')).toBe('true'))
    save(sheet)
    expect(await within(sheet).findByText('This isn’t set up for your facility, so nothing was saved. Contact support.')).toBeTruthy()
  })

  it('a lost answer is looked for on the bill: found there, it is said as saved', async () => {
    commerceApi.setPayer = async () => { commerceApi.bill = async () => ok(referredBill({ payer: CLINIC, version: 6 })); return lost() }
    const sheet = await openChoice(referredBill())
    fireEvent.click(within(sheet).getByLabelText('The facility that referred the test'))
    save(sheet)
    expect(await screen.findByText('Who pays is saved')).toBeTruthy()
    expect(screen.getByText('The answer was lost on the way, but it was saved. Don’t do it again.')).toBeTruthy()
  })

  it('not found there, or an HMO whose reference the bill no longer shows: not known, and the same request again', async () => {
    const setPayer = vi.fn(async (..._args: unknown[]) => { commerceApi.bill = async () => ok(referredBill({ version: 6, payer: { ...HMO, hmo: { ...HMO.hmo!, reference: null } } })); return lost() })
    commerceApi.setPayer = setPayer
    const sheet = await openChoice(referredBill({ payer: HMO }))
    save(sheet)
    expect(await within(sheet).findByText('Not on the bill yet')).toBeTruthy()
    expect(sheet.textContent).not.toContain('Not saved')
    save(sheet)
    await waitFor(() => expect(setPayer).toHaveBeenCalledTimes(2))
    expect(setPayer.mock.calls[1]).toEqual(setPayer.mock.calls[0])
  })
})

describe('after the referred test is off the bill', () => {
  it('warns while the facility is still the payer and something is left', async () => {
    const drawer = await openBill(testOff({ payer: CLINIC }))
    expect(within(drawer).getByText(LEFT)).toBeTruthy()
    expect(drawer.textContent).not.toContain('Don’t ask the patient')
  })

  it.each([
    ['the test is still on it', referredBill({ payer: CLINIC })],
    ['nothing is left', testOff({ payer: CLINIC, lines: [{ ...TEST, cancelled: true }] })],
    ['another payer is named', testOff({ payer: PATIENT })],
    ['another lab test is left, which may be the referred one', testOff({ payer: CLINIC, lines: [{ ...TEST, cancelled: true }, { ...TEST, id: 'line-2', workItemId: 'lab-work-2' }] })],
  ])('says nothing where %s', async (_when, bill) => {
    const drawer = await openBill(bill)
    expect(drawer.textContent).not.toContain('is still named as the payer')
  })
})

describe('Take payment', () => {
  const open = (bill: Bill) => { commerceApi.bill = async () => ok(bill); renderDept(<TakePayment open bill={bill} onClose={() => {}} />); return screen.findByRole('dialog') }

  it('says to choose who pays first, just above the button, with the way to do it', async () => {
    const setPayer = vi.fn(async () => { commerceApi.bill = async () => ok(referredBill({ payer: CLINIC, version: 6 })); return ok(referredBill({ payer: CLINIC, version: 6 })) })
    commerceApi.setPayer = setPayer
    const drawer = await open(referredBill())
    const words = await within(drawer).findByText(FIRST)
    const take = within(drawer).getByRole('button', { name: /^Take payment/ })
    expect(words.closest('.sm\\:basis-full')!.parentElement).toBe(take.parentElement)
    expect(words.compareDocumentPosition(take) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Choose who pays' }))
    const sheet = await screen.findByRole('dialog', { name: 'Who pays this bill?' })
    fireEvent.click(within(sheet).getByLabelText('The facility that referred the test'))
    save(sheet)
    expect(await screen.findByText('Example Clinic pays this bill. Don’t ask the patient for this money.')).toBeTruthy()
    expect(screen.queryByText(FIRST)).toBeNull()
  })

  it.each([
    ['no referred test', unpaidBill({ payer: PATIENT, referral: null })],
    ['the test off it', testOff()],
    ['a payment on it', referredBill({ status: 'part_paid', payments: billOf().payments, paidKobo: 300000, dueKobo: 650000 })],
    ['a payer chosen', referredBill({ payer: CLINIC })],
    ['an older server', unpaidBill()],
  ])('does not say so on a bill with %s', async (_what, bill) => {
    const drawer = await open(bill)
    await within(drawer).findByRole('button', { name: /^Take payment/ })
    expect(screen.queryByText(FIRST)).toBeNull()
  })

  it('asks for no patient’s name in the transfer reference and paper receipt number of a referred test, and only there', async () => {
    const drawer = await open(referredBill())
    expect((await within(drawer).findByText(/paper receipt book/)).textContent).toContain(NO_NAME)
    fireEvent.click(within(drawer).getByRole('radio', { name: /^Transfer/ }))
    expect(within(drawer).getByText(/From the bank alert/).textContent).toContain(NO_NAME)
    document.body.innerHTML = ''
    const other = await open(unpaidBill({ payer: PATIENT, referral: null }))
    await within(other).findByText(/paper receipt book/)
    fireEvent.click(within(other).getByRole('radio', { name: /^Transfer/ }))
    expect(other.textContent).not.toContain(NO_NAME)
  })

  it('never says that the patient pays the rest of a bill somebody else pays', async () => {
    const drawer = await open(referredBill({ payer: HMO }))
    fireEvent.click(await within(drawer).findByRole('radio', { name: /^HMO/ }))
    expect(drawer.textContent).toContain('Less leaves the rest to pay.')
    expect(drawer.textContent).not.toContain('for the patient to pay')
  })
})

it('the counter sends nobody to ask the patient for what somebody else pays', async () => {
  const bill = referredBill({ payer: CLINIC })
  commerceApi.bill = async () => ok(bill)
  const step = (is: Bill) => renderDept(<PaymentStep facilityId={DEMO_HOSPITAL_ID} settings={settingsOf()} permissions={CASHIER} subject={null} verb="dispense" headingId="h"
    summary={{ billId: is.id, status: is.status, dueKobo: is.dueKobo }} onCleared={() => {}} />)
  step(bill)
  expect(await screen.findByText('Example Clinic pays this bill. Don’t ask the patient for this money. Give the cashier this bill number. Then check again.')).toBeTruthy()
  expect(document.body.textContent).not.toContain('Ask the patient to pay')
})

it('the receipt names who pays only where it is not the patient', () => {
  renderDept(<Receipt bill={referredBill({ payer: CLINIC })} />)
  expect(screen.getByText('Who pays').nextElementSibling!.textContent).toBe('Example Clinic')
  document.body.innerHTML = ''
  renderDept(<Receipt bill={referredBill()} />)
  expect(screen.queryByText('Who pays')).toBeNull()
})

describe('Outstanding, by who pays', () => {
  const DAY = 86_400_000
  const owed = (number: string, dueKobo: number, payer?: BillPayer, days = 4) => ({ billId: `id-${number}`, number, createdAt: new Date(Date.now() - days * DAY).toISOString(), dueKobo, deferred: false,
    ...(payer ? { payer, patientWithheld: false } : {}) })
  const ada = { patientId: 'p-1', displayName: 'Ada Test', healthIdLast4: '7Q2K' }
  async function show(...pages: { items: unknown[]; totalDueKobo: number }[]) {
    as(OFFICER)
    commerceApi.bills = async () => ok({ items: [], nextPage: null })
    commerceApi.hmoReceivables = async () => ok({ items: [] })
    commerceApi.outstanding = async (...args: never[]) => {
      const { page = 1 } = (args[1] ?? {}) as { page?: number }
      return ok({ ...pages[page - 1]!, nextPage: page < pages.length ? page + 1 : null })
    }
    renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Outstanding balances' }))
    await waitFor(() => expect(screen.getAllByRole('table').length).toBeGreaterThan(0))
  }
  const rowOf = (name: string) => screen.getByText(name).closest('tr')!

  it('lists as the patient’s only what the patient pays, the rest under the facility or HMO, and says what the total counts', async () => {
    await show({ totalDueKobo: 1000000, items: [
      { patient: ada, bills: [owed('B-1', 100000, PATIENT, 2), owed('B-2', 200000, CLINIC, 9), owed('B-3', 300000, HMO)], dueKobo: 600000, oldestDays: 9 },
      { patient: { patientId: 'p-2', displayName: 'Chidi Test' }, bills: [owed('B-4', 150000, CLINIC, 5)], dueKobo: 150000, oldestDays: 5 },
      { patient: null, bills: [owed('B-5', 250000, PATIENT)], dueKobo: 250000, oldestDays: 4 }] })
    expect(rowOf('Ada Test').textContent).toContain('B-1')
    expect(rowOf('Ada Test').textContent).not.toMatch(/B-2|B-3/)
    expect(rowOf('Ada Test').textContent).toContain('2 days₦1,000.00')
    // Nothing on his bills is his to pay: he is not on the page at all.
    expect(screen.queryByText('Chidi Test')).toBeNull()
    expect(rowOf('Example Clinic').textContent).toContain('B-2, B-4')
    expect(rowOf('Example Clinic').textContent).toContain('9 days₦3,500.00')
    expect(rowOf('Demo HMO').textContent).toContain('₦3,000.00')
    expect(rowOf('Counter sales and closed referrals').textContent).toContain('B-5')
    expect((await screen.findByText(/^Still owed on all open bills, whoever pays:/)).textContent).toBe('Still owed on all open bills, whoever pays: ₦10,000.00. HMO cover is not counted.')
    expect(screen.queryByText(/Total still owed/)).toBeNull()
  })

  it('stays as it was where the answer doesn’t say who pays, and leaves out a patient paid meanwhile', async () => {
    await show({ totalDueKobo: 350000, items: [
      { patient: ada, bills: [owed('B-1', 100000)], dueKobo: 100000, oldestDays: 2 },
      { patient: { patientId: 'p-2', displayName: 'Chidi Test' }, bills: null, dueKobo: null, oldestDays: null },
      { patient: null, bills: [owed('B-5', 250000)], dueKobo: 250000, oldestDays: 4 }] })
    expect((await screen.findByText(/^Total still owed:/)).textContent).toBe('Total still owed: ₦3,500.00')
    expect(rowOf('Counter sales')).toBeTruthy()
    expect(screen.queryByText('Chidi Test')).toBeNull()
    expect(document.body.textContent).not.toMatch(/closed referrals|whoever pays|Facilities and HMOs/)
  })

  it('draws the first bills of a very long row, and more when asked', async () => {
    const many = Array.from({ length: 3000 }, (_, at) => owed(`B-${10000 + at}`, 1000, PATIENT))
    await show({ totalDueKobo: 3000000, items: [{ patient: null, bills: many, dueKobo: 3000000, oldestDays: 4 }] })
    const row = rowOf('Counter sales and closed referrals')
    expect(row.textContent!.match(/B-\d+/g)).toHaveLength(10)
    expect(row.textContent).toContain('2,990 more')
    expect(row.textContent).toContain('₦30,000.00')
    fireEvent.click(within(row).getByRole('button', { name: /^Show more bills/ }))
    expect(rowOf('Counter sales and closed referrals').textContent!.match(/B-\d+/g)).toHaveLength(110)
  })

  it('adds up a facility over the pages, and says while more are to be read', async () => {
    await show({ totalDueKobo: 500000, items: [{ patient: ada, bills: [owed('B-1', 200000, CLINIC)], dueKobo: 200000, oldestDays: 4 }] },
      { totalDueKobo: 500000, items: [{ patient: { patientId: 'p-2', displayName: 'Chidi Test' }, bills: [owed('B-2', 300000, CLINIC)], dueKobo: 300000, oldestDays: 4 }] })
    expect(rowOf('Example Clinic').textContent).toContain('₦2,000.00')
    expect(screen.getByText(/^This counts only the bills read so far/)).toBeTruthy()
    expect(screen.getByText('No patient owes on the bills read so far. Choose Show more to read the rest.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(rowOf('Example Clinic').textContent).toContain('₦5,000.00'))
    expect(screen.queryByText(/^This counts only/)).toBeNull()
    expect(await screen.findByText('No patient owes anything')).toBeTruthy()
  })
})

import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Payments } from '../../../../ehr-blue/departments/commerce/Payments'
import { Receipt } from '../../../../ehr-blue/departments/commerce/Receipt'
import { TakePayment } from '../../../../ehr-blue/departments/commerce/TakePayment'
import { PaymentStep } from '../../../../ehr-blue/departments/pharmacy/pointOfCare'
import type { Bill, BillLine, BillPayer } from '../../../../ehr-blue/departments/commerce/api'
import { forgetPayerUnsure, holdPayerUnsure } from '../../../../ehr-blue/departments/commerce/payerUnsure'
import { DEMO_HOSPITAL_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, HMO_ID, off, ok, refused, settingsOf, unpaidBill } from './billingFixtures'
import { HMO_WHOLE_BILL } from '../../../../ehr-blue/departments/commerce/payer'

/**
 * Who pays a bill (hid-system 0185 and 0186): named and chosen on the bill, said where money is asked for, and apart on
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

const mixed = (patch: Partial<Bill> = {}) => testOff({ lines: [{ ...TEST, cancelled: true }, { ...TEST, id: 'line-2', name: 'Blood sugar', workItemId: 'lab-work-2' }], ...patch })

const FIRST = 'Choose who pays for the referred test before you take the first payment. After that, the referring facility can’t be chosen on this bill.'
const LEFT = 'The referred test is off this bill. Example Clinic is still named as the payer. Check who pays for the rest.'
/** Some lab tests were taken off and others not: the answer doesn't say which was the referred one. */
const MIXED_FIRST = 'A lab test was taken off this bill. If a referred test is still on it, choose who pays before you take the first payment. After that, the referring facility can’t be chosen on this bill.'
const MIXED_LEFT = 'A lab test was taken off this bill. Example Clinic is named as the payer. Check who pays for the rest.'
const CLINIC_PAYS = 'Example Clinic pays this bill. Don’t ask the patient for this money.'
const UNSURE = 'We don’t know yet who pays this bill'
const NO_NAME = 'Don’t write the patient’s name here.'
const lost = () => refused('NETWORK_ERROR', 'Couldn’t reach Health ID. Check the connection and try again.', 0)

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  forgetPayerUnsure()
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
    // An HMO that pays a part is not the payer: said as soon as it is chosen, and not before.
    expect(within(sheet).queryByText(HMO_WHOLE_BILL)).toBeNull()
    fireEvent.click(within(sheet).getByLabelText('An HMO'))
    expect(within(sheet).getByText(HMO_WHOLE_BILL)).toBeTruthy()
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
    const reference = within(sheet).getByLabelText('Member number or approval code')
    for (const typed of ['', 'A-1', '- / -']) {
      fireEvent.change(reference, { target: { value: typed } })
      save(sheet)
      expect(within(sheet).getByText('Type the member number as on the card, or the approval code. It needs at least three letters or digits.')).toBeTruthy()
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

  it.each(['PAYER_NOT_REFERRED', 'BILLING_NOT_ALLOWED'])('%s: says so, saves nothing and closes nothing', async code => {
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
    await waitFor(() => expect(within(sheet).getByLabelText('Member number or approval code').getAttribute('aria-invalid')).toBe('true'))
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
  it.each(['PAYER_LOCKED', 'BILL_VOID'])('%s: nothing more can be chosen, so only Close is left', async code => {
    const { BILLING_WORDS } = await import('../../../../ehr-blue/departments/commerce/api')
    const setPayer = vi.fn(async () => refused(code, BILLING_WORDS[code]!))
    commerceApi.setPayer = setPayer
    const sheet = await openChoice(referredBill())
    fireEvent.click(within(sheet).getByLabelText('The facility that referred the test'))
    save(sheet)
    const said = await screen.findByText(BILLING_WORDS[code]!)
    const closed = said.closest('[role="dialog"]') as HTMLElement
    expect(within(closed).queryByRole('radio')).toBeNull()
    expect(within(closed).queryByRole('button', { name: 'Save who pays' })).toBeNull()
    expect(closed.contains(document.activeElement)).toBe(true)
    fireEvent.click(within(closed).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(screen.queryByText(BILLING_WORDS[code]!)).toBeNull()
    expect(setPayer).toHaveBeenCalledTimes(1)
  })

  it('HMO_NOT_FOUND: the HMOs are read again, so the one switched off is not offered again', async () => {
    const { BILLING_WORDS } = await import('../../../../ehr-blue/departments/commerce/api')
    commerceApi.setPayer = async () => {
      commerceApi.paymentSettings = async () => ok(settingsOf({ hmos: [{ id: HMO_ID, name: 'Demo HMO', active: false }, { id: 'hmo-2', name: 'Second HMO', active: true }] }))
      return refused('HMO_NOT_FOUND', BILLING_WORDS.HMO_NOT_FOUND!, 404)
    }
    const sheet = await openChoice(referredBill({ payer: HMO }))
    save(sheet)
    expect(await within(sheet).findByText(BILLING_WORDS.HMO_NOT_FOUND!)).toBeTruthy()
    await waitFor(() => expect(within(sheet).getAllByRole('option').map(option => option.textContent)).toEqual(['Choose the HMO', 'Second HMO']))
  })

  it('a lost answer the bill couldn’t be read after: the page doesn’t know who pays until it is read, also with the sheet closed', async () => {
    const read = vi.fn(async () => lost() as unknown)
    commerceApi.setPayer = async () => { commerceApi.bill = read; return lost() }
    const sheet = await openChoice(referredBill())
    fireEvent.click(within(sheet).getByLabelText('The facility that referred the test'))
    save(sheet)
    await within(sheet).findByText('We don’t know yet if this was saved')
    const reads = read.mock.calls.length
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    // Read again as the sheet closes.
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(reads))
    const drawer = screen.getByRole('dialog')
    expect(await within(drawer).findByText(UNSURE)).toBeTruthy()
    expect(whoPays(drawer).textContent).not.toContain('The patient')
    expect(within(drawer).queryByRole('button', { name: 'Change who pays' })).toBeNull()
    expect(drawer.contains(document.activeElement)).toBe(true)
    read.mockResolvedValue(ok(referredBill({ payer: CLINIC, version: 6 })))
    fireEvent.click(within(drawer).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(whoPays(drawer).textContent).toContain('Example Clinic'))
    expect(drawer.textContent).not.toContain(UNSURE)
    expect(drawer.contains(document.activeElement)).toBe(true)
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

describe('a bill with one lab test off and another on it, which may be the referred one', () => {
  it('asks to check who pays, and doesn’t say that the patient owes nothing', async () => {
    const drawer = await openBill(mixed({ payer: CLINIC }))
    expect(within(drawer).getByText(MIXED_LEFT)).toBeTruthy()
    expect(drawer.textContent).not.toContain('Don’t ask the patient')
    cleanup()
    commerceApi.bill = async () => ok(mixed({ payer: CLINIC }))
    renderDept(<TakePayment open bill={mixed({ payer: CLINIC })} onClose={() => {}} />)
    expect(await screen.findByText(MIXED_LEFT)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Don’t ask the patient')
  })

  it('doesn’t say as a fact that a referred test is on it, before the first payment', async () => {
    commerceApi.bill = async () => ok(mixed())
    renderDept(<TakePayment open bill={mixed()} onClose={() => {}} />)
    expect(await screen.findByText(MIXED_FIRST)).toBeTruthy()
    expect(screen.queryByText(FIRST)).toBeNull()
    expect(screen.getByRole('button', { name: 'Choose who pays' })).toBeTruthy()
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
    // In the same place, so it is seen however far the form is scrolled, and it can be changed again from there.
    const now = await screen.findByText(CLINIC_PAYS)
    expect(now.closest('.sm\\:basis-full')!.parentElement).toBe(within(drawer).getByRole('button', { name: /^Take payment/ }).parentElement)
    expect(screen.queryByText(FIRST)).toBeNull()
    expect(within(drawer).getByRole('button', { name: 'Change who pays' })).toBeTruthy()
  })

  it('keeps the keyboard in the drawer after who pays was chosen, also where the answer was lost', async () => {
    for (const answer of [() => ok(referredBill({ payer: CLINIC, version: 6 })), lost]) {
      commerceApi.setPayer = async () => { commerceApi.bill = async () => ok(referredBill({ payer: CLINIC, version: 6 })); return answer() }
      const drawer = await open(referredBill())
      const choose = await within(drawer).findByRole('button', { name: 'Choose who pays' })
      choose.focus(); fireEvent.click(choose)
      const sheet = await screen.findByRole('dialog', { name: 'Who pays this bill?' })
      fireEvent.click(within(sheet).getByLabelText('The facility that referred the test'))
      save(sheet)
      expect(await screen.findByText(CLINIC_PAYS)).toBeTruthy()
      expect(drawer.contains(document.activeElement)).toBe(true)
      expect(document.activeElement!.textContent).toBe('Change who pays')
      cleanup()
    }
  })

  it('takes no money while nobody knows who pays: the bill is read first', async () => {
    commerceApi.setPayer = async () => { commerceApi.bill = async () => lost(); return lost() }
    const drawer = await open(referredBill())
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Choose who pays' }))
    const sheet = await screen.findByRole('dialog', { name: 'Who pays this bill?' })
    fireEvent.click(within(sheet).getByLabelText('The facility that referred the test'))
    save(sheet)
    await within(sheet).findByText('We don’t know yet if this was saved')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    expect(await within(drawer).findByText(UNSURE)).toBeTruthy()
    expect(within(drawer).queryByRole('button', { name: /^Take payment/ })).toBeNull()
    expect(drawer.contains(document.activeElement)).toBe(true)
    await act(async () => {})
    // Closed and opened again, it is still not known.
    cleanup()
    renderDept(<TakePayment open bill={referredBill()} onClose={() => {}} />)
    const again = await screen.findByRole('dialog')
    expect(await within(again).findByText(UNSURE)).toBeTruthy()
    await act(async () => {})
    commerceApi.bill = async () => ok(referredBill({ payer: CLINIC, version: 6 }))
    fireEvent.click(within(again).getByRole('button', { name: 'Check the bill again' }))
    expect(await within(again).findByText(CLINIC_PAYS)).toBeTruthy()
    expect(within(again).getByRole('button', { name: /^Take payment/ })).toBeTruthy()
  })

  it('refused because somebody else is to pay it now: says that, not only that the bill changed', async () => {
    const drawer = await open(referredBill())
    commerceApi.recordPayment = async () => { commerceApi.bill = async () => ok(referredBill({ payer: CLINIC, version: 6 })); return refused('PRECONDITION_FAILED', 'Someone else changed this.', 412) }
    fireEvent.click(await within(drawer).findByRole('button', { name: /^Take payment/ }))
    expect(await within(drawer).findByText('Who pays this bill changed meanwhile. It has been read again: check who pays and what is due, then take the payment.')).toBeTruthy()
    expect(within(drawer).getByText(CLINIC_PAYS)).toBeTruthy()
  })

  it('speaks of the payer, not the patient, where somebody else pays, and starts from the bill’s HMO', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ hmos: [{ id: 'hmo-1', name: 'First HMO', active: true }, { id: HMO_ID, name: 'Demo HMO', active: true }] }))
    const drawer = await open(referredBill({ payer: HMO }))
    expect(await within(drawer).findByText('What was handed over, to work out the change.')).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('radio', { name: /^Transfer/ }))
    expect(within(drawer).getByText('From the bank alert or the payer’s banking app.')).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: /^Take payment/ }))
    expect(within(drawer).getByText('Type the transfer reference from the bank alert or the payer’s phone (4 to 60 characters).')).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('radio', { name: /^HMO/ }))
    expect((within(drawer).getByLabelText('HMO') as HTMLSelectElement).value).toBe(HMO_ID)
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
    const reads = (box: HTMLElement) => (box.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent).join(' ')
    expect(reads(await within(drawer).findByLabelText(/^Paper receipt number/))).toBe(`${NO_NAME} Only for a payment written in the paper receipt book while Health ID was down.`)
    fireEvent.click(within(drawer).getByRole('radio', { name: /^Transfer/ }))
    expect(reads(within(drawer).getByLabelText('Transfer reference'))).toBe(`${NO_NAME} From the bank alert or the patient’s banking app.`)
    // Also beside what is wrong with it: the box is typed in again then.
    fireEvent.click(within(drawer).getByRole('button', { name: /^Take payment/ }))
    expect(reads(within(drawer).getByLabelText('Transfer reference'))).toBe(`${NO_NAME} Type the transfer reference from the bank alert or the patient’s phone (4 to 60 characters).`)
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
  expect(document.body.textContent!.match(/pays this bill/g)).toHaveLength(1)
})

describe('the counter that takes the payment itself', () => {
  const at = async (payer?: BillPayer, wherePaid: 'counter' | 'cashier' = 'counter') => {
    const bill = referredBill({ payer: payer ?? PATIENT })
    commerceApi.bill = async () => ok(bill)
    renderDept(<PaymentStep facilityId={DEMO_HOSPITAL_ID} settings={settingsOf({ wherePaid })} permissions={[...CASHIER, 'billing.bill.defer']} subject={null} verb="dispense" headingId="h"
      summary={{ billId: bill.id, status: bill.status, dueKobo: bill.dueKobo }} onCleared={() => {}} />)
    await screen.findByText(new RegExp(`^Bill ${bill.number}`))
  }
  it('names who pays beside the amount, before Take payment is pressed', async () => {
    await at(HMO)
    expect(screen.queryByText(/^(Or s|S)end to cashier$/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Take payment' })).toBeTruthy()
    expect(screen.getByText('Demo HMO pays this bill. Don’t ask the patient for this money.')).toBeTruthy()
  })
  it('names nobody while the last choice of who pays was never answered, until the bill is read again', async () => {
    const UNKNOWN = 'We don’t know yet who pays this bill. Don’t take any money before you check the bill.'
    await at(HMO)
    act(() => holdPayerUnsure(DEMO_HOSPITAL_ID, unpaidBill().id))
    expect(screen.getByText(UNKNOWN)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Demo HMO')
    document.body.innerHTML = ''
    await at(HMO, 'cashier')
    act(() => holdPayerUnsure(DEMO_HOSPITAL_ID, unpaidBill().id))
    expect(screen.getByText(UNKNOWN)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Demo HMO|Ask the patient/)
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText(/^Demo HMO pays this bill\. Don’t ask the patient for this money\./)).toBeTruthy()
  })
  it('says nothing of it where the patient pays', async () => {
    await at()
    expect(document.body.textContent).not.toMatch(/pays this bill/)
  })
  it.each([['another payer', HMO, 'The bill stays open and shows under Bill follows until it is paid.'], ['the patient', PATIENT, 'The bill stays on the patient’s account and shows under Bill follows until it is paid.']] as const)(
    'a bill that follows is on the patient’s account only where they pay it: %s', async (_who, payer, words) => {
      await at(payer)
      fireEvent.click(screen.getByRole('button', { name: 'Bill follows' }))
      expect((await screen.findByRole('dialog')).textContent).toContain(words)
    })
})

describe('what a closed referral’s bill can’t have back', () => {
  const ONCE = 'A cancelled bill can’t be opened again. The referral has closed, so the referred test can’t be put on another bill.', LINE = 'If this is the referred test, it can’t be put on a bill again: its referral has closed.'
  const sheetOf = async (bill: Bill, name: string) => {
    as(OFFICER)
    const drawer = await openBill(bill)
    fireEvent.click(within(drawer).getByRole('button', { name }))
    return (await waitFor(() => { const open = screen.getAllByRole('dialog'); expect(open.length).toBe(2); return open.at(-1)! })).textContent
  }
  it('is said before the bill is cancelled, and only of such a bill', async () => {
    expect(await sheetOf(referredBill({ referral: { open: false, patientWithheld: true } }), 'Cancel bill')).toContain(ONCE)
    document.body.innerHTML = ''
    expect(await sheetOf(referredBill(), 'Cancel bill')).not.toContain('referral has closed')
    document.body.innerHTML = ''
    // The referred test is off it already: what is left can be billed again.
    expect(await sheetOf(testOff({ referral: { open: false, patientWithheld: true } }), 'Cancel bill')).not.toContain('referral has closed')
    document.body.innerHTML = ''
    expect(await sheetOf(unpaidBill(), 'Cancel bill')).not.toContain('referral has closed')
  })
  it('is said before a lab test comes off it, and of nothing else on it', async () => {
    const closed = { open: false, patientWithheld: true }
    expect(await sheetOf(referredBill({ referral: closed }), 'Cancel line: Full blood count')).toContain(LINE)
    for (const [bill, name] of [[referredBill({ referral: closed }), 'Cancel line: Consultation'], [referredBill(), 'Cancel line: Full blood count']] as const) {
      document.body.innerHTML = ''
      expect(await sheetOf(bill, name)).toContain('Add the item again if it was right.')
    }
  })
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
  async function show(...pages: ({ items: unknown[]; totalDueKobo: number } | 'fails' | 'waits')[]) {
    as(OFFICER)
    commerceApi.bills = async () => ok({ items: [], nextPage: null })
    commerceApi.hmoReceivables = async () => ok({ items: [] })
    commerceApi.outstanding = async (...args: never[]) => {
      const { page = 1 } = (args[1] ?? {}) as { page?: number }
      const now = pages[page - 1]!
      if (now === 'waits') return new Promise(() => {})
      return now === 'fails' ? lost() : ok({ ...now, nextPage: page < pages.length ? page + 1 : null })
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
    expect(rowOf('Counter sales').textContent).toContain('B-5')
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
    expect(document.body.textContent).not.toMatch(/closed referral|whoever pays|Facilities and HMOs/i)
  })

  it('draws the bills without a patient of two pages apart where an older server sends them on both', async () => {
    const warned = vi.spyOn(console, 'error').mockImplementation(() => {})
    await show({ totalDueKobo: 300000, items: [{ patient: null, bills: [owed('B-5', 250000)], dueKobo: 250000, oldestDays: 4 }] },
      { totalDueKobo: 300000, items: [{ patient: null, bills: [owed('B-6', 50000)], dueKobo: 50000, oldestDays: 2 }] })
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(screen.getAllByText('Counter sales')).toHaveLength(2))
    expect(warned.mock.calls.filter(call => /same key/.test(String(call[0])))).toEqual([])
  })

  const CANCEL = 'Counter sales here can include refunded ones. Don’t ask for that money again: open the bill in Bills and choose Cancel bill.'
  const CLOSED = 'Closed referrals: the patient isn’t named here any more, but this money can still be owed. Don’t cancel a bill because it has no name: its test can’t be billed again. Find it in Bills by its number, under To pay or Bill follows.'
  const withheld = (...bill: Parameters<typeof owed>) => ({ ...owed(...bill), patientWithheld: true })

  it('tells the bills of closed referrals from counter sales, each with its own sum, age and sentence', async () => {
    await show({ totalDueKobo: 1000000, items: [{ patient: null, dueKobo: 1000000, oldestDays: 9,
      bills: [withheld('B-1', 300000, PATIENT, 9), owed('B-2', 200000, PATIENT, 7), withheld('B-3', 400000, PATIENT, 2), withheld('B-4', 100000, CLINIC, 1)] }] })
    expect(rowOf('Closed referrals').textContent).toContain('B-1, B-3')
    expect(rowOf('Closed referrals').textContent).toContain('9 days₦7,000.00')
    expect(rowOf('Counter sales').textContent).toContain('B-2')
    expect(rowOf('Counter sales').textContent).toContain('7 days₦2,000.00')
    expect(rowOf('Counter sales').textContent).not.toMatch(/B-[134]/)
    expect(rowOf('Example Clinic').textContent).toContain('B-4')
    expect([screen.getByText(CANCEL), screen.getByText(CLOSED)]).toHaveLength(2)
  })

  it.each([['says who pays', PATIENT], ['doesn’t', undefined]] as const)('never says to cancel where only closed referrals name no patient (the answer %s)', async (_what, payer) => {
    await show({ totalDueKobo: 400000, items: [
      { patient: ada, bills: [owed('B-1', 100000, payer)], dueKobo: 100000, oldestDays: 2 },
      { patient: null, bills: [withheld('B-2', 300000, payer)], dueKobo: 300000, oldestDays: 4 }] })
    expect(rowOf('Closed referrals').textContent).toContain('4 days₦3,000.00')
    expect(screen.getByText(CLOSED)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Counter sales|Cancel bill/)
  })

  it('says nothing of closed referrals where there are none', async () => {
    await show({ totalDueKobo: 300000, items: [{ patient: null, bills: [owed('B-2', 300000, PATIENT)], dueKobo: 300000, oldestDays: 4 }] })
    expect(screen.getByText(CANCEL)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/closed referral/i)
  })

  it('draws the first bills of a very long row, and more when asked', async () => {
    const many = Array.from({ length: 3000 }, (_, at) => owed(`B-${10000 + at}`, 1000, PATIENT))
    await show({ totalDueKobo: 3000000, items: [{ patient: null, bills: many, dueKobo: 3000000, oldestDays: 4 }] })
    const row = rowOf('Counter sales')
    expect(row.textContent!.match(/B-\d+/g)).toHaveLength(10)
    expect(row.textContent).toContain('2,990 more')
    expect(row.textContent).toContain('₦30,000.00')
    fireEvent.click(within(row).getByRole('button', { name: /^Show more bills/ }))
    expect(rowOf('Counter sales').textContent!.match(/B-\d+/g)).toHaveLength(100)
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

  it.each([['waits', 'The rest is being read.'], ['fails', 'Choose Try again to read the rest.']] as const)('goes on saying what is not counted while the next page %s', async (next, rest) => {
    await show({ totalDueKobo: 500000, items: [{ patient: ada, bills: [owed('B-1', 200000, CLINIC)], dueKobo: 200000, oldestDays: 4 }] }, next)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(await screen.findByText(`No patient owes on the bills read so far. ${rest}`)).toBeTruthy()
    expect(screen.getByText(`This counts only the bills read so far. ${rest.replace('Try again', 'Try again under Patients who owe')}`)).toBeTruthy()
    if (next === 'fails') expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('a first page with only patients paid meanwhile doesn’t say that nobody owes, and the rest can be read', async () => {
    as(OFFICER)
    commerceApi.bills = async () => ok({ items: [], nextPage: null })
    commerceApi.hmoReceivables = async () => ok({ items: [] })
    commerceApi.outstanding = async (...args: never[]) => (args[1] as unknown as { page: number }).page === 1
      ? ok({ items: [{ patient: ada, bills: null, dueKobo: null, oldestDays: null }], totalDueKobo: 500000, nextPage: 2 })
      : ok({ items: [{ patient: { patientId: 'p-2', displayName: 'Chidi Test' }, bills: [owed('B-2', 500000, PATIENT)], dueKobo: 500000, oldestDays: 4 }], totalDueKobo: 500000, nextPage: null })
    renderDept(<Payments />)
    fireEvent.click(await screen.findByRole('radio', { name: 'Outstanding balances' }))
    expect(await screen.findByText('No patient owes on the bills read so far. Choose Show more to read the rest.')).toBeTruthy()
    expect(screen.queryByText('Nobody owes anything')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(await screen.findByText('Chidi Test')).toBeTruthy()
  })

  it('counts a patient or a bill met again on a later page once, as it was read last', async () => {
    await show({ totalDueKobo: 600000, items: [{ patient: ada, bills: [owed('B-1', 200000, CLINIC), owed('B-3', 100000, PATIENT)], dueKobo: 300000, oldestDays: 4 }] },
      { totalDueKobo: 550000, items: [{ patient: ada, bills: [owed('B-1', 200000, CLINIC), owed('B-3', 50000, PATIENT)], dueKobo: 250000, oldestDays: 4 },
        { patient: { patientId: 'p-2', displayName: 'Chidi Test' }, bills: [owed('B-2', 300000, CLINIC)], dueKobo: 300000, oldestDays: 4 }] })
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(rowOf('Example Clinic').textContent).toContain('B-2'))
    expect(rowOf('Example Clinic').textContent).toContain('₦5,000.00')
    expect(rowOf('Example Clinic').textContent!.match(/B-1/g)).toHaveLength(1)
    expect(screen.getAllByText('Ada Test')).toHaveLength(1)
    expect(rowOf('Ada Test').textContent).toContain('₦500.00')
  })

  it('takes the bills without a patient from the page read last, each row once, and leaves their open list open', async () => {
    const sales = Array.from({ length: 20 }, (_, at) => owed(`B-${100 + at}`, 1000, PATIENT))
    await show({ totalDueKobo: 420000, items: [{ patient: null, bills: [withheld('B-1', 300000, PATIENT, 9), withheld('B-2', 100000, PATIENT, 5), ...sales], dueKobo: 420000, oldestDays: 9 }] },
      { totalDueKobo: 120000, items: [{ patient: ada, bills: [owed('B-9', 50000, PATIENT)], dueKobo: 50000, oldestDays: 4 }, { patient: null, bills: [withheld('B-2', 100000, PATIENT, 5), ...sales], dueKobo: 120000, oldestDays: 5 }] })
    fireEvent.click(within(rowOf('Counter sales')).getByRole('button', { name: /^Show more bills/ }))
    expect(rowOf('Counter sales').textContent).toContain('B-119')
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(rowOf('Ada Test')).toBeTruthy())
    // B-1 was paid meanwhile: the earlier page's answer still had it.
    expect(screen.getAllByText('Closed referrals')).toHaveLength(1)
    expect(rowOf('Closed referrals').textContent).toContain('5 days₦1,000.00')
    expect(document.body.textContent).not.toMatch(/B-1(?!\d)/)
    expect(rowOf('Counter sales').textContent).toContain('B-119')
  })

  it('leaves the keyboard on the bill numbers once the last of them are shown', async () => {
    await show({ totalDueKobo: 20000, items: [{ patient: null, bills: Array.from({ length: 20 }, (_, at) => owed(`B-${at}`, 1000, PATIENT)), dueKobo: 20000, oldestDays: 4 }] })
    const button = screen.getByRole('button', { name: /^Show more bills/ })
    button.focus(); fireEvent.click(button)
    expect(document.activeElement!.closest('tr')?.textContent).toContain('B-19')
  })
})

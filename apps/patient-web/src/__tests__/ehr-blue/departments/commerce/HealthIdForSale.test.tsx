import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
 * Registration ID (hid-system 0177). That person's Health ID goes on the sale or the request only once staff say it is theirs:
 * nothing takes it off again. One started there goes on it at once. Everyone here is made up: Bola Example is served, and
 * Ada Example's registration is opened.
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
  await screen.findByText('Health ID made for Ada Example')
}

/** Each place that form is, up to the form itself. */
const PLACES: ReadonlyArray<readonly [string, 'sale' | 'request', string, string, () => Promise<void>]> = [
  ['the sale just made (GiveHealthId)', 'sale', 'bill-of-bola', 'Bola Example · Bill B-000600', async () => {
    renderDept(<GiveHealthId idBase="sale" facilityId="facility-demo" bill={bolas} onAttached={vi.fn()} />)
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
    await screen.findByLabelText(/^First name/)
    for (const [label, value] of [[/^First name/, 'Bola'], [/^Last name/, 'Example'], [/^Date of birth/, '1990-01-02'], [/^NIN/, '00000000000'], [/^Email/, 'bola@example.test'],
      [/^Phone/, '0803 123 4567'], [/^Address/, '3 Example Street'], [/^City or town/, 'Ikeja'], [/^State/, 'LA'], [/^Local government area/, 'Ikeja'],
      [/^Does the patient already have a Health ID/, 'no']] as const) type(label, value)
    fireEvent.click(screen.getByRole('checkbox', { name: 'They agree to get a Health ID' }))
    fireEvent.click(button('Create Health ID'))
    await waitFor(() => expect(attachPatient).toHaveBeenCalledTimes(1))
    expect(attachPatient.mock.calls[0]?.slice(1, 3)).toEqual([bill, 'HID-ZDEMAA'])
    expect(screen.queryByRole('heading', { name: /^Is this/ })).toBeNull()
  })
})

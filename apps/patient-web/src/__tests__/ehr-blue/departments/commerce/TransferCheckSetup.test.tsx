import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PaymentSetup } from '../../../../ehr-blue/departments/commerce/PaymentSetup'
import { PriceList } from '../../../../ehr-blue/departments/commerce/PriceList'
import { DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { ok, off, refused, settingsOf } from './billingFixtures'

/**
 * Payment setup says who can confirm transfers: by name where the facility's staff can be read and only one person can,
 * in general words otherwise. And the box the server refused is marked. Every person here is fictional.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
const staff = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/api', async importOriginal => ({ ...(await importOriginal<object>()), facilityStaffApi: staff }))
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))

const ADMIN = ['workforce.manage', 'billing.settings.manage', 'billing.catalogue.read', 'billing.catalogue.manage', 'billing.bill.read', 'billing.payment.confirm', 'billing.payment.record']
const member = (name: string, roles: string[], patch: object = {}) => ({ membershipId: name, version: 1, accountId: name, name, email: 'x@example.test', roles,
  isAdministrator: roles.includes('org_admin'), isSelf: false, joinedAt: null, licence: null, ...patch })
/** What a pharmacy or a lab may invite, and what a hospital may (hid-system staff-licence.ts). */
const roles = (...codes: string[]) => ({ inviteOptions: { roles: codes.map(code => ({ code, licenceBody: null })), attestation: null } })
const team = (...members: object[]) => ({ facility: { id: DEMO_PHARMACY_ID }, members, invitations: [], ...roles('pharmacist', 'receptionist', 'cashier') })
const GENERAL = /If only one person here can confirm, transfers they record themselves can’t be confirmed/

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  staff.read.mockReset().mockResolvedValue(team(member('Ade Owner', ['org_admin'], { isSelf: true }), member('Chi Officer', ['billing_officer'])))
  session.facility = fakeFacility(ADMIN, { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['org_admin'], selfService: { review: 'reviewed', organizationType: 'pharmacy' } })
  commerceApi.paymentSettings = async () => ok(settingsOf())
  commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
})

describe('who can confirm transfers, in Payment setup', () => {
  it('names the one person who can, and says their own transfers can’t be confirmed', async () => {
    staff.read.mockResolvedValue(team(member('Ade Owner', ['org_admin', 'pharmacist'], { isSelf: true }), member('Bisi Cashier', ['cashier'])))
    renderDept(<PaymentSetup />)
    const said = await screen.findByText(/Only you can confirm transfers here/)
    expect(said.closest('[role]')!.textContent).toContain('Transfers you record yourself can’t be confirmed')
    expect(screen.queryByText(GENERAL)).toBeNull()
  })

  it('names them when it is someone else', async () => {
    staff.read.mockResolvedValue(team(member('Ade Owner', ['org_admin']), member('Bisi Cashier', ['cashier'], { isSelf: true })))
    renderDept(<PaymentSetup />)
    expect((await screen.findByText(/Only Ade Owner can confirm transfers here/)).closest('[role]')!.textContent).toContain('Transfers Ade Owner records can’t be confirmed')
  })

  it('at a pharmacy, which can’t have a billing officer, never says to make one: a cashier records them, or Transfer goes off', async () => {
    staff.read.mockResolvedValue(team(member('Ade Owner', ['org_admin', 'pharmacist'], { isSelf: true })))
    renderDept(<PaymentSetup />)
    const said = (await screen.findByText(/Only you can confirm transfers here/)).closest('[role]')!.textContent
    expect(said).toContain('Let a cashier record transfers, so you can confirm them. If you work alone, switch Transfer off.')
    expect(said).toContain('You also can’t refund or cancel a payment you took yourself')
    expect(document.body.textContent).not.toMatch(/make .*billing officer/i)
  })

  it('at a hospital, which can, still says so', async () => {
    staff.read.mockResolvedValue({ ...team(member('Ade Owner', ['org_admin'], { isSelf: true })), ...roles('doctor', 'cashier', 'billing_officer') })
    renderDept(<PaymentSetup />)
    expect((await screen.findByText(/Only you can confirm transfers here/)).closest('[role]')!.textContent).toMatch(/Make another member of staff a billing officer/)
  })

  it('with transfers off, still says the same one person can’t refund what they took', async () => {
    staff.read.mockResolvedValue(team(member('Ade Owner', ['org_admin', 'pharmacist'], { isSelf: true })))
    renderDept(<PaymentSetup />)
    await screen.findByText(/Only you can confirm transfers here/)
    fireEvent.click(screen.getByRole('switch', { name: /^Transfer/ }))
    const said = (await screen.findByText(/Only you can refund payments here/)).closest('[role]')!.textContent
    expect(said).toContain('You can’t refund or cancel a payment you took yourself')
    expect(said).not.toContain('confirm')
  })

  it('says only how it works when two people can confirm', async () => {
    staff.read.mockResolvedValue(team(member('Ade Owner', ['org_admin'], { isSelf: true }), member('Chi Officer', ['billing_officer'])))
    renderDept(<PaymentSetup />)
    expect(await screen.findByText(/An administrator or a billing officer/)).toBeTruthy()
    await waitFor(() => expect(staff.read).toHaveBeenCalled())
    expect(screen.queryByText(/Only .* can confirm transfers here/)).toBeNull()
    expect(screen.queryByText(GENERAL)).toBeNull()
  })

  it('says it in general words where the staff can’t be read, and nothing where transfers are off', async () => {
    session.facility = fakeFacility(ADMIN, { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['org_admin'] })
    renderDept(<PaymentSetup />)
    expect((await screen.findByText(GENERAL)).textContent).not.toContain('make a second person a billing officer')
    expect(staff.read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('switch', { name: /^Transfer/ }))
    expect(screen.queryByText(GENERAL)).toBeNull()
  })
})

describe('the box the server names', () => {
  it('is marked in Payment setup, and boxes stop at the server’s limits', async () => {
    commerceApi.savePaymentSettings = async () => refused('VALIDATION_FAILED', 'x', 400, 'receiptFooter')
    renderDept(<PaymentSetup />)
    const footer = await screen.findByLabelText(/^Line at the foot/)
    expect(screen.getByLabelText(/^Bank/)).toHaveProperty('maxLength', 100)
    expect(screen.getByLabelText(/^Account name/)).toHaveProperty('maxLength', 100)
    expect(footer).toHaveProperty('maxLength', 300)
    fireEvent.click(screen.getByRole('button', { name: 'Save setup' }))
    await waitFor(() => expect(footer.getAttribute('aria-invalid')).toBe('true'))
  })

  it('is marked on the price list', async () => {
    commerceApi.createCatalogueItem = async () => refused('VALIDATION_FAILED', 'x', 400, 'strength')
    commerceApi.unpricedCodes = async () => off()
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add item' }))
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Fictional tablet' } })
    fireEvent.change(screen.getByLabelText('Cash price'), { target: { value: '100' } })
    const buttons = screen.getAllByRole('button', { name: 'Add item' })
    fireEvent.click(buttons.at(-1)!)
    await waitFor(() => expect(screen.getByLabelText(/^Strength/).getAttribute('aria-invalid')).toBe('true'))
    expect(screen.getByLabelText(/^Pack size/).getAttribute('aria-invalid')).toBe('true')
  })
})

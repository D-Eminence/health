import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EndOfDay } from '../../../../ehr-blue/departments/commerce/EndOfDay'
import { PaymentSetup } from '../../../../ehr-blue/departments/commerce/PaymentSetup'
import { PriceList } from '../../../../ehr-blue/departments/commerce/PriceList'
import { NewRequest } from '../../../../ehr-blue/departments/laboratory/NewRequest'
import { ReceiveStock } from '../../../../ehr-blue/departments/pharmacy/ReceiveStock'
import { StockPage } from '../../../../ehr-blue/departments/pharmacy/Stock'
import type { CatalogueItem, Shift } from '../../../../ehr-blue/departments/commerce/api'
import { DEMO_LABORATORY_ID, DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { ok, refused, settingsOf } from './billingFixtures'

/**
 * A save whose answer was lost, on every page that saves to billing, stock or the lab's counter: it is never called "not
 * saved", because nobody knows; it says how to go on, and the same press again is the same request. All fictional.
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
vi.mock('../../../../ehr-blue/frame/pageContext', () => ({ useBluePage: () => ({ rest: '' }) }))

const lost = () => refused('NETWORK_ERROR', 'Couldn’t reach Health ID. Check the connection and try again.', 0)
const NEVER = /Not saved|Not opened|Not closed|wasn’t saved|wasn’t made|is not closed|nothing was saved/
const DRUG: CatalogueItem = { id: 'cat-cipro', kind: 'drug', name: 'Ciprofloxacin', strength: '500 mg', form: 'tablet', prescriptionOnly: false,
  prices: { cashKobo: 20000, hmo: [] }, stockKept: true, active: true, version: 1 }
const TEST: CatalogueItem = { ...DRUG, id: 'cat-fbc', kind: 'lab_test', name: 'Full blood count', strength: null, form: null, stockKept: false }
const as = (id: string, permissions: string[]) => { session.facility = fakeFacility(permissions, { id, name: 'Demo Facility', roles: ['org_admin'] }) }
const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  as(DEMO_PHARMACY_ID, ['billing.catalogue.read', 'billing.catalogue.manage', 'billing.settings.manage', 'billing.bill.read', 'pharmacy.stock.read', 'pharmacy.stock.manage'])
  commerceApi.paymentSettings = async () => ok(settingsOf())
  commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
})

it.each([
  ['an item on the price list', 'createCatalogueItem', 'We don’t know yet if this was saved', async () => {
    renderDept(<PriceList />)
    await click('Add item')
    const drawer = await screen.findByRole('dialog', { name: 'Add item' })
    fireEvent.change(within(drawer).getByLabelText('Name'), { target: { value: 'Paracetamol' } })
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '200' } })
    return () => fireEvent.click(within(drawer).getByRole('button', { name: 'Add item' }))
  }],
  ['the payment setup', 'savePaymentSettings', 'We don’t know yet if this was saved', async () => {
    renderDept(<PaymentSetup />)
    const save = await screen.findByRole('button', { name: 'Save setup' })
    return () => fireEvent.click(save)
  }],
  ['a delivery', 'receiveStock', 'We don’t know yet if the stock was saved', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [DRUG], nextPage: null })
    renderDept(<ReceiveStock />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'cipro' } })
    await click(/Ciprofloxacin/)
    type('Batch number', 'CIP-0042')
    type('Expiry date', '2030-01-31')
    type('Quantity', '100')
    return () => fireEvent.click(screen.getByRole('button', { name: 'Save stock received' }))
  }],
  ['a stock adjustment', 'adjustStock', /We don’t know yet if this was saved/, async () => {
    commerceApi.stock = async () => ok({ items: [{ catalogueItemId: 'cat-cipro', name: 'Ciprofloxacin', strength: '500 mg', form: 'tablet', imageUrl: null, onHand: 180, unit: 'tablets',
      reorderLevel: 50, batches: [{ batchId: 'batch-1', batchNumber: 'CIP-0042', expiresOn: '2030-06-01', quantity: 180 }] }], nextPage: null })
    commerceApi.stockMovements = async () => ok({ items: [], nextPage: null })
    renderDept(<StockPage />)
    await click(/Ciprofloxacin/)
    await click('Adjust batch CIP-0042')
    const sheet = await screen.findByRole('dialog', { name: 'Adjust stock' })
    fireEvent.change(within(sheet).getByLabelText('How many tablets'), { target: { value: '2' } })
    fireEvent.change(within(sheet).getByLabelText('Why'), { target: { value: 'damaged' } })
    return () => fireEvent.click(within(sheet).getByRole('button', { name: 'Save adjustment' }))
  }],
  ['a lab request', 'labWalkIn', 'We don’t know yet if the request was made', async () => {
    as(DEMO_LABORATORY_ID, ['lab.work-item.read', 'lab.walk-in.create'])
    commerceApi.catalogueItems = async () => ok({ items: [TEST], nextPage: null })
    renderDept(<NewRequest />, { route: '/provider/laboratory/new' })
    await click(/^Add: Full blood count/)
    await click('Continue')
    await screen.findByLabelText(/^Full name/)
    type(/^Full name/, 'Ada Example (fictional)')
    type(/^Age/, '34')
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }))
    type(/^Phone/, '0803 123 4567')
    await click('Continue')
    await click('Skip')
    const make = await screen.findByRole('button', { name: /^Make request/ })
    return () => fireEvent.click(make)
  }],
] as const)('%s: not known, and safe to press again', async (_what, call, words, open) => {
  const send = vi.fn(async (..._args: unknown[]) => lost())
  commerceApi[call] = send
  const press = await open()
  press()
  expect(await screen.findByText(words)).toBeTruthy()
  expect(document.body.textContent).toContain('Couldn’t reach Health ID')
  expect(document.body.textContent).toMatch(/won’t be (done|made|added) twice/)
  expect(document.body.textContent).not.toMatch(NEVER)
  press()
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
})

it('a refusal still says that nothing was saved', async () => {
  commerceApi.savePaymentSettings = async () => refused('VALIDATION_FAILED', 'This wasn’t accepted.', 400)
  renderDept(<PaymentSetup />)
  await click('Save setup')
  expect(await screen.findByText('Not saved')).toBeTruthy()
})

describe('the day, when it can’t be read after a lost answer either', () => {
  const day: Shift = { id: 'day-1', scope: 'facility', openedBy: 'Ade Pharmacist', openedAt: '2026-11-26T08:00:00.000Z', openingCashKobo: 100000, expectedCashKobo: 100000,
    totals: [], unpaidBills: { count: 0, amountKobo: 0 }, deferredBills: { count: 0, amountKobo: 0 }, countedCashKobo: null, differenceKobo: null, closedAt: null, version: 1 }
  let now: Shift | null | 'unread'
  beforeEach(() => {
    as(DEMO_PHARMACY_ID, ['billing.shift.own', 'billing.bill.read'])
    commerceApi.currentShift = async () => now === 'unread' ? lost() : ok(now)
  })

  it('is not said to be not opened', async () => {
    now = null
    commerceApi.openShift = async () => { now = 'unread'; return lost() }
    renderDept(<EndOfDay />)
    await click('Open day')
    expect(await screen.findByText('We don’t know yet if the day was opened')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(NEVER)
  })

  it('is not said to be not closed, nor when Close day still can’t read it', async () => {
    now = day
    commerceApi.closeShift = async () => { now = 'unread'; return lost() }
    renderDept(<EndOfDay />)
    await screen.findByLabelText('Cash counted')
    type('Cash counted', '1000')
    await click('Close day')
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
    expect(await screen.findByText('We don’t know yet if the day was closed')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(NEVER)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close day' })) })
    expect(await screen.findByText('We don’t know yet if the day was closed')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(NEVER)
  })
})

import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EndOfDay } from '../../../../ehr-blue/departments/commerce/EndOfDay'
import { PaymentSetup } from '../../../../ehr-blue/departments/commerce/PaymentSetup'
import { PriceList } from '../../../../ehr-blue/departments/commerce/PriceList'
import { NewRequest } from '../../../../ehr-blue/departments/laboratory/NewRequest'
import { Sell } from '../../../../ehr-blue/departments/pharmacy/Sell'
import { ReceiveStock } from '../../../../ehr-blue/departments/pharmacy/ReceiveStock'
import { StockPage } from '../../../../ehr-blue/departments/pharmacy/Stock'
import type { CatalogueItem, Shift } from '../../../../ehr-blue/departments/commerce/api'
import { useStillUnsure } from '../../../../ehr-blue/departments/commerce/stillUnsure'
import { DEMO_LABORATORY_ID, DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { off, ok, refused, settingsOf } from './billingFixtures'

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
/** Refused before the server looked at the key, so it says nothing about the press before it. */
const tooMany = () => refused('RATE_LIMITED', 'Too many tries. Wait a minute, then try again.', 429)
const NEVER = /Not saved|Not opened|Not closed|wasn’t saved|wasn’t made|Not added|is not closed|nothing was saved/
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

const SAVES = [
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
    fireEvent.change(within(sheet).getByLabelText('How many tablets'), { target: { value: '2,5' } })
    fireEvent.change(within(sheet).getByLabelText('Why'), { target: { value: 'damaged' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save adjustment' }))
    expect(await within(sheet).findByText('Type how many, as a whole number.')).toBeTruthy()
    expect(within(sheet).getByLabelText('How many tablets')).toHaveProperty('value', '2,5')
    // Pasted from a message, with marks that can't be seen.
    fireEvent.change(within(sheet).getByLabelText('How many tablets'), { target: { value: '\u200e2\u200e' } })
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
  ['a new sale', 'pharmacyWalkIn', 'We don’t know yet if the sale was made', async () => {
    as(DEMO_PHARMACY_ID, ['billing.bill.read', 'billing.payment.record', 'pharmacy.stock.read', 'pharmacy.walk-in.create'])
    commerceApi.catalogueItems = async () => ok({ items: [{ ...DRUG, stockKept: false }], nextPage: null })
    commerceApi.stock = async () => ok({ items: [], nextPage: null })
    renderDept(<Sell />)
    await click(/^Add: Ciprofloxacin/)
    return () => fireEvent.click(screen.getAllByRole('button', { name: /^Take payment/ })[0]!)
  }],
] as const

it.each(SAVES)('%s: not known, and safe to press again', async (_what, call, words, open) => {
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

it.each(SAVES)('%s: still not known when the second press is refused before the server looked at it, until one settles it', async (_what, call, words, open) => {
  const send = vi.fn().mockImplementationOnce(async () => lost()).mockImplementationOnce(async () => tooMany()).mockImplementationOnce(async () => off())
    .mockImplementation(async () => refused('VALIDATION_FAILED', 'This wasn’t accepted.', 400))
  commerceApi[call] = send
  const press = await open()
  press()
  expect(await screen.findByText(words)).toBeTruthy()
  for (const [presses, reason] of [[2, 'Too many tries'], [3, 'This isn’t set up for your facility. Contact support.']] as const) {
    press()
    await waitFor(() => expect(document.body.textContent).toContain(reason))
    expect(send).toHaveBeenCalledTimes(presses)
    expect(screen.getByText(words)).toBeTruthy()
    expect(document.body.textContent).toMatch(/won’t be (done|made|added) twice/)
    expect(document.body.textContent).not.toMatch(NEVER)
  }
  press()
  await waitFor(() => expect(screen.queryByText(words)).toBeNull())
  expect(document.body.textContent).toMatch(/wasn’t accepted/)
  expect(send).toHaveBeenCalledTimes(4)
  for (const again of send.mock.calls) expect(again).toEqual(send.mock.calls[0])
})

it('a first press refused before the server looked at it says that nothing was saved', async () => {
  commerceApi.savePaymentSettings = async () => tooMany()
  renderDept(<PaymentSetup />)
  await click('Save setup')
  expect(await screen.findByText('Not saved')).toBeTruthy()
})

describe('what settles a request whose answer was lost', () => {
  const after = (answer: unknown, key = 'key-1') => {
    const { result } = renderHook(() => useStillUnsure())
    expect(result.current('key-1', lost())).toBe(true)
    return result.current(key, answer as never)
  }
  it.each([
    ['VERSION_CONFLICT', 412], ['PRECONDITION_FAILED', 412], ['VALIDATION_FAILED', 400], ['OUT_OF_STOCK', 409], ['SECOND_PERSON_REQUIRED', 403], ['PAYMENT_NOT_FOUND', 404], ['IDEMPOTENCY_KEY_REUSED', 409],
  ])('the server’s own check of it does: %s', (code, status) => { expect(after(refused(code, 'Refused.', status))).toBe(false) })
  it('success does', () => { expect(after(ok({}))).toBe(false) })
  it.each([
    ['RATE_LIMITED', 429], ['AUTHENTICATION_REQUIRED', 401], ['REQUEST_TIMEOUT', 408], ['ACCESS_DENIED', 403], ['BILLING_NOT_ALLOWED', 403], ['BAD_REQUEST', 400], ['CONFLICT', 409], ['BILLING_UNAVAILABLE', 503],
  ])('a refusal before that does not: %s', (code, status) => { expect(after(refused(code, 'Refused.', status))).toBe(true) })
  it('nor does "not switched on"', () => { expect(after(off())).toBe(true) })
  it('and another request’s refusal is its own', () => { expect(after(tooMany(), 'key-2')).toBe(false) })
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

  it('nor when Open day pressed again is refused before the server looked at it', async () => {
    now = null
    commerceApi.openShift = vi.fn().mockImplementationOnce(async () => { now = 'unread'; return lost() }).mockImplementation(async () => tooMany())
    renderDept(<EndOfDay />)
    await click('Open day')
    await screen.findByText('We don’t know yet if the day was opened')
    await click('Open day')
    expect((await screen.findByText(/Too many tries/)).closest('[data-intent]')!.textContent).toContain('We don’t know yet if the day was opened')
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

  describe('and can be read again later', () => {
    const closed: Shift = { ...day, closedAt: '2026-11-26T18:00:00.000Z', countedCashKobo: 90000, differenceKobo: -10000 }
    const NOT_OURS = /Someone else closed it|not saved/
    const comeBack = () => act(async () => { window.dispatchEvent(new Event('focus')) })
    const pressClose = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close day' })) })
    /** The close is lost and the day can’t be read; then the connection is back, and the day is no longer open. */
    async function closeUnread(...later: (() => unknown)[]) {
      now = day
      const send = vi.fn(async (..._args: unknown[]): Promise<unknown> => lost())
      send.mockImplementationOnce(async () => { now = 'unread'; return lost() })
      for (const answer of later) send.mockImplementationOnce(async () => answer())
      commerceApi.closeShift = send
      renderDept(<EndOfDay />)
      await screen.findByLabelText('Cash counted')
      type('Cash counted', '900')
      type(/^Note/, 'Change given twice')
      await click('Close day')
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
      expect(await screen.findByText('We don’t know yet if the day was closed')).toBeTruthy()
      expect(send).toHaveBeenCalledTimes(1)
      now = null
      return send
    }

    it.each([['Close day', pressClose], ['coming back to the tab', comeBack]] as const)('%s shows how it was closed, by the same request', async (_what, again) => {
      const send = await closeUnread(() => ok(closed))
      await again()
      expect(await screen.findByText('Day closed')).toBeTruthy()
      expect(document.body.textContent).toContain('₦100.00 short')
      expect(document.body.textContent).not.toMatch(NOT_OURS)
      expect(send).toHaveBeenCalledTimes(2)
      expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    })

    it.each([['Close day', pressClose], ['coming back to the tab', comeBack]] as const)('%s says it isn’t known whose count it was when that answer is lost too, and Check again asks', async (_what, again) => {
      const send = await closeUnread(lost, () => ok(closed))
      await again()
      expect((await screen.findByText('This day is closed')).closest('[role]')!.textContent).toContain('We don’t know yet if it was with your count.')
      expect(document.body.textContent).not.toMatch(NOT_OURS)
      await click('Check again')
      expect(await screen.findByText('Day closed')).toBeTruthy()
      expect(document.body.textContent).toContain('₦100.00 short')
      expect(send.mock.calls[2]).toEqual(send.mock.calls[0])
    })

    it('says so too when the day is read as gone at once, and the answer is lost twice', async () => {
      now = day
      commerceApi.closeShift = async () => { now = null; return lost() }
      renderDept(<EndOfDay />)
      await screen.findByLabelText('Cash counted')
      type('Cash counted', '1000')
      await click('Close day')
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
      expect(await screen.findByText('This day is closed')).toBeTruthy()
      expect(document.body.textContent).not.toMatch(NOT_OURS)
    })

    it('says someone else closed it only when the server refuses the same request', async () => {
      await closeUnread(() => refused('TILL_DAY_NOT_OPEN', 'This day is closed already.', 409))
      await pressClose()
      expect(await screen.findByText(/Someone else closed it/)).toBeTruthy()
    })

    it('shows the first count when that is the one that closed the day, though another was sent after it', async () => {
      now = day
      const first = { ...closed, countedCashKobo: 100000, differenceKobo: 0 }
      let landed = false
      const send = vi.fn(async (...args: unknown[]) => args[2] === 100000 ? landed ? ok(first) : lost()
        : (landed = true, now = null, refused('TILL_DAY_NOT_OPEN', 'This day is closed already.', 409)))
      commerceApi.closeShift = send
      renderDept(<EndOfDay />)
      await screen.findByLabelText('Cash counted')
      type('Cash counted', '1000')
      await click('Close day')
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
      expect(await screen.findByText(/still open/)).toBeTruthy()
      type('Cash counted', '900')
      type(/^Note/, 'Change given twice')
      await click('Close day')
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
      expect((await screen.findByText('Day closed')).closest('[role]')!.textContent).toContain('counted ₦1,000.00')
      expect(document.body.textContent).not.toMatch(NOT_OURS)
    })

    it('is not said to be not closed when the day was still open at first, and can’t be read after that', async () => {
      now = day
      commerceApi.closeShift = async () => lost()
      renderDept(<EndOfDay />)
      await screen.findByLabelText('Cash counted')
      type('Cash counted', '1000')
      await click('Close day')
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close day' }))
      expect((await screen.findByText(/still open/)).textContent).not.toContain('nothing was saved')
      now = 'unread'
      await pressClose()
      expect(await screen.findByText('We don’t know yet if the day was closed')).toBeTruthy()
      expect(document.body.textContent).not.toMatch(NEVER)
    })

    it('keeps the question when the next day is opened, and a late answer to it leaves that day as it is', async () => {
      let answer!: (value: unknown) => void
      await closeUnread(lost, () => new Promise(resolve => { answer = resolve }))
      await pressClose()
      await screen.findByText('This day is closed')
      await click('Check again')
      commerceApi.openShift = async () => ok({ ...day, id: 'day-2' })
      await click('Open day')
      await screen.findByLabelText('Cash counted')
      type('Cash counted', '700')
      expect(screen.getByText('This day is closed')).toBeTruthy()
      await act(async () => { answer(ok(closed)) })
      expect(screen.getByText('Day closed')).toBeTruthy()
      expect(screen.getByLabelText('Cash counted')).toHaveProperty('value', '700')
    })
  })
})

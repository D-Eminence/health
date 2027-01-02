import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { PriceList } from '../../../../ehr-blue/departments/commerce/PriceList'
import { PaymentSetup, WHERE_EXPLAINED } from '../../../../ehr-blue/departments/commerce/PaymentSetup'
import { EndOfDay } from '../../../../ehr-blue/departments/commerce/EndOfDay'
import { ToastProvider } from '../../../../kasuwa/toast'
import { HomeBillingTodayCard } from '../../../../ehr-blue/home/adminCards'
import type { CatalogueItem, Shift } from '../../../../ehr-blue/departments/commerce/api'
import { DEMO_HOSPITAL_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { HMO_ID, ITEM_ID, TILL_ID, keyboardDropped, off, ok, refused, settingsOf } from './billingFixtures'

/**
 * The price list (the one item master, BILL-7, with Services as the Service catalogue), Payment setup (pay before
 * switched off until the clinical lead signs it, emergencies always served first, HMOs and tills never deleted), End of
 * day (waivers and HMO cover apart from cash, a note when the count differs) and Home's live billing card, against
 * hid-system BILL-1's shapes. Every name, price and code here is fictional.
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

const ADMIN = ['billing.settings.manage', 'billing.catalogue.read', 'billing.catalogue.manage', 'billing.bill.read', 'billing.shift.own', 'billing.shift.manage']
const as = (permissions: string[]) => { session.facility = fakeFacility(permissions, { id: DEMO_HOSPITAL_ID, name: 'Demo Hospital', roles: ['org_admin'] }) }

const consultation: CatalogueItem = { id: ITEM_ID, kind: 'other', name: 'Consultation', prescriptionOnly: false, prices: { cashKobo: 500000, hmo: [] },
  active: true, version: 2, nationalCodeSystem: null, nationalCode: null, orderable: false, stockKept: false }
const amoxicillin: CatalogueItem = { id: 'item-amox', kind: 'drug', name: 'Amoxicillin', strength: '500 mg', form: 'capsule', packSize: '21 capsules',
  prescriptionOnly: true, nationalCodeSystem: 'HID-MED', nationalCode: 'MED-00042', prices: { cashKobo: 150000, hmo: [{ hmoId: HMO_ID, amountKobo: 120000 }] },
  stockKept: true, active: true, version: 4 }

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  as(ADMIN)
  commerceApi.paymentSettings = async () => ok(settingsOf())
})

describe('the price list', () => {
  it('names services "Service", shows the national code, and opens on Services from ?kind=other', async () => {
    const calls: unknown[] = []
    commerceApi.catalogueItems = async (...args: never[]) => { calls.push(args[1]); return ok({ items: [consultation, amoxicillin], nextPage: null }) }
    renderDept(<PriceList />, { route: '/provider/price-list?kind=other' })
    expect(await screen.findByText('Consultation')).toBeTruthy()
    expect(calls[0]).toEqual(expect.objectContaining({ kind: 'other' }))
    // The kind on the card and on the drawn tile: "Service", never "other".
    expect(screen.getAllByText('Service').length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toMatch(/\bother\b/)
    expect(screen.getByText(/HID-MED MED-00042/)).toBeTruthy()
    expect(screen.getByText('Stock counted')).toBeTruthy()
  })

  it('adds a service without a strength, pack size, picture or "active", and refuses a duplicate name in BILL-1’s words', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    const create = vi.fn(async (..._args: unknown[]) => refused('CATALOGUE_ITEM_EXISTS', 'An active item already has this name.'))
    commerceApi.createCatalogueItem = create
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add item' }))
    const drawer = await screen.findByRole('dialog', { name: 'Add item' })
    fireEvent.click(within(drawer).getByRole('radio', { name: 'Service' }))
    expect(within(drawer).queryByLabelText(/Pack size/)).toBeNull()
    expect(within(drawer).queryByText(/Add a picture/)).toBeNull()
    fireEvent.change(within(drawer).getByLabelText('Name'), { target: { value: 'Registration' } })
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '2,000' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add item' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    const body = create.mock.calls[0]![1] as Record<string, unknown>
    expect(body).toEqual({ kind: 'other', name: 'Registration', strength: null, form: null, packSize: null, prescriptionOnly: false,
      nationalCodeSystem: null, nationalCode: null, prices: { cashKobo: 200000, hmo: [] } })
    expect(await within(drawer).findByText('An active item already has this name.')).toBeTruthy()
  })

  it('sends only the fields that changed, with the version read', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [amoxicillin], nextPage: null })
    const update = vi.fn(async (..._args: unknown[]) => ok({ ...amoxicillin, prices: { ...amoxicillin.prices, cashKobo: 175000 }, version: 5 }))
    commerceApi.updateCatalogueItem = update
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Amoxicillin' }))
    const drawer = await screen.findByRole('dialog', { name: 'Edit Amoxicillin' })
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '1750' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0]![2]).toEqual({ expectedVersion: 4, prices: { cashKobo: 175000, hmo: [{ hmoId: HMO_ID, amountKobo: 120000 }] } })
  })

  it('says what was saved: the price, or the item when something else changed', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [amoxicillin], nextPage: null })
    commerceApi.updateCatalogueItem = async () => ok({ ...amoxicillin, version: 5 })
    renderDept(<ToastProvider><PriceList /></ToastProvider>)
    const edit = async (label: string, value: string) => {
      fireEvent.click(await screen.findByRole('button', { name: 'Edit Amoxicillin' }))
      const drawer = await screen.findByRole('dialog', { name: 'Edit Amoxicillin' })
      fireEvent.change(within(drawer).getByLabelText(label), { target: { value } })
      fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    }
    await edit('Name', 'Amoxicillin trihydrate')
    expect(await screen.findByText('Item saved')).toBeTruthy()
    expect(screen.queryByText('Price saved')).toBeNull()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await edit('Cash price', '1750')
    expect(await screen.findByText('Price saved')).toBeTruthy()
  })

  it('refuses a price of "12,50": the cash price and an HMO’s', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [amoxicillin], nextPage: null })
    const update = vi.fn()
    commerceApi.updateCatalogueItem = update
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Amoxicillin' }))
    const drawer = await screen.findByRole('dialog', { name: 'Edit Amoxicillin' })
    const shown: (string | null)[] = []
    HTMLElement.prototype.scrollIntoView = function () { shown.push(this.textContent) }
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView') })
    const HOW = 'Write thousands like 1,250 and kobo after a point, like 1,250.50.'
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '12,50' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    expect(await within(drawer).findByText(HOW)).toBeTruthy()
    // Save goes back to the wrong box: on a small screen its words would be out of sight.
    await waitFor(() => expect(document.activeElement).toBe(within(drawer).getByLabelText('Cash price')))
    expect(shown.at(-1)).toBe(HOW)
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '1,250.00' } })
    expect(within(drawer).queryByText(HOW)).toBeNull()
    const hmo = within(drawer).getByLabelText('Demo HMO')
    fireEvent.change(hmo, { target: { value: '2,5' } })
    expect(hmo.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(hmo.getAttribute('aria-describedby')!)?.textContent).toBe(HOW)
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(document.activeElement).toBe(hmo))
    expect(shown).toEqual([HOW, HOW])
    expect(update).not.toHaveBeenCalled()
  })

  it('checks a national medicine code’s shape before sending it', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    const create = vi.fn()
    commerceApi.createCatalogueItem = create
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add item' }))
    const drawer = await screen.findByRole('dialog', { name: 'Add item' })
    fireEvent.change(within(drawer).getByLabelText('Name'), { target: { value: 'Paracetamol' } })
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '200' } })
    fireEvent.change(within(drawer).getByRole('combobox', { name: 'National list' }), { target: { value: 'HID-MED' } })
    fireEvent.change(within(drawer).getByRole('textbox', { name: 'Code' }), { target: { value: '113' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add item' }))
    expect(await within(drawer).findByText('Type the code like MED-00042.')).toBeTruthy()
    expect(create).not.toHaveBeenCalled()
  })

  it('lists what is not on the price list, and prices one with its code filled in', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    commerceApi.unpricedCodes = async () => ok({ items: [{ codeSystem: 'HID-MED', code: 'MED-00113', display: 'Paracetamol 500 mg tablet', count: 14 }] })
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }))
    expect(await screen.findByText('HID-MED MED-00113 · 14 times')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add a price' }))
    const drawer = await screen.findByRole('dialog', { name: 'Add item' })
    expect((within(drawer).getByLabelText('Name') as HTMLInputElement).value).toBe('Paracetamol 500 mg tablet')
    expect((within(drawer).getByRole('textbox', { name: 'Code' }) as HTMLInputElement).value).toBe('MED-00113')
  })

  it('prices one of this facility’s own items (HID-FACILITY) by name, as the kind chosen, with its id in lower case and never shown', async () => {
    const facilityItem = '3F2A9C1E-5B7D-4E8F-9A0B-1C2D3E4F5A6B'
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    commerceApi.unpricedCodes = async () => ok({ items: [{ codeSystem: 'HID-FACILITY', code: facilityItem, display: 'Malaria rapid test (own)', count: 3 }] })
    const create = vi.fn()
      .mockResolvedValueOnce(refused('NATIONAL_CODE_NOT_FOUND', 'This code is not on the national list.'))
      .mockResolvedValueOnce(ok({ id: 'item-mrdt', kind: 'lab_test', name: 'Malaria rapid test (own)', prescriptionOnly: false, nationalCodeSystem: 'HID-FACILITY',
        nationalCode: facilityItem.toLowerCase(), prices: { cashKobo: 150000, hmo: [] }, active: true, version: 1 }))
    commerceApi.createCatalogueItem = create
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }))
    // A facility item may be a medicine or a test: listed on the full price list, in words rather than by its id.
    expect(await screen.findByText('This facility’s item · 3 times')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add a price' }))
    const drawer = await screen.findByRole('dialog', { name: 'Add item' })
    // Linked by name: no box to type an id in, and the id is never on screen.
    expect((within(drawer).getByRole('combobox', { name: 'Linked to' }) as HTMLSelectElement).value).toBe('HID-FACILITY')
    expect(within(drawer).queryByRole('textbox', { name: 'Code' })).toBeNull()
    expect(drawer.textContent).toContain('This facility’s own medicine: Malaria rapid test (own)')
    expect(drawer.textContent?.toLowerCase()).not.toContain(facilityItem.toLowerCase())
    // It is a drug or a test, never a service.
    expect(within(drawer).getAllByRole('radio').map(radio => radio.textContent)).toEqual(['Drug', 'Lab test'])
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '1,500' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add item' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create.mock.calls[0]![1]).toMatchObject({ kind: 'drug', nationalCodeSystem: 'HID-FACILITY', nationalCode: facilityItem.toLowerCase() })
    // Refused as a drug: the words say to check the kind, which can be changed here, never "the national list".
    expect(await within(drawer).findByText('This is not one of this facility’s medicines in use. Check whether it is a drug or a lab test.')).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('radio', { name: 'Lab test' }))
    expect((within(drawer).getByRole('combobox', { name: 'Linked to' }) as HTMLSelectElement).value).toBe('HID-FACILITY')
    expect(drawer.textContent).toContain('This facility’s own lab test: Malaria rapid test (own)')
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add item' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2))
    expect(create.mock.calls[1]![1]).toMatchObject({ kind: 'lab_test', nationalCodeSystem: 'HID-FACILITY', nationalCode: facilityItem.toLowerCase() })
  })

  it('lists a facility item as not priced only where it can be priced as a drug or a test: not on Tests & prices, nor Products & prices', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    commerceApi.unpricedCodes = async () => ok({ items: [
      { codeSystem: 'HID-FACILITY', code: '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b', display: 'House cough syrup', count: 2 },
      { codeSystem: 'LOINC', code: '718-7', display: 'Haemoglobin', count: 5 },
      { codeSystem: 'HID-MED', code: 'MED-00113', display: 'Paracetamol 500 mg tablet', count: 14 },
    ] })
    const { unmount } = renderDept(<PriceList kinds={['lab_test']} title="Tests & prices" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }))
    expect(await screen.findByText('Haemoglobin')).toBeTruthy()
    expect(screen.queryByText('House cough syrup')).toBeNull()
    expect(screen.queryByText('Paracetamol 500 mg tablet')).toBeNull()
    unmount()
    renderDept(<PriceList kinds={['drug', 'other']} title="Products & prices" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show' }))
    expect(await screen.findByText('Paracetamol 500 mg tablet')).toBeTruthy()
    expect(screen.queryByText('House cough syrup')).toBeNull()
    expect(screen.queryByText('Haemoglobin')).toBeNull()
  })

  it('never asks for a facility item’s id on a new item: only the national lists are offered', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add item' }))
    const drawer = await screen.findByRole('dialog', { name: 'Add item' })
    const list = within(drawer).getByRole('combobox', { name: 'National list' })
    expect(within(list).getAllByRole('option').map(option => option.textContent)).toEqual(['None', 'HID-MED'])
    fireEvent.click(within(drawer).getByRole('radio', { name: 'Lab test' }))
    expect(within(within(drawer).getByRole('combobox', { name: 'National list' })).getAllByRole('option').map(option => option.textContent))
      .toEqual(['None', 'LOINC', 'HID-LAB'])
    expect(drawer.textContent).not.toContain('This facility’s item')
  })

  it('keeps an item’s facility link, shown by name only, when only its price changes; a link no longer in use says how to save without it', async () => {
    const linked: CatalogueItem = { id: 'item-own', kind: 'drug', name: 'House cough syrup', prescriptionOnly: false, nationalCodeSystem: 'HID-FACILITY',
      nationalCode: '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b', prices: { cashKobo: 80000, hmo: [] }, active: true, version: 3 }
    commerceApi.catalogueItems = async () => ok({ items: [linked], nextPage: null })
    const update = vi.fn()
      .mockResolvedValueOnce(refused('NATIONAL_CODE_NOT_FOUND', 'This code is not on the national list.'))
      .mockResolvedValueOnce(ok({ ...linked, prices: { cashKobo: 90000, hmo: [] }, version: 4 }))
    commerceApi.updateCatalogueItem = update
    renderDept(<PriceList />)
    expect(await screen.findByText(/House cough syrup/)).toBeTruthy()
    expect(screen.getByText(/This facility’s item/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/3f2a9c1e/)
    fireEvent.click(screen.getByRole('button', { name: 'Edit House cough syrup' }))
    const drawer = await screen.findByRole('dialog', { name: 'Edit House cough syrup' })
    expect(within(drawer).queryByRole('textbox', { name: 'Code' })).toBeNull()
    expect((within(drawer).getByRole('combobox', { name: 'Linked to' }) as HTMLSelectElement).value).toBe('HID-FACILITY')
    expect(drawer.textContent).toContain('This facility’s own medicine')
    expect(drawer.textContent).not.toMatch(/3f2a9c1e/)
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '900' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update.mock.calls[0]![2]).toEqual({ expectedVersion: 3, prices: { cashKobo: 90000, hmo: [] } })
    // The kind of an item is fixed: the words never ask to check it, and say what can be done.
    expect(await within(drawer).findByText('This is no longer one of this facility’s medicines in use. Set “Linked to” to None to save it without the link.')).toBeTruthy()
    expect(drawer.textContent).not.toContain('Check whether it is a drug or a lab test')
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
  })

  it('reads an item changed by someone else meanwhile again, shows what they saved, and sends the next save with their version and a new key', async () => {
    // A pharmacist started counting Amoxicillin's stock meanwhile: its version moved from 4 to 5, and its price too.
    const theirs: CatalogueItem = { ...amoxicillin, prices: { ...amoxicillin.prices, cashKobo: 160000 }, version: 5 }
    const reads: unknown[] = []
    let round = 0
    commerceApi.catalogueItems = async (...args: never[]) => { reads.push(args[1]); return ok({ items: [round === 0 ? amoxicillin : theirs], nextPage: null }) }
    const update = vi.fn()
      .mockImplementationOnce(async () => { round = 1; return refused('VERSION_CONFLICT', 'Someone else changed this. Reload it and try again.', 412) })
      .mockResolvedValueOnce(ok({ ...theirs, prices: { ...theirs.prices, cashKobo: 175000 }, version: 6 }))
    commerceApi.updateCatalogueItem = update
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Amoxicillin' }))
    let drawer = await screen.findByRole('dialog', { name: 'Edit Amoxicillin' })
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '1750' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    // Read again by its name, in its kind (no route reads one item), and opened afresh with what they saved.
    expect(await screen.findByText(/Someone else changed this item meanwhile, so your change wasn’t saved\. It now shows what they saved/)).toBeTruthy()
    expect(reads).toContainEqual(expect.objectContaining({ kind: 'drug', q: 'Amoxicillin' }))
    drawer = screen.getByRole('dialog', { name: 'Edit Amoxicillin' })
    expect((within(drawer).getByLabelText('Cash price') as HTMLInputElement).value).toBe('1600.00')
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '1750' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    expect(update.mock.calls.map(call => (call[2] as { expectedVersion: number }).expectedVersion)).toEqual([4, 5])
    expect(update.mock.calls[1]![3]).not.toBe(update.mock.calls[0]![3])
  })

  it('closes an item changed meanwhile that can’t be found again, says so, and reads the list again', async () => {
    let round = 0
    const reads: unknown[] = []
    commerceApi.catalogueItems = async (...args: never[]) => {
      reads.push(args[1])
      // Renamed by someone else: a search by its old name no longer finds it.
      return ok({ items: round === 0 ? [amoxicillin] : ((args[1] ?? {}) as { q?: string }).q ? [] : [{ ...amoxicillin, name: 'Amoxil', version: 5 }], nextPage: null })
    }
    commerceApi.updateCatalogueItem = vi.fn(async () => { round = 1; return refused('VERSION_CONFLICT', 'Someone else changed this. Reload it and try again.', 412) })
    renderDept(<PriceList />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Amoxicillin' }))
    const drawer = await screen.findByRole('dialog', { name: 'Edit Amoxicillin' })
    fireEvent.change(within(drawer).getByLabelText('Cash price'), { target: { value: '1750' } })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Someone else changed Amoxicillin meanwhile, so your change wasn’t saved. The price list has been read again: open it and make your change again.')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByRole('button', { name: 'Edit Amoxil' })).toBeTruthy()
  })

  it('refuses a Health ID typed without its "HID-" in the search, in the price list’s own words, and sends nothing', async () => {
    const calls: unknown[] = []
    commerceApi.catalogueItems = async (...args: never[]) => { calls.push(args[1]); return ok({ items: [consultation], nextPage: null }) }
    renderDept(<PriceList />)
    await screen.findByText('Consultation')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the price list' }), { target: { value: 'ZDEM2A' } })
    expect((await screen.findByRole('alert')).textContent).toBe('Search by the item’s name. Do not type a Health ID or NIN here.')
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(JSON.stringify(calls)).not.toMatch(/ZDEM2A/i)
  })

  it('says how many items a search found, once the typing stops', async () => {
    commerceApi.catalogueItems = async (...args: never[]) => ok({ items: (args[1] as unknown as { q?: string }).q ? [consultation] : [consultation, amoxicillin], nextPage: null })
    renderDept(<PriceList />)
    await screen.findByText('Amoxicillin')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the price list' }), { target: { value: 'cons' } })
    expect(await screen.findByText('1 item', { selector: '[role=status]' })).toBeTruthy()
  })

  it('offers no unpriced list or Add item to someone who only reads prices, and says when billing is off', async () => {
    as(['billing.catalogue.read', 'billing.bill.read'])
    commerceApi.catalogueItems = async () => off()
    renderDept(<PriceList />)
    expect(await screen.findByText('Billing is not switched on at this facility yet.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add item' })).toBeNull()
    expect(screen.queryByText('Not on the price list')).toBeNull()
  })
})

describe('Payment setup', () => {
  // 2A: where people pay is one choice for the whole facility, so the form never picks it for the site it is opened on.
  it.each([['ehr.healthidentitydirectory.com'], ['pharmacy.healthidentitydirectory.com']])(
    'on %s, says plainly what counter and cashier mean, and starts from what an unsaved facility answers: the cashier', async host => {
      const jsdom = (globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }).jsdom
      const servedFrom = window.location.href
      jsdom.reconfigure({ url: `https://${host}/provider/payment-setup` })
      try {
        commerceApi.paymentSettings = async () => ok(settingsOf({ wherePaid: 'cashier', version: 0 }))
        renderDept(<PaymentSetup />)
        const where = await screen.findByRole('radiogroup', { name: 'Where people pay' })
        expect(within(where).getByRole('radio', { name: /At the cashier/ }).getAttribute('aria-checked')).toBe('true')
        expect(within(where).getByRole('radio', { name: /At the counter/ }).getAttribute('aria-checked')).toBe('false')
        expect(screen.getByText(WHERE_EXPLAINED)).toBeTruthy()
        expect(WHERE_EXPLAINED).toBe('This is one choice for the whole facility. With “At the counter” or “Either”, staff at the pharmacy or lab counter take payment themselves. '
          + 'With “At the cashier”, only the cashier takes payment, and patients are sent there with the bill number.')
      } finally {
        jsdom.reconfigure({ url: servedFrom })
      }
    })

  it('keeps a saved choice: the counter stays the counter', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ wherePaid: 'counter' }))
    renderDept(<PaymentSetup />)
    const where = await screen.findByRole('radiogroup', { name: 'Where people pay' })
    expect(within(where).getByRole('radio', { name: /At the counter/ }).getAttribute('aria-checked')).toBe('true')
  })

  it('shows pay before switched off until it is available, and emergencies always on', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [consultation], nextPage: null })
    renderDept(<PaymentSetup />)
    const pharmacy = await screen.findByRole('switch', { name: /Pharmacy dispenses only when paid/ })
    expect(pharmacy).toHaveProperty('disabled', true)
    expect(screen.getAllByText('Not switched on yet.').length).toBeGreaterThan(0)
    const emergencies = screen.getByRole('switch', { name: /Emergencies/ })
    expect(emergencies.getAttribute('aria-checked')).toBe('true')
    expect(emergencies).toHaveProperty('disabled', true)
  })

  it('saves the whole setup with the version read: a new HMO without an id, one taken off as not active, and the check-in charge', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [consultation], nextPage: null })
    const save = vi.fn(async (..._args: unknown[]) => ok(settingsOf({ version: 4 })))
    commerceApi.savePaymentSettings = save
    renderDept(<PaymentSetup />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop accepting Demo HMO' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'HMO name' }), { target: { value: 'Fictional Care HMO' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add HMO' }))
    fireEvent.change(await screen.findByLabelText(/^Service/), { target: { value: ITEM_ID } })
    fireEvent.click(screen.getByRole('button', { name: 'Save setup' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    const body = save.mock.calls[0]![1] as Record<string, unknown>
    expect(body.expectedVersion).toBe(3)
    expect(body.hmos).toEqual([{ id: HMO_ID, name: 'Demo HMO', active: false }, { name: 'Fictional Care HMO', active: true }])
    expect(body.payBefore).toEqual({ pharmacy: false, lab: false })
    expect(body.allowDeferredFor).toEqual(['emergency'])
    expect(body.checkInChargeItemId).toBe(ITEM_ID)
  })

  it('reads a stale setup again, shows what someone else saved, and sends the next save with their version and a new key', async () => {
    commerceApi.catalogueItems = async () => ok({ items: [], nextPage: null })
    // Someone else turned on Each cashier and saved meanwhile (version 3 → 4).
    let reads = 0
    commerceApi.paymentSettings = async () => { reads += 1; return ok(reads === 1 ? settingsOf() : settingsOf({ dayCloseBy: 'cashier', version: 4 })) }
    const save = vi.fn()
      .mockResolvedValueOnce(refused('VERSION_CONFLICT', 'Someone else changed this. Reload it and try again.', 412))
      .mockResolvedValueOnce(ok(settingsOf({ dayCloseBy: 'cashier', version: 5 })))
    commerceApi.savePaymentSettings = save
    renderDept(<PaymentSetup />)
    fireEvent.click(await screen.findByRole('button', { name: 'Save setup' }))
    expect(await screen.findByText(/Someone else saved the payment setup meanwhile\. It has been read again and now shows what they saved/)).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('radio', { name: /Each cashier/ }).getAttribute('aria-checked')).toBe('true'))
    expect(reads).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: 'Save setup' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save.mock.calls[0]![1]).toMatchObject({ expectedVersion: 3 })
    expect(save.mock.calls[1]![1]).toMatchObject({ expectedVersion: 4, dayCloseBy: 'cashier' })
    expect(save.mock.calls[1]![2]).not.toBe(save.mock.calls[0]![2])
  })

  it('goes on from the title once it is saved: the form is drawn anew from what was saved', async () => {
    commerceApi.savePaymentSettings = async () => ok(settingsOf({ version: 4 }))
    renderDept(<ToastProvider><PaymentSetup /></ToastProvider>)
    const save = await screen.findByRole('button', { name: 'Save setup' })
    save.focus()
    fireEvent.click(save)
    expect((await screen.findByText('Payment setup saved')).closest('[role=status]')).toBeTruthy()
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Payment setup'))
    expect(document.activeElement!.closest('h1')).toBeTruthy()
  })

  /** Presses Save setup and holds the answer back: `answer` lets it come. */
  async function saveSlowly() {
    let answer: (result: unknown) => void = () => undefined
    const save = vi.fn((..._args: unknown[]) => new Promise(resolve => { answer = resolve }))
    commerceApi.savePaymentSettings = save
    const button = screen.getByRole('button', { name: 'Save setup' })
    button.focus()
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveProperty('disabled', true))
    keyboardDropped()
    return { save, button, answer: (result: unknown) => act(async () => answer(result)) }
  }

  it('leaves somebody who went on typing where they are once it is saved, with what they typed', async () => {
    renderDept(<ToastProvider><PaymentSetup /></ToastProvider>)
    const line = await screen.findByLabelText<HTMLTextAreaElement>(/^Line at the foot of each receipt/)
    const { save, button, answer } = await saveSlowly()
    line.focus()
    fireEvent.change(line, { target: { value: 'Thank you. Come again' } })
    await answer(ok(settingsOf({ version: 4 })))
    expect(await screen.findByText('Payment setup saved')).toBeTruthy()
    expect(document.activeElement).toBe(line)
    expect(line.isConnected).toBe(true)
    expect(line.value).toBe('Thank you. Come again')
    // The next save is asked with the version just saved.
    fireEvent.click(button)
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save.mock.calls[1]![1]).toMatchObject({ expectedVersion: 4, receiptFooter: 'Thank you. Come again' })
  })

  it('keeps somebody in another box, and who typed on in the box where Enter was pressed', async () => {
    renderDept(<PaymentSetup />)
    const bank = await screen.findByLabelText<HTMLInputElement>(/^Bank/)
    const first = await saveSlowly()
    bank.focus()
    await first.answer(ok(settingsOf({ version: 4 })))
    expect(document.activeElement).toBe(bank)
    // Enter in a box presses Save setup for it, and the keyboard stays there.
    let answer: (result: unknown) => void = () => undefined
    commerceApi.savePaymentSettings = () => new Promise(resolve => { answer = resolve })
    fireEvent.submit(bank.closest('form')!)
    fireEvent.change(bank, { target: { value: 'Test Bank Two' } })
    await act(async () => answer(ok(settingsOf({ version: 5 }))))
    expect(document.activeElement).toBe(bank)
    expect(bank.value).toBe('Test Bank Two')
  })

  it('knows an HMO it has just saved, and one added or taken off while it was being saved', async () => {
    renderDept(<PaymentSetup />)
    const name = await screen.findByRole('textbox', { name: 'HMO name' })
    const add = (hmo: string) => { fireEvent.change(name, { target: { value: hmo } }); fireEvent.keyDown(name, { key: 'Enter' }) }
    add('Fictional Care HMO')
    add('Made-up Health')
    const { save, button, answer } = await saveSlowly()
    fireEvent.click(screen.getByRole('button', { name: 'Stop accepting Made-up Health' }))
    add('Example HMO')
    const demo = { id: HMO_ID, name: 'Demo HMO', active: true }
    await answer(ok(settingsOf({ version: 4, hmos: [demo, { id: 'hmo-2', name: 'Fictional Care HMO', active: true }, { id: 'hmo-3', name: 'Made-up Health', active: true }] })))
    await waitFor(() => expect(button).toHaveProperty('disabled', false))
    expect(screen.getAllByRole('button', { name: /^Stop accepting/ }).map(off => off.getAttribute('aria-label'))).toEqual(
      ['Stop accepting Demo HMO', 'Stop accepting Fictional Care HMO', 'Stop accepting Example HMO'])
    fireEvent.click(button)
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save.mock.calls[1]![1]).toMatchObject({ expectedVersion: 4,
      hmos: [demo, { id: 'hmo-2', name: 'Fictional Care HMO', active: true }, { name: 'Example HMO', active: true }, { id: 'hmo-3', name: 'Made-up Health', active: false }] })
  })

  it('goes to the first part that is wrong, in the page’s order, each with its words on the box', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ methods: [], hmos: [], tills: [], transferAccount: null }))
    const save = vi.fn()
    commerceApi.savePaymentSettings = save
    renderDept(<PaymentSetup />)
    fireEvent.click(await screen.findByRole('radio', { name: /Each till/ }))
    const press = () => fireEvent.click(screen.getByRole('button', { name: 'Save setup' }))
    press()
    const ways = screen.getByRole('group', { name: 'Ways to pay' })
    await waitFor(() => expect(document.activeElement).toBe(ways))
    expect(document.getElementById(ways.getAttribute('aria-describedby')!)?.textContent).toMatch(/way/)
    fireEvent.click(within(ways).getByRole('switch', { name: /Transfer/ }))
    press()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Bank/)))
    fireEvent.click(within(ways).getByRole('switch', { name: /Transfer/ }))
    fireEvent.click(within(ways).getByRole('switch', { name: /Cash/ }))
    press()
    const till = screen.getByRole('textbox', { name: 'Till name' })
    await waitFor(() => expect(document.activeElement).toBe(till))
    expect(till.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(till.getAttribute('aria-describedby')!)?.textContent).toMatch(/till/i)
    expect(save).not.toHaveBeenCalled()
  })

  it('says an HMO added or taken off, and keeps the keyboard at the list', async () => {
    renderDept(<PaymentSetup />)
    const name = await screen.findByRole('textbox', { name: 'HMO name' })
    const said = screen.getAllByRole('status').find(line => line.textContent === '')!
    const add = (hmo: string) => { fireEvent.change(name, { target: { value: hmo } }); const button = screen.getByRole('button', { name: 'Add HMO' }); button.focus(); fireEvent.click(button) }
    add('Fictional Care HMO')
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(said.textContent).toBe('Fictional Care HMO added')
    add('fictional care hmo')
    await waitFor(() => expect(said.textContent).toBe('Fictional Care HMO is already in the list'))
    fireEvent.click(screen.getByRole('button', { name: 'Stop accepting Demo HMO' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stop accepting Fictional Care HMO' })))
    expect(said.textContent).toBe('Demo HMO removed')
    fireEvent.click(screen.getByRole('button', { name: 'Stop accepting Fictional Care HMO' }))
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(said.textContent).toBe('Fictional Care HMO removed')
  })

  it('takes off one HMO or till while Enter is held down: the keyboard is on the next one’s button by then', async () => {
    const names = ['Demo HMO', 'Fictional Care HMO', 'Example HMO']
    commerceApi.paymentSettings = async () => ok(settingsOf({ hmos: names.map((name, at) => ({ id: `hmo-${at}`, name, active: true })),
      dayCloseBy: 'till', tills: ['Front till', 'Back till', 'Night till'].map((name, at) => ({ id: `till-${at}`, name, active: true })) }))
    renderDept(<PaymentSetup />)
    // As a browser does it: every Enter of a key held down presses the button that has the keyboard, unless it is refused.
    const enter = (repeat: boolean) => { const on = document.activeElement!; if (fireEvent.keyDown(on, { key: 'Enter', repeat })) fireEvent.click(on) }
    for (const [first, next] of [['Stop accepting Demo HMO', 'Stop accepting Fictional Care HMO'], ['Stop using Front till', 'Stop using Back till']]) {
      (await screen.findByRole('button', { name: first })).focus()
      enter(false)
      await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe(next))
      enter(true)
      enter(true)
      expect(document.activeElement?.getAttribute('aria-label')).toBe(next)
      // Let go and pressed again, it is another press.
      enter(false)
      await waitFor(() => expect(screen.queryByRole('button', { name: next })).toBeNull())
    }
  })

  it('says again that a name is already in the list, when it is typed and added again', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf({ dayCloseBy: 'till', tills: [{ id: TILL_ID, name: 'Front till', active: true }] }))
    renderDept(<PaymentSetup />)
    await screen.findByRole('textbox', { name: 'HMO name' })
    const said = screen.getAllByRole('status').find(line => line.textContent === '')!
    for (const [box, name] of [['HMO name', 'Demo HMO'], ['Till name', 'Front till']]) {
      const typed = screen.getByRole('textbox', { name: box })
      for (const _again of [1, 2]) {
        fireEvent.change(typed, { target: { value: name } })
        // Words that don't change are not said: they go as the name is typed.
        expect(said.textContent).toBe('')
        fireEvent.keyDown(typed, { key: 'Enter' })
        expect(said.textContent).toBe(`${name} is already in the list`)
      }
    }
  })

  it('moves where people pay, and who closes the day, with the arrow keys', async () => {
    renderDept(<PaymentSetup />)
    for (const name of ['Where people pay', 'Closing the day']) {
      const options = within(await screen.findByRole('radiogroup', { name })).getAllByRole('radio')
      const at = options.findIndex(option => option.getAttribute('aria-checked') === 'true')
      expect(options.filter(option => option.tabIndex === 0)).toEqual([options[at]])
      fireEvent.keyDown(options[at]!, { key: 'End' })
      fireEvent.keyDown(options.at(-1)!, { key: 'ArrowRight' })
      expect(options[0]!.getAttribute('aria-checked')).toBe('true')
      expect(document.activeElement).toBe(options[0])
    }
  })

  it('heads each step at the level under the title', async () => {
    renderDept(<PaymentSetup />)
    await screen.findByRole('textbox', { name: 'HMO name' })
    expect(screen.queryAllByRole('heading', { level: 3 })).toEqual([])
    expect(screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)).toContain('Where people pay')
  })

  it('says billing is not switched on when the setup answers 404', async () => {
    commerceApi.paymentSettings = async () => off()
    renderDept(<PaymentSetup />)
    expect(await screen.findByText('Billing is not switched on at this facility yet.')).toBeTruthy()
  })
})

const openDay: Shift = {
  id: 'day-1', scope: 'facility', openedBy: 'Bola Cashier', openedAt: '2026-11-26T07:00:00Z', openingCashKobo: 1000000,
  totals: [{ method: 'cash', count: 3, amountKobo: 450000 }, { method: 'pos', count: 1, amountKobo: 150000 }],
  waivers: { count: 1, amountKobo: 50000 }, hmoCovered: { count: 2, amountKobo: 400000 },
  expectedCashKobo: 1450000, unpaidBills: { count: 4, amountKobo: 900000 }, deferredBills: { count: 1, amountKobo: 300000 }, version: 2,
}

describe('End of day', () => {
  it('shows waivers and HMO cover apart from the cash, and needs a note when the count differs', async () => {
    commerceApi.currentShift = async () => ok(openDay)
    const close = vi.fn(async (..._args: unknown[]) => ok({ ...openDay, closedAt: '2026-11-26T18:00:00Z', countedCashKobo: 1400000, differenceKobo: -50000 }))
    commerceApi.closeShift = close
    renderDept(<EndOfDay />)
    expect(await screen.findByText('Not payments, so not in the cash')).toBeTruthy()
    expect(screen.getByText('Waived')).toBeTruthy()
    expect(screen.getByText('HMO to pay')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Cash counted'), { target: { value: '14000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
    expect(await screen.findByText('Say why the cash is over or short.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: 'Change given twice' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
    const sheet = await screen.findByRole('dialog', { name: 'Close the day?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close day' }))
    await waitFor(() => expect(close).toHaveBeenCalled())
    expect(close.mock.calls[0]).toEqual(expect.arrayContaining(['day-1', 1400000, 'Change given twice', 2]))
  })

  it('is closed once: the closing page says so, with no note over it', async () => {
    commerceApi.currentShift = async () => ok(openDay)
    commerceApi.closeShift = async () => ok({ ...openDay, closedAt: '2026-11-26T18:00:00Z', countedCashKobo: 1450000, differenceKobo: 0, version: 3 })
    renderDept(<ToastProvider><EndOfDay /></ToastProvider>)
    fireEvent.change(await screen.findByLabelText('Cash counted'), { target: { value: '14500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Close the day?' })).getByRole('button', { name: 'Close day' }))
    expect(await screen.findAllByText(/^Day closed/)).toHaveLength(1)
    expect(document.querySelector('[data-notice]')).toBeNull()
  })

  it('takes the keyboard to the cash in the drawer when it can’t be read', async () => {
    commerceApi.currentShift = async () => ok(null)
    renderDept(<EndOfDay />)
    const cash = await screen.findByLabelText('Cash in the drawer now')
    fireEvent.change(cash, { target: { value: '2000,5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open day' }))
    await waitFor(() => expect(document.activeElement).toBe(cash))
  })

  it('says a day is already open, in BILL-1’s words', async () => {
    commerceApi.currentShift = async () => ok(null)
    commerceApi.openShift = async () => refused('SHIFT_ALREADY_OPEN', 'A day is already open here.')
    renderDept(<EndOfDay />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open day' }))
    expect(await screen.findByText('A day is already open here.')).toBeTruthy()
  })

  it('says billing is not switched on when the day answers 404', async () => {
    commerceApi.currentShift = async () => off()
    renderDept(<EndOfDay />)
    expect(await screen.findByText('Billing is not switched on at this facility yet.')).toBeTruthy()
  })

  it('refuses more than ₦1,000,000,000.00 of cash, to open or to close a day, before sending it (BILL-1 0165)', async () => {
    commerceApi.currentShift = async () => ok(null)
    const openShift = vi.fn()
    commerceApi.openShift = openShift
    const { unmount } = renderDept(<EndOfDay />)
    fireEvent.change(await screen.findByLabelText('Cash in the drawer now'), { target: { value: '1,000,000,000.01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open day' }))
    expect(await screen.findByText('Type an amount up to ₦1,000,000,000.00.')).toBeTruthy()
    expect(openShift).not.toHaveBeenCalled()
    unmount()
    commerceApi.currentShift = async () => ok(openDay)
    const closeShift = vi.fn()
    commerceApi.closeShift = closeShift
    renderDept(<EndOfDay />)
    fireEvent.change(await screen.findByLabelText('Cash counted'), { target: { value: '1000000001' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
    expect(await screen.findByText('Type an amount up to ₦1,000,000,000.00.')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Close the day?' })).toBeNull()
    expect(closeShift).not.toHaveBeenCalled()
  })

  it('refuses cash of "2000,5", to open and to close a day', async () => {
    const HOW = 'Write thousands like 1,250 and kobo after a point, like 1,250.50.'
    commerceApi.currentShift = async () => ok(null)
    const openShift = vi.fn()
    commerceApi.openShift = openShift
    const { unmount } = renderDept(<EndOfDay />)
    fireEvent.change(await screen.findByLabelText('Cash in the drawer now'), { target: { value: '2000,5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open day' }))
    expect(await screen.findByText(HOW)).toBeTruthy()
    expect(openShift).not.toHaveBeenCalled()
    unmount()
    commerceApi.currentShift = async () => ok(openDay)
    renderDept(<EndOfDay />)
    fireEvent.change(await screen.findByLabelText('Cash counted'), { target: { value: '2000,5' } })
    expect(screen.queryByText('Difference')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
    expect(await screen.findByText(HOW)).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Close the day?' })).toBeNull()
  })

  it('says a day left open overnight shows the day’s figures since it opened, never "today"', async () => {
    commerceApi.currentShift = async () => ok({ ...openDay, overdue: true })
    renderDept(<EndOfDay />)
    expect(await screen.findByText('Left open overnight')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Recorded in this day by way of paying' })).toBeTruthy()
    expect(screen.getByText('Recorded in this day')).toBeTruthy()
    expect(screen.getByText('2 recorded in this day, owed by the HMO')).toBeTruthy()
    expect(screen.queryByText('Recorded today')).toBeNull()
    expect(screen.queryByText(/recorded today, owed/)).toBeNull()
  })

  it('opens with, and closes a busy day on, a true count above ₦1,000,000.00', async () => {
    commerceApi.currentShift = async () => ok(null)
    const openShift = vi.fn(async (..._args: unknown[]) => ok({ ...openDay, openingCashKobo: 125_000_000 }))
    commerceApi.openShift = openShift
    const { unmount } = renderDept(<EndOfDay />)
    fireEvent.change(await screen.findByLabelText('Cash in the drawer now'), { target: { value: '1,250,000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Open day' }))
    await waitFor(() => expect(openShift).toHaveBeenCalled())
    expect(openShift.mock.calls[0]![1]).toBe(125_000_000)
    unmount()
    // ₦1,500,000 expected in the drawer after a busy day: the true count is sent, and the day closes.
    const busy: Shift = { ...openDay, totals: [{ method: 'cash', count: 240, amountKobo: 149_000_000 }], expectedCashKobo: 150_000_000 }
    commerceApi.currentShift = async () => ok(busy)
    const closeShift = vi.fn(async (..._args: unknown[]) => ok({ ...busy, closedAt: '2026-11-26T18:00:00Z', countedCashKobo: 150_000_000, differenceKobo: 0, version: 3 }))
    commerceApi.closeShift = closeShift
    renderDept(<EndOfDay />)
    fireEvent.change(await screen.findByLabelText('Cash counted'), { target: { value: '1,500,000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close day' }))
    expect(screen.queryByText(/Type an amount up to/)).toBeNull()
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Close the day?' })).getByRole('button', { name: 'Close day' }))
    await waitFor(() => expect(closeShift).toHaveBeenCalled())
    expect(closeShift.mock.calls[0]![2]).toBe(150_000_000)
  })

  const TILLS = { dayCloseBy: 'till' as const, tills: [{ id: TILL_ID, name: 'Front till', active: true }, { id: 'b3333333-3333-4333-8333-333333333333', name: 'Back till', active: true }] }
  const CASHIER = ['billing.catalogue.read', 'billing.bill.read', 'billing.bill.create', 'billing.payment.record', 'billing.shift.own']

  it('with a day per till, never asks a cashier’s session for every open day (billing.shift.manage), and opens the till picked', async () => {
    as(CASHIER)
    commerceApi.paymentSettings = async () => ok(settingsOf(TILLS))
    const shifts = vi.fn(async () => refused('BILLING_NOT_ALLOWED', 'Your role here does not include this. Ask a billing officer or administrator.', 403))
    commerceApi.shifts = shifts
    const current = vi.fn(async (..._args: unknown[]) => ok(null))
    commerceApi.currentShift = current
    renderDept(<EndOfDay />)
    fireEvent.click(await screen.findByRole('radio', { name: /Back till/ }))
    expect(await screen.findByRole('button', { name: 'Open Back till' })).toBeTruthy()
    expect(current.mock.calls[0]![1]).toEqual({ tillId: 'b3333333-3333-4333-8333-333333333333' })
    expect(shifts).not.toHaveBeenCalled()
    expect(screen.queryByText('Checking…')).toBeNull()
    expect(screen.queryByText(/Couldn’t check which tills are open/)).toBeNull()
    expect(screen.queryByText(/Your role here does not include this/)).toBeNull()
  })

  it('moves through the tills with the arrow keys, and is one Tab stop', async () => {
    as(CASHIER)
    commerceApi.paymentSettings = async () => ok(settingsOf(TILLS))
    commerceApi.currentShift = async () => ok(null)
    renderDept(<EndOfDay />)
    const front = await screen.findByRole('radio', { name: /Front till/ })
    const back = screen.getByRole('radio', { name: /Back till/ })
    expect([front.tabIndex, back.tabIndex]).toEqual([0, -1])
    front.focus()
    fireEvent.keyDown(front, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(back)
    expect(back.getAttribute('aria-checked')).toBe('true')
    expect(await screen.findByRole('button', { name: 'Open Back till' })).toBeTruthy()
    expect(document.activeElement).toBe(back)
  })

  it('with a day per till, shows those who manage the days which tills are open', async () => {
    commerceApi.paymentSettings = async () => ok(settingsOf(TILLS))
    const shifts = vi.fn(async (..._args: unknown[]) => ok({ items: [{ ...openDay, scope: 'till', tillId: TILL_ID, tillName: 'Front till' }], nextPage: null }))
    commerceApi.shifts = shifts
    renderDept(<EndOfDay />)
    const front = await screen.findByRole('radio', { name: /Front till/ })
    await waitFor(() => expect(within(front).getByText('Open')).toBeTruthy())
    expect(within(screen.getByRole('radio', { name: /Back till/ })).getByText('Closed')).toBeTruthy()
    expect(shifts.mock.calls[0]![1]).toEqual({ status: 'open' })
  })

  it('opens to an administrator who sees every day but has none of their own: the overview only', async () => {
    as(['billing.settings.manage', 'billing.catalogue.read', 'billing.bill.read', 'billing.shift.manage', 'billing.report.read'])
    const current = vi.fn(async () => ok(null))
    commerceApi.currentShift = current
    const shifts = vi.fn(async (..._args: unknown[]) => ok({ items: [openDay], nextPage: null }))
    commerceApi.shifts = shifts
    renderDept(<EndOfDay />)
    expect(await screen.findByText('Opened by Bola Cashier')).toBeTruthy()
    expect(shifts.mock.calls[0]![1]).toEqual(expect.objectContaining({ date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }))
    expect(current).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Open day' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close day' })).toBeNull()
  })

  it('shows such an administrator every till’s state without a till to open', async () => {
    as(['billing.settings.manage', 'billing.bill.read', 'billing.shift.manage'])
    commerceApi.paymentSettings = async () => ok(settingsOf(TILLS))
    const current = vi.fn(async () => ok(null))
    commerceApi.currentShift = current
    commerceApi.shifts = async () => ok({ items: [{ ...openDay, scope: 'till', tillId: TILL_ID, tillName: 'Front till' }], nextPage: null })
    renderDept(<EndOfDay />)
    const front = (await screen.findByText('Front till')).closest('li')!
    await waitFor(() => expect(within(front).getByText('Open')).toBeTruthy())
    expect(screen.queryByRole('radio')).toBeNull()
    expect(current).not.toHaveBeenCalled()
  })
})

describe('Home’s billing card', () => {
  it('reads today’s numbers, with HMO cover as owed and not collected', async () => {
    commerceApi.billSummary = async () => ok({ date: '2026-11-26', billedKobo: 650000, collectedKobo: 300000, waivedKobo: 0, hmoCoveredKobo: 200000,
      outstandingKobo: 150000, billCount: 3 })
    renderDept(<HomeBillingTodayCard facilityId={DEMO_HOSPITAL_ID} />)
    expect(await screen.findByText('Today · 3 bills')).toBeTruthy()
    expect(screen.getByText('Recorded today, owed by HMOs, not collected')).toBeTruthy()
    expect(screen.getByText('₦3,000.00')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open payments' }).getAttribute('href')).toBe('/provider/payments')
  })

  it('shows nothing where billing is not switched on', async () => {
    commerceApi.billSummary = async () => off()
    const { container } = renderDept(<HomeBillingTodayCard facilityId={DEMO_HOSPITAL_ID} />)
    await waitFor(() => expect(container.textContent).toBe(''))
  })
})

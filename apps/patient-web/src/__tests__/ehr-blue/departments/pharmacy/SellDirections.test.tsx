import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Link } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bill, CatalogueItem, PaymentSettings, StockLine, WalkInOrder } from '../../../../ehr-blue/departments/commerce/api'
import { howMany } from '../../../../ehr-blue/departments/pharmacy/printOrShare'
import { Sell } from '../../../../ehr-blue/departments/pharmacy/Sell'
import { DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { billOf, ok, refused, settingsOf } from '../commerce/billingFixtures'

/**
 * Directions at the pharmacy counter: offered on every medicine and never needed, kept on the page through every step, and
 * on the Medicine list to print or share after the sale. The server does not keep them, so the page never says that they are
 * saved, and asks before it would lose them. Every medicine, person and pharmacy here is fictional.
 */
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
const pdf = vi.hoisted(() => ({ paperPdf: vi.fn(async (_root: Element, _options: { size: string; title: string }) => new Blob(['%PDF-'], { type: 'application/pdf' })) }))
const saved = vi.hoisted(() => ({ saveFile: vi.fn() }))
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
vi.mock('../../../../print/paperPdf', () => pdf)
vi.mock('../../../../download', () => saved)

const SELLER = ['pharmacy.walk-in.create', 'pharmacy.dispensing.create', 'pharmacy.stock.read', 'billing.catalogue.read', 'billing.bill.read',
  'billing.bill.create', 'billing.payment.record', 'billing.shift.own']
const item = (patch: Partial<CatalogueItem>): CatalogueItem => ({ id: 'cat-demo', kind: 'drug', name: 'Demozole', strength: '500 mg', form: 'tablet', packSize: 'Strip of 10',
  prescriptionOnly: false, prices: { cashKobo: 20_000, hmo: [] }, stockKept: false, active: true, version: 1, ...patch })
const DEMOZOLE = item({})
const TESTAMOX = item({ id: 'cat-testamox', name: 'Testamox', strength: '250 mg', form: 'capsule', packSize: null, stockKept: true })
const SAMPLOCIN = item({ id: 'cat-samplocin', name: 'Samplocin', prescriptionOnly: true })
/** Priced by the bottle, and counted in bottles. */
const SYRUP = item({ id: 'cat-syrup', name: 'Demo syrup', strength: '120 mg/5 ml', form: 'liquid', packSize: '60 ml bottle', stockKept: true })
/** Priced by the strip, and counted in capsules. */
const STRIPOCIN = item({ id: 'cat-stripocin', name: 'Stripocin', strength: '500 mg', form: 'capsule', stockKept: true })
const BANDAGE = item({ id: 'cat-bandage', kind: 'other', name: 'Demo bandage', strength: null, packSize: null })
const shelf = (catalogueItemId: string, name: string, unit: string): Partial<StockLine> => ({ catalogueItemId, name, onHand: 90, expiredOnHand: 0, unit, batches: [], version: 1 })
const SHELF = [shelf('cat-testamox', 'Testamox', 'capsules'), shelf('cat-syrup', 'Demo syrup', 'bottles'), shelf('cat-stripocin', 'Stripocin', 'capsules')]
const PRICED = [DEMOZOLE, TESTAMOX, SAMPLOCIN, SYRUP, STRIPOCIN, BANDAGE]

/** The sale as the server makes it of an order: one line for each item, and nothing of the directions. */
const saleOf = (order: WalkInOrder, patch: Partial<Bill> = {}): Bill => {
  const lines = order.items.map((line, index) => {
    const from = PRICED.find(one => one.id === line.catalogueItemId)!
    const quantity = line.quantity ?? 1
    return { id: `line-${index}`, catalogueItemId: from.id, name: [from.name, from.strength].filter(Boolean).join(' '), kind: from.kind, quantity,
      unitKobo: 20_000, totalKobo: 20_000 * quantity, workItemId: null, origin: 'counter' as const, cancelled: false }
  })
  const totalKobo = lines.reduce((sum, line) => sum + line.totalKobo, 0)
  return billOf({ id: 'sale-1', number: 'B-000600', source: 'pharmacy', counter: true, patient: null, visit: null, lines, totalKobo, hmoCoveredKobo: 0, hmoCovers: [],
    status: 'paid', paidKobo: totalKobo, dueKobo: 0, receiptNumber: 'R-2026-000601', createdAt: '2026-11-26T09:00:00Z', version: 2, payments: [], ...patch })
}
const unpaid = (order: WalkInOrder, patch: Partial<Bill> = {}) => {
  const sale = saleOf(order)
  return { ...sale, status: 'unpaid' as const, paidKobo: 0, dueKobo: sale.totalKobo, receiptNumber: null, version: 1, ...patch }
}
const settings = (patch: Partial<PaymentSettings> = {}) => settingsOf({ wherePaid: 'counter', methods: ['cash'], hmos: [], transferAccount: null, ...patch })

/** What the counter sent, each time. */
let sent: { order: WalkInOrder; key: string }[] = []
const walkIn = (answer: (order: WalkInOrder) => unknown) => {
  commerceApi.pharmacyWalkIn = (async (_facility: string, order: WalkInOrder, key: string) => { sent.push({ order, key }); return answer(order) }) as never
}

function open(permissions = SELLER, over: Partial<PaymentSettings> = {}) {
  session.facility = fakeFacility([...permissions], { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['pharmacist'] })
  commerceApi.paymentSettings = async () => ok(settings(over))
  return renderDept(<><Link to="/another">Another page</Link><Sell /></>, { route: '/provider/pharmacy/sell' })
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(button(name)) }) }
const add = async (name: string) => { const card = await screen.findByRole('button', { name: new RegExp(`^Add: ${name}`) }); await act(async () => { fireEvent.click(card) }) }
const type = (part: string, value: string, name = 'Demozole 500 mg') =>
  fireEvent.change(within(screen.getByRole('group', { name: `Directions: ${name}` })).getByLabelText(new RegExp(`^${part}`)), { target: { value } })
/** Directions typed on Demozole, in all three boxes. */
async function direct() {
  await add('Demozole')
  await press('Directions: Demozole 500 mg')
  type('How much each time', '1 tablet'); type('How often', 'Twice daily'); type('Anything else', 'After food, for 5 days')
}
const takePayment = async () => { await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^Take payment/ })[0]!) }) }
const closeDrawer = async () => {
  await screen.findByRole('dialog')
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}
const toDone = async () => {
  await takePayment()
  await press('Handed over')
  await screen.findByRole('heading', { name: 'Sale complete' })
}
const list = () => screen.getByRole('region', { name: 'Medicine list' })
/** The browser's print, over once its dialog is closed. */
const printed = async (name: string) => { await press(name); await act(async () => { window.dispatchEvent(new Event('beforeprint')); window.dispatchEvent(new Event('afterprint')) }) }

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  sent = []
  vi.spyOn(window, 'print').mockImplementation(() => {})
  pdf.paperPdf.mockClear(); saved.saveFile.mockClear()
  commerceApi.catalogueItems = async () => ok({ items: PRICED, nextPage: null })
  commerceApi.stock = async () => ok({ items: SHELF, nextPage: null })
  walkIn(order => ok({ workItemIds: [], bill: saleOf(order) }))
  commerceApi.handOverSale = (async () => ok({ bill: { ...saleOf(sent.at(-1)!.order), handedOverAt: '2026-11-26T09:10:00Z', version: 3 } })) as never
})
afterEach(() => {
  window.dispatchEvent(new Event('afterprint'))
  for (const name of ['share', 'canShare']) Reflect.deleteProperty(navigator, name)
  vi.restoreAllMocks()
})

describe('directions in the basket', () => {
  it('are offered on every medicine, not only a prescription-only one, and not on what isn’t a medicine', async () => {
    open()
    await add('Demozole'); await add('Testamox'); await add('Demo bandage')
    expect(button('Directions: Demozole 500 mg')).toBeTruthy()
    expect(button('Directions: Testamox 250 mg')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Directions: Demo bandage/ })).toBeNull()
  })

  it('are never needed: a sale without any is sent, paid, handed over and followed by the next as before', async () => {
    open()
    await add('Demozole')
    await toDone()
    expect(sent.map(({ order }) => order.items)).toEqual([[{ catalogueItemId: 'cat-demo', quantity: 1 }]])
    expect(button('Print receipt')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/only copy|does not save/)
    await press('New sale')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText('Search drugs and items')).toBeTruthy()
  })

  it('go with the sale as far as an order has a place for them, and are never said to be saved', async () => {
    open()
    await direct()
    await toDone()
    expect(sent[0]!.order.items).toEqual([{ catalogueItemId: 'cat-demo', quantity: 1, dose: '1 tablet', frequency: 'Twice daily' }])
    expect(document.body.textContent).not.toMatch(/directions (are|were) saved|saved (with|on) the sale/i)
    expect(document.body.textContent).toContain('Health ID does not save them.')
  })

  it('stay through a refused sale, a payment drawer that is closed again, and the hand-over page', async () => {
    const answers: ((order: WalkInOrder) => unknown)[] = [() => refused('OUT_OF_STOCK', 'Not enough in stock.', 409), order => ok({ workItemIds: [], bill: unpaid(order) })]
    walkIn(order => answers.shift()!(order))
    open()
    await direct()
    await takePayment()
    expect(await screen.findByText('Not enough in stock.')).toBeTruthy()
    expect((screen.getByLabelText(/^Anything else/) as HTMLInputElement).value).toBe('After food, for 5 days')
    await takePayment()
    await closeDrawer()
    expect(list().textContent).toContain('How often: Twice daily')
    // Paid meanwhile, as the bill says when it is read again.
    commerceApi.bill = (async () => ok(saleOf(sent[1]!.order))) as never
    await press(/^Take payment/)
    await closeDrawer()
    expect(await screen.findByText('1 tablet · Twice daily · After food, for 5 days')).toBeTruthy()
  })

  it('are read out on the page that hands the medicine over, and offered to print where it is refused', async () => {
    commerceApi.handOverSale = (async () => refused('OUT_OF_STOCK', 'Not enough in stock.', 409)) as never
    open()
    await direct()
    await takePayment()
    expect(await screen.findByText('1 tablet · Twice daily · After food, for 5 days')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Medicine list' })).toBeNull()
    await press('Handed over')
    expect(await screen.findByText('Not enough in stock.')).toBeTruthy()
    expect(list().textContent).toContain('Also: After food, for 5 days')
    expect(document.body.textContent).toContain('Print or share the Medicine list before you leave this page.')
  })

  it('can be printed by a role that can’t hand over', async () => {
    open(SELLER.filter(permission => permission !== 'pharmacy.dispensing.create'))
    await direct()
    await takePayment()
    expect(await screen.findByText('A pharmacist hands it over')).toBeTruthy()
    expect(list().textContent).toContain('How much each time: 1 tablet')
  })

  it('typed or changed after an answer was lost: the same order goes again, so the sale isn’t made twice', async () => {
    const answers: ((order: WalkInOrder) => unknown)[] = [() => ({ ok: false, error: 'Couldn’t reach Health ID. Check the connection and try again.', status: 0 }), order => ok({ workItemIds: [], bill: saleOf(order) })]
    walkIn(order => answers.shift()!(order))
    open()
    await add('Demozole')
    await press('Directions: Demozole 500 mg')
    type('How much each time', '1 tablet')
    await takePayment()
    expect(await screen.findByText('We don’t know yet if the sale was made')).toBeTruthy()
    type('How much each time', '2 tablets')
    await toDone()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
    await press('Medicine list')
    expect(list().textContent).toContain('How much each time: 2 tablets')
  })

  it('and a sale that was refused is a new one with the directions as they are now', async () => {
    const answers: ((order: WalkInOrder) => unknown)[] = [() => refused('OUT_OF_STOCK', 'Not enough in stock.', 409), order => ok({ workItemIds: [], bill: saleOf(order) })]
    walkIn(order => answers.shift()!(order))
    open()
    await direct()
    await takePayment()
    await screen.findByText('Not enough in stock.')
    type('How much each time', '2 tablets')
    await toDone()
    expect(sent.map(({ order }) => order.items[0]!.dose)).toEqual(['1 tablet', '2 tablets'])
    expect(sent[1]!.key).not.toBe(sent[0]!.key)
  })
})

describe('the Medicine list', () => {
  it('has each medicine’s name, strength, how many and directions, the date and the pharmacy, and no price, Health ID or anything that isn’t a medicine', async () => {
    commerceApi.receipt = async () => ok({ receiptNumber: 'R-2026-000601', issuedAt: '2026-11-26T09:05:00Z', issuedBy: 'Ade Pharmacist',
      facility: { name: 'Demo Pharmacy', address: '1 Sample Street', phone: null }, bill: saleOf(sent[0]!.order) })
    open()
    await direct(); await add('Testamox'); await add('Demo bandage')
    await press('One more: Testamox 250 mg')
    await toDone()
    await press('Medicine list')
    const words = list().textContent
    expect(words).toContain('Demozole 500 mgHow many: 1 × Strip of 10How much each time: 1 tabletHow often: Twice dailyAlso: After food, for 5 days')
    expect(words).toContain('Testamox 250 mgHow many: 2 (capsules)The pharmacy wrote no directions.')
    expect(words).toContain('26 Nov 2026 · Bill B-000600')
    expect(words).toContain('Demo Pharmacy1 Sample Street')
    expect(words).not.toMatch(/₦|HID-|Demo bandage|Prescriber/)
  })

  it('counts as the price list does, and with the number alone where the stock is counted in something else', async () => {
    open()
    for (const name of ['Demozole', 'Testamox', 'Demo syrup', 'Stripocin']) await add(name)
    await press('One more: Demo syrup 120 mg/5 ml')
    await toDone()
    await press('Medicine list')
    const counted = [...list().querySelectorAll('li')].map(row => row.textContent?.replace('The pharmacy wrote no directions.', ''))
    expect(counted).toEqual(['Demozole 500 mgHow many: 1 × Strip of 10', 'Testamox 250 mgHow many: 1 (capsule)', 'Demo syrup 120 mg/5 mlHow many: 2 × 60 ml bottle', 'Stripocin 500 mgHow many: 1'])
  })

  it.each([
    [1, null, 'capsules', '1 (capsule)'], [3, null, 'capsule', '3 (capsules)'], [1, null, 'Boxes', '1 (box)'], [2, null, 'pessary', '2 (pessaries)'],
    [1, null, 'blister card', '1 (blister card)'], [4, ' ', null, '4'], [1, 'Strip of 10', null, '1 × Strip of 10'], [2, 'Strip of 10', 'strips', '2 × Strip of 10'],
    [1, '15 g tube', 'tubes', '1 × 15 g tube'], [1, 'Vial', 'vials', '1 × Vial'], [1, 'Strip of 10 tablets', 'tablets', '1'], [1, '100 tablets', 'tablets', '1'],
    [1, '100 tablet', 'tablet', '1'], [1, '200 doses', 'inhalers', '1'],
  ] as const)('%s, priced by “%s” and counted in “%s”, is “%s”', (quantity, pack, unit, words) => {
    expect(howMany(quantity, pack, unit)).toBe(words)
  })

  /** Samplocin, with the prescription it needs. */
  async function addPrescribed() {
    await add('Samplocin')
    const sheet = await screen.findByRole('dialog', { name: 'Doctor’s prescription' })
    fireEvent.change(within(sheet).getByLabelText(/^Prescriber’s name/), { target: { value: 'Dr Bisi Sample' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Add to basket' })) })
  }

  it('names the prescriber where there was a prescription', async () => {
    open()
    await addPrescribed()
    await toDone()
    await press('Medicine list')
    expect(list().textContent).toContain('PrescriberDr Bisi Sample')
    expect(list().textContent).not.toMatch(/Prescription for|Hospital or clinic|Prescription date/)
  })

  it('says which medicine the prescription was for, where others on the list needed none', async () => {
    open()
    await add('Demozole'); await addPrescribed(); await add('Testamox')
    await toDone()
    await press('Medicine list')
    expect(list().textContent).toContain('Prescription forSamplocin 500 mgPrescriberDr Bisi Sample')
  })

  it('isn’t offered for a sale with no medicine in it', async () => {
    open()
    await add('Demo bandage')
    await toDone()
    expect(button('Print receipt')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Medicine list' })).toBeNull()
  })
})

it('Print and Share stand over the paper, so that a phone shows them without a scroll however long the receipt is', async () => {
  open()
  await add('Demozole')
  await toDone()
  const over = (name: string, paper: Element) => button(name).compareDocumentPosition(paper) & Node.DOCUMENT_POSITION_FOLLOWING
  const receipt = document.querySelector('[data-receipt-print=""]')!
  expect(over('Print receipt', receipt)).toBeTruthy()
  expect(over('Save as PDF', receipt)).toBeTruthy()
  await press('Medicine list')
  expect(over('Print list', list())).toBeTruthy()
})

describe('the only copy of the directions', () => {
  const ONLY = 'This is the only copy of the directions'

  it('is said before “New sale”, which asks first, and goes on at once once the list was printed', async () => {
    open()
    await direct()
    await toDone()
    expect(screen.getByText(ONLY)).toBeTruthy()
    expect(document.body.textContent).toContain('Print or share the Medicine list before “New sale”.')
    await press('New sale')
    const asked = await screen.findByRole('dialog', { name: 'New sale?' })
    expect(asked.textContent).toContain('The directions you typed are only on this page. Health ID does not save them. Print or share the Medicine list first.')
    await act(async () => { fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' })) })
    // The receipt is no copy of them.
    await printed('Print receipt')
    expect(screen.getByText(ONLY)).toBeTruthy()
    await press('Medicine list'); await printed('Print list')
    expect(screen.queryByText(ONLY)).toBeNull()
    expect(screen.getByText('Check that you have the Medicine list')).toBeTruthy()
    await press('New sale')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText('Search drugs and items')).toBeTruthy()
  })

  it('stays the only one where the browser refused to print', async () => {
    vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('refused') })
    open()
    await direct()
    await toDone()
    await press('Medicine list'); await press('Print list')
    expect(await screen.findByText('Not printed. Press Print list again.')).toBeTruthy()
    expect(screen.getByText(ONLY)).toBeTruthy()
  })

  it('is not lost by leaving the page, in the basket, at the hand-over or after the sale, without being asked', async () => {
    open()
    await direct()
    const leave = async () => { await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Another page' })) }); return screen.findByRole('dialog', { name: 'Leave this page?' }) }
    const stay = async (asked: HTMLElement) => { await act(async () => { fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' })) }) }
    let asked = await leave()
    expect(asked.textContent).toContain('This sale isn’t made yet. If you leave now, it is lost, with the directions you typed.')
    await stay(asked)
    await takePayment()
    asked = await leave()
    expect(asked.textContent).toContain('Press Handed over first, then print or share the Medicine list.')
    await stay(asked)
    await press('Handed over')
    asked = await leave()
    expect(asked.textContent).toContain('Print or share the Medicine list first.')
    await stay(asked)
    const closing = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(closing)
    expect(closing.defaultPrevented).toBe(true)
  })

  it('and nothing is asked of a page with no directions on it', async () => {
    open()
    await add('Demozole')
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Another page' })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    const closing = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(closing)
    expect(closing.defaultPrevented).toBe(false)
  })

  it('can be printed while a transfer is still to be confirmed, before the next customer is served', async () => {
    walkIn(order => ok({ workItemIds: [], bill: { ...saleOf(order), pendingCheckKobo: 20_000, payments: [{ id: 'pay-t', method: 'transfer' as const, amountKobo: 20_000,
      reference: '0091', receivedBy: 'Bola Cashier', receivedAt: '2026-11-26T09:05:00Z', voided: false, status: 'pending_check' as const, receiptNumber: 'R-2026-000601' }] } }))
    open()
    await direct()
    await takePayment()
    await closeDrawer()
    expect(screen.getByText(ONLY)).toBeTruthy()
    expect(list().textContent).toContain('How often: Twice daily')
    await press('New sale')
    expect((await screen.findByRole('dialog', { name: 'New sale?' })).textContent).toContain('Print or share the Medicine list first.')
  })
})

describe('sharing', () => {
  /** A device with a share list for files. */
  function shares(share: (data: { files: File[] }) => Promise<void>) {
    const spy = vi.fn(share)
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
    Object.defineProperty(navigator, 'share', { configurable: true, value: spy })
    return spy
  }
  const failed = (name: string) => () => Promise.reject(new DOMException('', name))
  const said = () => screen.getAllByRole('status').map(status => status.textContent).join('|')

  it('makes a PDF on this device and gives it to the device’s own list, named by the paper and its number only', async () => {
    const share = shares(async () => {})
    open()
    await direct()
    await toDone()
    expect(document.body.textContent).toContain('Health ID sends nothing. Check the number or email before you send. Anyone with the file can read it.')
    await press('Share receipt')
    expect(share.mock.calls[0]![0].files[0]!.name).toBe('Receipt R-2026-000601.pdf')
    expect(said()).toContain('Finish sending it in the app you picked.')
    // The receipt has none of the directions.
    expect(screen.getByText('This is the only copy of the directions')).toBeTruthy()
    await press('Medicine list'); await press('Share list')
    expect(share.mock.calls[1]![0]).toEqual({ files: [expect.objectContaining({ name: 'Medicine list B-000600.pdf', type: 'application/pdf' })] })
    expect(pdf.paperPdf.mock.calls[1]![1]).toEqual({ size: 'slip', title: 'Demo Pharmacy · Medicine list' })
    expect(screen.queryByText('This is the only copy of the directions')).toBeNull()
    expect(saved.saveFile).not.toHaveBeenCalled()
  })

  it('closed with nothing picked: says so, and the directions still have no other copy', async () => {
    shares(failed('AbortError'))
    open()
    await direct()
    await toDone()
    await press('Medicine list'); await press('Share list')
    expect(said()).toContain('Nothing was shared. Press Share list to try again.')
    expect(screen.getByText('This is the only copy of the directions')).toBeTruthy()
  })

  it('refused because making the PDF took too long after the press (Safari): it is ready, and the next press shares it as it is', async () => {
    const share = shares(async () => {})
    share.mockImplementationOnce(failed('NotAllowedError'))
    open()
    await direct()
    await toDone()
    await press('Medicine list'); await press('Share list')
    expect(said()).toContain('The PDF is ready. Press Share list again.')
    expect(saved.saveFile).not.toHaveBeenCalled()
    await press('Share list')
    expect(said()).toContain('Finish sending it in the app you picked.')
    expect(pdf.paperPdf).toHaveBeenCalledTimes(1)
  })

  it('never says that it is making the PDF while the share list is open', async () => {
    let close: () => void = () => {}
    shares(() => new Promise(resolve => { close = resolve }))
    open()
    await add('Demozole')
    await toDone()
    await press('Share receipt')
    expect(button('Share receipt').getAttribute('aria-disabled')).toBeNull()
    await act(async () => { close() })
    expect(said()).toContain('Finish sending it in the app you picked.')
  })

  it('on a device that can’t share a file: saves the PDF, and says where it is and what to do', async () => {
    open()
    await direct()
    await toDone()
    expect(screen.queryByRole('button', { name: /^Share/ })).toBeNull()
    await press('Medicine list'); await press('Save as PDF')
    expect(saved.saveFile.mock.calls[0]![1]).toBe('Medicine list B-000600.pdf')
    expect(said()).toContain('Look for the PDF in the Downloads on this device. To send it, open WhatsApp or Gmail and attach it there.')
    expect(screen.queryByText('This is the only copy of the directions')).toBeNull()
  })

  it('brings what came of it into view: on a phone the bar of “New sale” lies over that place', async () => {
    const seen: string[] = []
    Element.prototype.scrollIntoView = function into(this: Element) { seen.push(this.textContent ?? '') }
    try {
      shares(async () => {})
      open()
      await direct()
      await toDone()
      await press('Medicine list'); await press('Share list')
      expect(seen).toContain('Finish sending it in the app you picked.')
    } finally { Reflect.deleteProperty(Element.prototype, 'scrollIntoView') }
  })

  it('with no network for a part of it: says that the PDF could not be made, and Print is still there', async () => {
    shares(async () => {})
    pdf.paperPdf.mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
    open()
    await direct()
    await toDone()
    await press('Medicine list'); await press('Share list')
    expect(said()).toContain('The PDF could not be made. Check your internet and press Share list again. If that doesn’t work, press Print list.')
    expect(screen.getByText('This is the only copy of the directions')).toBeTruthy()
    await press('Share list')
    expect(said()).toContain('Finish sending it in the app you picked.')
  })
})

describe('until Payment setup is saved', () => {
  const SETS_UP = [...SELLER, 'billing.settings.manage']
  const unsaved = { wherePaid: 'cashier' as const, version: 0 }

  it('the way to it asks first where a sale was begun, as it would be lost', async () => {
    open(SETS_UP, unsaved)
    await add('Demozole')
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Open Payment setup' })) })
    const asked = await screen.findByRole('dialog', { name: 'Leave this page?' })
    expect(asked.textContent).toContain('This sale isn’t made yet. If you leave now, it is lost.')
    expect(asked.textContent).not.toContain('directions')
  })

  it('at the payment, says where the sale stays before the way to it is taken', async () => {
    const STAYS = 'This sale stays in Sales & receipts. Take payment from there.'
    walkIn(order => ok({ workItemIds: [], bill: unpaid(order) }))
    commerceApi.bill = (async () => ok(unpaid(sent[0]!.order))) as never
    open(SETS_UP, unsaved)
    await add('Demozole')
    // In the basket nothing is made yet, so nothing stays anywhere.
    expect(document.body.textContent).not.toContain(STAYS)
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^Send to cashier/ })[0]!) })
    expect(await screen.findByRole('heading', { name: 'Pay' })).toBeTruthy()
    const says = screen.getByText('Save Payment setup first').closest('[data-intent]') as HTMLElement
    expect(within(says).getByRole('link', { name: 'Open Payment setup' })).toBeTruthy()
    expect(says.textContent).toContain(STAYS)
  })

  it('says it at the payment too, and takes the payment there once it is saved', async () => {
    walkIn(order => ok({ workItemIds: [], bill: unpaid(order) }))
    commerceApi.bill = (async () => ok(unpaid(sent[0]!.order))) as never
    open(SELLER, unsaved)
    await add('Demozole')
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^Send to cashier/ })[0]!) })
    expect(await screen.findByRole('heading', { name: 'Pay' })).toBeTruthy()
    const says = screen.getByText('Ask your administrator to save Payment setup').closest('[data-intent]') as HTMLElement
    expect(screen.queryByRole('button', { name: /^Take payment/ })).toBeNull()
    commerceApi.paymentSettings = async () => ok(settings({ wherePaid: 'both', version: 1 }))
    await act(async () => { fireEvent.click(within(says).getByRole('button', { name: 'Check again' })) })
    expect(await screen.findByRole('button', { name: /^Take payment/ })).toBeTruthy()
    expect(screen.queryByText('Ask your administrator to save Payment setup')).toBeNull()
  })

  it('a sale is made as before while it is still being read, or can’t be', async () => {
    open(SELLER)
    commerceApi.paymentSettings = async () => refused('UPSTREAM_UNAVAILABLE', 'Health ID can’t be reached just now.', 503)
    await add('Demozole')
    await takePayment()
    expect(sent).toHaveLength(1)
    expect(document.body.textContent).not.toMatch(/Payment setup/)
  })
})

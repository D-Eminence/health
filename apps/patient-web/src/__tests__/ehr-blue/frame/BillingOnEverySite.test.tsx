import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { REAL_FACILITY, SESSION, facility, homeHeading, json, openStaffApp, serve, sessionAt, where, type Answer, type Sent } from './blueHarness'

/*
 * Patient billing on every staff site (Ola's asks): Payments, Take payment, Price list, End of day and Payment setup, each
 * under its own billing code, are listed and open on the Lab, Pharmacy and Migrate sites as on the EHR, once billing has
 * answered at the facility. On the Lab and Pharmacy sites only a cashier or billing officer, who holds none of the lab's
 * or pharmacy's work, has them in the menu (in place of the department's own Till, Settings, Tests & prices and
 * Products & prices); lab and pharmacy staff and administrators keep their menus as they were. Outreach never has them.
 * A cashier lands on Home on the Lab, Migrate and EHR sites, and on the Pharmacy site on Sales & receipts (else the
 * Till) once billing answers, never on Prescriptions' refusal. Every account and facility here is fictional, and the
 * hosts are only set as the page's address: nothing is sent there.
 */
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: true }))
const jsdom = (globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }).jsdom
const servedFrom = window.location.href
afterEach(() => { jsdom.reconfigure({ url: servedFrom }); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules() })

/** hid-system 0157's codes, by role. */
const CASHIER = ['billing.catalogue.read', 'billing.bill.read', 'billing.bill.create', 'billing.payment.record', 'billing.shift.own']
const BILLING_OFFICER = [...CASHIER, 'billing.bill.adjust', 'billing.bill.defer', 'billing.payment.confirm', 'billing.payment.void',
  'billing.payment.waive', 'billing.shift.manage', 'billing.catalogue.manage', 'billing.report.read']
const PHARMACIST = [...CASHIER, 'pharmacy.work-item.read', 'pharmacy.walk-in.create', 'pharmacy.stock.read', 'pharmacy.stock.manage']
const LAB_SCIENTIST = ['billing.catalogue.read', 'billing.bill.read', 'billing.payment.record', 'billing.shift.own', 'lab.work-item.read']
/** 0157's billing codes for admin and org_admin. */
const ADMIN_BILLING = ['billing.settings.manage', 'billing.catalogue.read', 'billing.catalogue.manage', 'billing.bill.read', 'billing.bill.adjust',
  'billing.payment.confirm', 'billing.payment.void', 'billing.payment.waive', 'billing.shift.manage', 'billing.report.read']
/** A hospital administrator after 0136 C6, which took the lab and pharmacy queue reads away: no lab or pharmacy code. */
const ADMIN = ['organization.manage', 'workforce.manage', 'audit.read', 'identity.registration.approve', 'ocr.job.read', ...ADMIN_BILLING]
/** An organisation administrator (0006, 0011, 0024, 0038): never a lab or pharmacy code. */
const ORG_ADMIN = ['organization.manage', 'workforce.manage', 'audit.read', 'identity.registration.write', 'identity.registration.approve',
  'outreach.registration.read', 'outreach.registration.write', 'outreach.campaign.read', 'outreach.campaign.write', ...ADMIN_BILLING]
/** The same, should its outreach codes ever go: then only its administrator codes say it is not a cashier. */
const ORG_ADMIN_NO_OUTREACH = ORG_ADMIN.filter(code => !code.startsWith('outreach.'))

const FINANCE = ['Payments', 'Take payment', 'Price list', 'End of day', 'Payment setup']
const LAB_MONEY = ['Tests & prices', 'Till / End of day', 'Payment setup']
const PHARMACY_MONEY = ['Products & prices', 'Till / End of day', 'Payment setup']
// An administrator opens no day of their own (no billing.shift.own), so has no Till.
const ADMIN_LAB_MONEY = ['Tests & prices', 'Payment setup']
// An administrator confirms transfers, so a pharmacy's menu has Payments for them.
const ADMIN_PHARMACY_MONEY = ['Payments', 'Products & prices', 'Payment setup']

const LAB = 'lab.healthidentitydirectory.com'
const PHARMACY = 'pharmacy.healthidentitydirectory.com'
const MIGRATE = 'migrate.healthidentitydirectory.com'
const OUTREACH = 'outreach.healthidentitydirectory.com'
const EHR = 'ehr.healthidentitydirectory.com'

const PROBE = 'GET /api/v1/commercial/bills/summary'
const SUMMARY = { date: '2026-11-26', billedKobo: 650000, collectedKobo: 300000, waivedKobo: 0, hmoCoveredKobo: 200000, outstandingKobo: 150000, billCount: 3 }
const BILLS = 'GET /api/v1/commercial/bills'
const SETTINGS = 'GET /api/v1/commercial/payment-settings'
const many = (answer: Answer, times = 12): Answer[] => Array.from({ length: times }, () => answer)
/** Billing answers here: the frame's question, Home's billing card and the pages' first reads. */
const billingAnswers = (): Record<string, Answer[]> => ({
  [PROBE]: many(() => json(SUMMARY)),
  [BILLS]: many(() => json({ items: [], nextPage: null, page: 1 })),
  [SETTINGS]: many(() => json({ wherePaid: 'cashier', methods: ['cash'], payBefore: { pharmacy: false, lab: false }, allowDeferredFor: [],
    hmos: [], dayCloseBy: 'facility', tills: [], version: 1 })),
})

/** An answer held until the test lets it go. */
function held(): { answer: Answer; release: (response: Response) => void } {
  let release: (response: Response) => void = () => {}
  const waiting = new Promise<Response>(resolve => { release = resolve })
  return { answer: () => waiting, release }
}

async function openOn(host: string, permissions: readonly string[], path: string, routes: Record<string, Answer[]> = billingAnswers(),
  roles: readonly string[] = ['cashier']): Promise<Sent[]> {
  jsdom.reconfigure({ url: `https://${host}${path}` })
  const current = facility(REAL_FACILITY, 'Riverside Health (fictional)', permissions, roles)
  const sent = serve({ [SESSION]: [sessionAt(current, [current])], ...routes })
  await openStaffApp(path)
  await screen.findByRole('navigation', { name: 'Main navigation' })
  return sent
}

const nav = () => screen.getByRole('navigation', { name: 'Main navigation' })
/** Every page the sidebar lists, its folded groups opened first. */
function listed(): string[] {
  for (const group of within(nav()).queryAllByRole('button', { expanded: false })) fireEvent.click(group)
  return within(nav()).queryAllByRole('link').map(link => link.textContent ?? '')
}
const count = (names: readonly string[], name: string) => names.filter(each => each === name).length

describe('Finance on the Lab, Pharmacy and Migrate sites, once billing answers', () => {
  it.each([[LAB], [PHARMACY], [MIGRATE]])('%s lists Payments, Take payment, Price list and End of day to a cashier, each once', async host => {
    await openOn(host, CASHIER, '/provider')
    await waitFor(() => expect(listed()).toEqual(expect.arrayContaining(['Payments', 'Take payment', 'Price list', 'End of day'])))
    const names = listed()
    for (const name of ['Payments', 'Take payment', 'Price list', 'End of day']) expect(count(names, name), name).toBe(1)
    // Payment setup is billing.settings.manage's, which a cashier does not hold.
    expect(names).not.toContain('Payment setup')
  })

  it.each([[LAB], [PHARMACY], [MIGRATE]])('%s lists Payment setup to a billing officer who holds billing.settings.manage', async host => {
    await openOn(host, [...BILLING_OFFICER, 'billing.settings.manage'], '/provider', billingAnswers(), ['billing_officer'])
    await waitFor(() => expect(listed()).toEqual(expect.arrayContaining(FINANCE)))
    expect(count(listed(), 'Payment setup')).toBe(1)
  })

  it.each([[LAB], [PHARMACY], [MIGRATE]])('%s lists no Take payment without billing.payment.record', async host => {
    await openOn(host, BILLING_OFFICER.filter(code => code !== 'billing.payment.record'), '/provider', billingAnswers(), ['billing_officer'])
    await waitFor(() => expect(listed()).toContain('Payments'))
    expect(listed()).not.toContain('Take payment')
  })

  it.each([[LAB], [PHARMACY], [MIGRATE]])('%s lists none of them before billing has answered', async host => {
    const probe = held()
    await openOn(host, CASHIER, '/provider', { [PROBE]: [probe.answer] })
    await act(async () => {})
    for (const name of [...FINANCE, ...LAB_MONEY, ...PHARMACY_MONEY, 'Sales & receipts']) expect(listed(), name).not.toContain(name)
    await act(async () => { probe.release(json({ code: 'BILLING_NOT_AVAILABLE', detail: 'Billing is not switched on at this facility yet.' }, 404)) })
    for (const name of FINANCE) expect(listed(), name).not.toContain(name)
  })

  it('opens Finance by default for a cashier on the Lab site', async () => {
    await openOn(LAB, CASHIER, '/provider')
    const finance = await within(nav()).findByRole('button', { name: /^Finance/ })
    expect(finance.getAttribute('aria-expanded')).toBe('true')
    expect(within(nav()).getByRole('link', { name: 'Payments' })).toBeDefined()
  })

  it('lists the lab’s own money pages for a cashier on the Lab site no more: only Finance’s', async () => {
    await openOn(LAB, [...CASHIER, 'billing.settings.manage'], '/provider')
    await waitFor(() => expect(listed()).toContain('Payments'))
    const names = listed()
    for (const name of ['Tests & prices', 'Till / End of day']) expect(names, name).not.toContain(name)
    expect(count(names, 'Payment setup')).toBe(1)
  })

  it('lists the pharmacy’s Sales & receipts beside Finance for a cashier, and not its Products & prices, Till or Settings', async () => {
    await openOn(PHARMACY, [...CASHIER, 'billing.settings.manage'], '/provider/payments')
    await waitFor(() => expect(listed()).toContain('Payments'))
    const names = listed()
    expect(names).toContain('Sales & receipts')
    for (const name of ['Products & prices', 'Till / End of day']) expect(names, name).not.toContain(name)
    expect(count(names, 'Payment setup')).toBe(1)
  })

  it('opens Payments at its address on the Migrate site, not sent to /provider', async () => {
    await openOn(MIGRATE, CASHIER, '/provider/payments')
    expect(await screen.findByRole('heading', { level: 1, name: 'Payments' })).toBeDefined()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(where()).toBe('/provider/payments')
  })

  it('never lists them on the Outreach site, and sends their address to /provider', async () => {
    await openOn(OUTREACH, [...CASHIER, 'billing.settings.manage'], '/provider/payments')
    await waitFor(() => expect(where()).toBe('/provider'))
    await act(async () => {})
    for (const name of FINANCE) expect(listed(), name).not.toContain(name)
  })
})

describe('lab and pharmacy staff and administrators keep their menus as they were', () => {
  it('a lab scientist keeps Tests & prices and Till / End of day, and has no Finance', async () => {
    await openOn(LAB, LAB_SCIENTIST, '/provider/laboratory/tests', {
      ...billingAnswers(), 'GET /api/v1/commercial/catalogue-items': many(() => json({ items: [], page: 1, pageSize: 50, more: false })),
    }, ['lab'])
    await waitFor(() => expect(listed()).toEqual(expect.arrayContaining(['Tests & prices', 'Till / End of day'])))
    for (const name of FINANCE) expect(listed(), name).not.toContain(name)
  })

  it('a pharmacist keeps Products & prices and Till / End of day, and has no Finance', async () => {
    await openOn(PHARMACY, PHARMACIST, '/provider/pharmacy/products', {
      ...billingAnswers(), 'GET /api/v1/commercial/catalogue-items': many(() => json({ items: [], page: 1, pageSize: 50, more: false })),
    }, ['pharmacist'])
    await waitFor(() => expect(listed()).toEqual(expect.arrayContaining(['Sales & receipts', 'Products & prices', 'Till / End of day'])))
    for (const name of FINANCE) expect(listed(), name).not.toContain(name)
  })

  // The codes administrators really hold: none of the lab's or the pharmacy's work, yet they are not cashiers.
  it.each([
    [LAB, 'admin', ADMIN, ADMIN_LAB_MONEY, '/provider/laboratory/tests'],
    [PHARMACY, 'admin', ADMIN, ADMIN_PHARMACY_MONEY, '/provider/pharmacy/products'],
    [LAB, 'org_admin', ORG_ADMIN, ADMIN_LAB_MONEY, '/provider/laboratory/tests'],
    [PHARMACY, 'org_admin', ORG_ADMIN, ADMIN_PHARMACY_MONEY, '/provider/pharmacy/products'],
    [LAB, 'org_admin', ORG_ADMIN_NO_OUTREACH, ADMIN_LAB_MONEY, '/provider/laboratory/tests'],
    [PHARMACY, 'org_admin', ORG_ADMIN_NO_OUTREACH, ADMIN_PHARMACY_MONEY, '/provider/pharmacy/products'],
  ])('on %s an %s keeps the department’s own money pages, and has no Finance', async (host, role, codes, money, path) => {
    await openOn(host, codes, path, {
      ...billingAnswers(), 'GET /api/v1/commercial/catalogue-items': many(() => json({ items: [], page: 1, pageSize: 50, more: false })),
    }, [role])
    await waitFor(() => expect(listed()).toEqual(expect.arrayContaining(money)))
    // The department's own pages have the same names here (Payment setup, and a pharmacy's Payments): each listed once.
    for (const name of FINANCE.filter(each => !money.includes(each))) expect(listed(), name).not.toContain(name)
    for (const name of money) expect(count(listed(), name), name).toBe(1)
  })
})

describe('Take payment', () => {
  it('opens Payments on To pay with the search ready, under its own name', async () => {
    const sent = await openOn(LAB, CASHIER, '/provider/take-payment')
    expect(await screen.findByRole('heading', { level: 1, name: 'Take payment' })).toBeDefined()
    const search = screen.getByRole('searchbox', { name: 'Search by bill number, receipt number or name' })
    await waitFor(() => expect(document.activeElement).toBe(search))
    expect(within(screen.getByRole('navigation', { name: 'Bills' })).getByRole('button', { name: /^To pay/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('radio', { name: 'Outstanding balances' })).toBeNull()
    await waitFor(() => expect(sent.some(request => request.route === BILLS)).toBe(true))
    expect(where()).toBe('/provider/take-payment')
  })

  it('has its own guide', async () => {
    const { guideFor } = await import('../../../ehr-blue/frame/pageGuides')
    const guide = guideFor('/provider/take-payment')
    expect(guide?.purpose).toMatch(/payment/)
    expect(guide?.steps.join(' ')).toContain('select Take payment')
    expect(guideFor('/provider/end-of-day')?.steps.join(' ')).toContain('Open day')
  })

  it('names Payments’ button as the page does (Open bill)', async () => {
    const { guideFor } = await import('../../../ehr-blue/frame/pageGuides')
    const steps = guideFor('/provider/payments')?.steps.join(' ') ?? ''
    expect(steps).toContain('Select Open bill')
    expect(steps).not.toContain('View bill')
  })
})

describe('where a cashier lands', () => {
  it.each([[LAB], [MIGRATE], [EHR]])('%s: Home, with today’s billing and its work in Payments', async host => {
    await openOn(host, CASHIER, '/provider')
    expect(await screen.findByRole('heading', { level: 1, name: homeHeading() })).toBeDefined()
    expect(await screen.findByRole('region', { name: 'Patient billing today' })).toBeDefined()
    const workspaces = within(screen.getByRole('region', { name: 'Workspaces' }))
    await waitFor(() => expect(workspaces.getByRole('link', { name: 'Payments' }).getAttribute('href')).toBe('/provider/payments'))
    expect(workspaces.queryByText(/no clinical modules/)).toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(where()).toBe('/provider')
  })

  it('Home says the work is in Payments, not open yet, while billing has not answered', async () => {
    const probe = held()
    await openOn(LAB, CASHIER, '/provider', { [PROBE]: [probe.answer] })
    const workspaces = within(await screen.findByRole('region', { name: 'Workspaces' }))
    expect(workspaces.getByText('Your work here is in Payments, which is not open here yet.')).toBeDefined()
    expect(workspaces.queryByText(/no clinical modules/)).toBeNull()
  })

  it('Home says billing is not switched on here once billing answers 404', async () => {
    await openOn(LAB, CASHIER, '/provider', { [PROBE]: many(() => json({ code: 'BILLING_NOT_AVAILABLE', detail: 'Billing is not switched on at this facility yet.' }, 404)) })
    const workspaces = within(await screen.findByRole('region', { name: 'Workspaces' }))
    await waitFor(() => expect(workspaces.getByText('Your work here is in Payments. Billing is not switched on at this facility yet.')).toBeDefined())
    expect(workspaces.queryByText(/not open here yet/)).toBeNull()
    expect(workspaces.queryByRole('link', { name: 'Payments' })).toBeNull()
  })

  it('pharmacy.: Home while billing has not answered, then Sales & receipts once it does, never Prescriptions', async () => {
    const probe = held()
    await openOn(PHARMACY, CASHIER, '/provider', { [PROBE]: [probe.answer], [BILLS]: many(() => json({ items: [], nextPage: null, page: 1 })) })
    expect(await screen.findByRole('heading', { level: 1, name: homeHeading() })).toBeDefined()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(where()).toBe('/provider')
    await act(async () => { probe.release(json(SUMMARY)) })
    await waitFor(() => expect(where()).toBe('/provider/pharmacy/sales'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Sales & receipts' })).toBeDefined()
    expect(screen.queryByRole('heading', { name: 'Pharmacy unavailable' })).toBeNull()
  })

  it('pharmacy.: the Till for a cashier who reads no bills', async () => {
    await openOn(PHARMACY, CASHIER.filter(code => code !== 'billing.bill.read'), '/provider', {
      'GET /api/v1/commercial/catalogue-items': many(() => json({ items: [], page: 1, pageSize: 50, more: false })),
      [SETTINGS]: billingAnswers()[SETTINGS]!,
    })
    await waitFor(() => expect(where()).toBe('/provider/pharmacy/till'))
    expect(screen.queryByRole('heading', { name: 'Pharmacy unavailable' })).toBeNull()
  })

  it('pharmacy.: a pharmacist still opens on Sell, as before', async () => {
    await openOn(PHARMACY, PHARMACIST, '/provider', {
      ...billingAnswers(), 'GET /api/v1/commercial/catalogue-items': many(() => json({ items: [], page: 1, pageSize: 50, more: false })),
      'GET /api/v1/pharmacy/stock': many(() => json({ items: [], nextPage: null })),
    }, ['pharmacist'])
    await waitFor(() => expect(where()).toBe('/provider/pharmacy/sell'))
  })
})

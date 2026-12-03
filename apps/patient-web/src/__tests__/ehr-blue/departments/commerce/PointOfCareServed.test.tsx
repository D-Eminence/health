import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HID_ENDPOINTS } from '@hid/contracts'
import type { StaffSession } from '../../../../staff/api'
import {
  DEMO_HOSPITAL, DEMO_LABORATORY, LAB_WORK, PHARMACY_WORK, REAL_FACILITY, SESSION, facility, json, openStaffApp, serve, sessionAt, where,
  type Answer, type Sent,
} from '../../frame/blueHarness'
import { DEMO_PHARMACY_ID } from '../harness'

/*
 * The point-of-care pages (parity report 3.1 #20: Payments, Price list, End of day, Payment setup, the lab's New request,
 * Tests & prices, Till and Settings, the pharmacy's Sell, Sales & receipts, Stock, Products & prices, Till and Settings)
 * are patient billing release 1 (hid-system BILL-1), except the lab's New request and sending a result, which no release
 * serves yet. At a real facility the frame asks once whether billing answers there (GET commercial/bills/summary); while
 * it answers 404 (BILLING_NOT_AVAILABLE: switched off until go-live, or a backend before BILL-1) none of the pages is
 * listed or opens, and opening an address sends nothing else; the pharmacy's work list opens without reading payment
 * settings. Once billing answers, the billing pages are listed and open there; the lab's walk-ins and Paper prescription
 * stay at the demo facilities. The four demo facilities keep every page and way in as they had them. The blue EHR runs
 * as clinics have it: the clinic switch on and the real, merged registry. Every account and facility here is fictional.
 */
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../../../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: true }))
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules() })

/** The point-of-care and BILL-1 routes: proposed in the contract registry, not live on any Health ID release yet. */
const UNSERVED = HID_ENDPOINTS.filter(endpoint => endpoint.status === 'proposed' && (endpoint.note?.startsWith('Point of care') || endpoint.note?.startsWith('BILL-1')))
  .map(endpoint => new RegExp(`^(${endpoint.methods.join('|')}) ${endpoint.path.replace(/:[A-Za-z]+/g, '[^/]+')}$`))
/** The one question the frame asks at a real facility: whether billing answers there (numbers only, no patient). */
const PROBE = 'GET /api/v1/commercial/bills/summary'
/** Every billing or point-of-care request sent, the frame's one question left out. */
const unserved = (sent: readonly Sent[]) => sent.map(request => request.route).filter(route => route !== PROBE && UNSERVED.some(pattern => pattern.test(route)))
/** Billing switched off here (hid-system BILL-1 before go-live). */
const billingOff = () => json({ code: 'BILLING_NOT_AVAILABLE', detail: 'Billing is not switched on at this facility yet.' }, 404)
const SUMMARY = { date: '2026-11-26', billedKobo: 650000, collectedKobo: 300000, waivedKobo: 0, hmoCoveredKobo: 200000, outstandingKobo: 150000, billCount: 3 }

// Every permission these pages ask for (docs/POINT_OF_CARE_SPEC.md), held here so that only the facility decides.
const BILLING = ['billing.bill.read', 'billing.catalogue.read', 'billing.shift.own', 'billing.settings.manage', 'billing.payment.confirm']
const LAB_COUNTER_ONLY = ['New request']
const PHARMACY = ['pharmacy.work-item.read', 'pharmacy.walk-in.create', 'pharmacy.stock.read']
const LAB = ['lab.work-item.read', 'lab.walk-in.create']
const CLINICAL = ['identity.patient.read', 'ehr.encounter.read']

/** Each page by its address, with its name. */
const POINT_OF_CARE: readonly (readonly [string, string])[] = [
  ['payments', 'Payments'], ['price-list', 'Price list'], ['end-of-day', 'End of day'], ['payment-setup', 'Payment setup'],
  ['laboratory/new', 'New request'], ['laboratory/tests', 'Tests & prices'], ['laboratory/till', 'Till / End of day'],
  ['laboratory/settings', 'Payment setup'],
  ['pharmacy/sell', 'Sell'], ['pharmacy/sales', 'Sales & receipts'], ['pharmacy/stock', 'Stock'], ['pharmacy/products', 'Products & prices'],
  ['pharmacy/till', 'Till / End of day'], ['pharmacy/settings', 'Payment setup'],
]
const PHARMACY_COUNTER = ['Sell', 'Sales & receipts', 'Stock', 'Products & prices', 'Till / End of day', 'Payment setup']
const LAB_COUNTER = ['New request', 'Tests & prices', 'Till / End of day', 'Payment setup']
const FINANCE = ['Payments', 'Price list', 'End of day', 'Payment setup']

/** The price list read a lab request makes to guess its sample; the reads of a released result's record; sharing a result. */
const CATALOGUE = 'GET /api/v1/commercial/catalogue-items'
const ACCESSION = 'GET /api/v1/lab/accessions/accession-1'
const EXECUTIONS = 'GET /api/v1/lab/specimens/specimen-1/executions'
const SHARE = ['lab.result.share', 'lab.accession.read', 'lab.execution.read']

/** A fictional lab request, accepted and waiting for its sample. */
const toCollect = { id: 'work-item-1', patientId: 'a0000000-0000-4000-8000-0000004f9c2e', version: 1, status: 'accepted',
  testName: 'Haemoglobin', accessionId: null, accessionNumber: null, acceptedAt: '2026-10-09T08:00:00.000Z' }
/** The same request with its result released, and the record the Results page reads for it (fresh answers each time). */
const released = { ...toCollect, status: 'completed', accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123' }
const revision = { version: 1, resultType: 'numeric', numericValue: 13.1, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5',
  abnormalFlag: null, entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-09T10:00:00.000Z',
  releasedAt: '2026-10-09T12:00:00.000Z', correctionReason: null }
const releasedRecord = (): Record<string, Answer[]> => ({
  [LAB_WORK]: [() => json({ items: [released] })],
  [ACCESSION]: [() => json({ id: 'accession-1', accessionNumber: 'ACC-2026-000123', workItemId: 'work-item-1', status: 'open',
    specimens: [{ id: 'specimen-1', accessionId: 'accession-1', specimenIdentifier: 'SPC-000123', specimenType: 'Venous blood', status: 'received', version: 2 }] })],
  [EXECUTIONS]: [() => json({ items: [{ id: 'execution-1', accessionId: 'accession-1', specimenId: 'specimen-1', requestedTestId: 'requested-test-1',
    test: { codeSystem: 'LOINC', code: '718-7', name: 'Hemoglobin' }, patientId: toCollect.patientId, status: 'completed', version: 2,
    result: { id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 1,
      currentReleasedVersion: 1, revisions: [revision] } }] })],
})

const riverside = (permissions: readonly string[], name = 'Riverside Teaching Hospital (fictional)') => facility(REAL_FACILITY, name, permissions)

function sessionOf(current: ReturnType<typeof facility>): StaffSession {
  return { actor: { id: 'staff-demo-1', email: 'demo.clinician@example.test', displayName: 'Demo Clinician', roles: current.roles, permissions: [],
    facilities: [current], facility: current }, expiresAt: '2026-11-30T12:00:00.000Z' } as unknown as StaffSession
}

/** Every page the sidebar lists, its folded groups opened first. */
function linksIn(nav: HTMLElement): string[] {
  for (const group of within(nav).queryAllByRole('button', { expanded: false })) fireEvent.click(group)
  return within(nav).queryAllByRole('link').map(link => link.textContent ?? '')
}

describe('the point-of-care page entries', () => {
  it('open at none of them at a real facility, whatever it holds, and each at a demo facility that holds its permission', async () => {
    const [{ pages }, { pageAllowed }, { basePath }] = await Promise.all([import('../../../../ehr-blue/departments/pages'),
      import('../../../../ehr-blue/frame/pageAccess'), import('../../../../ehr-blue/frame/pageHref')])
    const all = [...CLINICAL, ...BILLING, ...PHARMACY, ...LAB]
    // With the old New walk-in address, which opens New request.
    const entries = [...POINT_OF_CARE.map(([path]) => path), 'laboratory/new-walk-in'].map(path => pages.find(page => basePath(page.path) === path))
    expect(entries.every(Boolean)).toBe(true)
    for (const page of entries) {
      expect(pageAllowed(page!, sessionOf(riverside(all)))).toBe(false)
      expect(pageAllowed(page!, sessionOf(facility(DEMO_HOSPITAL, 'Demo Hospital', all)))).toBe(true)
      // At a demo facility each still needs its own permission, as it did.
      expect(pageAllowed(page!, sessionOf(facility(DEMO_HOSPITAL, 'Demo Hospital', CLINICAL)))).toBe(false)
    }
  })
})

describe('at a real facility', () => {
  it.each(POINT_OF_CARE)('says /provider/%s is not available here, and sends none of the unserved requests', async (path, label) => {
    const here = riverside([...CLINICAL, ...BILLING, ...PHARMACY, ...LAB])
    const sent = serve({ [SESSION]: [sessionAt(here, [here])], [PROBE]: [billingOff] })
    await openStaffApp(`/provider/${path}`)
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(label)
    expect(screen.getByText(`${label} is part of the Health ID demo only`)).toBeDefined()
    expect(screen.getByText('It is not available at Riverside Teaching Hospital (fictional).')).toBeDefined()
    const listed = linksIn(nav)
    for (const name of [...FINANCE, ...PHARMACY_COUNTER]) expect(listed).not.toContain(name)
    expect(listed).toContain('Prescriptions')
    expect(where()).toBe(`/provider/${path}`)
    await waitFor(() => expect(sent.filter(request => request.route === PROBE)).toHaveLength(1))
    expect(unserved(sent)).toEqual([])
  })

  it('opens a pharmacy on Prescriptions, lists none of the counter pages, and reads no payment settings', async () => {
    const pharmacy = riverside([...PHARMACY, ...BILLING], 'Riverside Pharmacy (fictional)')
    const sent = serve({ [SESSION]: [sessionAt(pharmacy, [pharmacy])], [PHARMACY_WORK]: [() => json({ items: [] })], [PROBE]: [billingOff] })
    await openStaffApp('/provider')
    await waitFor(() => expect(where()).toBe('/provider/pharmacy/prescriptions'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Prescriptions' })).toBeDefined()
    const listed = linksIn(screen.getByRole('navigation', { name: 'Main navigation' }))
    expect(listed).toContain('Prescriptions')
    for (const name of PHARMACY_COUNTER) expect(listed).not.toContain(name)
    await waitFor(() => expect(sent.some(request => request.route === PHARMACY_WORK)).toBe(true))
    expect(unserved(sent)).toEqual([])
  })

  it('lists a laboratory’s Work list and Results, and none of its counter pages', async () => {
    const lab = riverside([...LAB, ...BILLING], 'Riverside Laboratory (fictional)')
    serve({ [SESSION]: [sessionAt(lab, [lab])], [PROBE]: [billingOff] })
    // Tests & prices, not the work list: the work list's own payment-settings read waits for #64 (Laboratory.tsx).
    await openStaffApp('/provider/laboratory/tests')
    const nav = await screen.findByRole('navigation', { name: 'Main navigation' })
    const listed = linksIn(nav)
    expect(listed).toEqual(expect.arrayContaining(['Work list', 'Results']))
    for (const name of LAB_COUNTER) expect(listed).not.toContain(name)
  })
})

describe('at a real facility where billing answers (hid-system BILL-1 switched on)', () => {
  it('lists Finance’s pages once the frame has asked, and opens Payments, which reads its bills', async () => {
    const here = riverside([...CLINICAL, ...BILLING])
    const sent = serve({ [SESSION]: [sessionAt(here, [here])], [PROBE]: [() => json(SUMMARY)],
      'GET /api/v1/commercial/bills': [() => json({ items: [], nextPage: null, page: 1 })],
      'GET /api/v1/commercial/payment-settings': [() => json({ wherePaid: 'cashier', methods: ['cash'], payBefore: { pharmacy: false, lab: false },
        allowDeferredFor: ['emergency'], hmos: [], dayCloseBy: 'facility', tills: [], version: 0 })] })
    await openStaffApp('/provider/payments')
    expect(await screen.findByRole('heading', { level: 1, name: 'Payments' })).toBeDefined()
    expect(await screen.findByText('Nothing to pay right now')).toBeDefined()
    const listed = linksIn(screen.getByRole('navigation', { name: 'Main navigation' }))
    expect(listed).toEqual(expect.arrayContaining(FINANCE))
    expect(screen.queryByText(/part of the Health ID demo only/)).toBeNull()
    expect(sent.filter(request => request.route === PROBE)).toHaveLength(1)
    // Billing's requests run for healthcare operations at the session's facility.
    const bills = sent.find(request => request.route === 'GET /api/v1/commercial/bills')!
    expect(bills.headers.get('X-Purpose-Of-Use')).toBe('healthcare-operations')
    expect(bills.headers.get('X-Facility-ID')).toBe(REAL_FACILITY)
  })

  it('lists a laboratory’s Tests & prices, Till and Settings, but not New request, whose route no release serves yet', async () => {
    const lab = riverside([...LAB, ...BILLING], 'Riverside Laboratory (fictional)')
    serve({ [SESSION]: [sessionAt(lab, [lab])], [PROBE]: [() => json(SUMMARY)],
      'GET /api/v1/commercial/catalogue-items': [() => json({ items: [], page: 1, pageSize: 50, more: false })],
      'GET /api/v1/commercial/payment-settings': [() => billingOff()] })
    await openStaffApp('/provider/laboratory/tests')
    expect(await screen.findByRole('heading', { level: 1, name: 'Tests & prices' })).toBeDefined()
    await waitFor(() => expect(linksIn(screen.getByRole('navigation', { name: 'Main navigation' }))).toEqual(expect.arrayContaining(['Tests & prices'])))
    const listed = linksIn(screen.getByRole('navigation', { name: 'Main navigation' }))
    for (const name of LAB_COUNTER_ONLY) expect(listed).not.toContain(name)
  })
})

describe('the live pages that lead into point of care, at a real facility', () => {
  it('offers no Paper prescription, and takes its address to the list without sending anything unserved', async () => {
    const pharmacy = riverside([...PHARMACY, ...BILLING], 'Riverside Pharmacy (fictional)')
    const sent = serve({ [SESSION]: [sessionAt(pharmacy, [pharmacy])], [PHARMACY_WORK]: [() => json({ items: [] }), () => json({ items: [] })], [PROBE]: [billingOff] })
    await openStaffApp('/provider/pharmacy/prescriptions/paper')
    await waitFor(() => expect(where()).toBe('/provider/pharmacy/prescriptions'))
    expect(await screen.findByText('No accepted prescriptions')).toBeDefined()
    expect(screen.queryByRole('link', { name: 'Paper prescription' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Paper prescription' })).toBeNull()
    await act(async () => {})
    expect(unserved(sent)).toEqual([])
  })

  it('opens a lab request waiting for its sample without reading the price list', async () => {
    const lab = riverside([...LAB, ...BILLING, 'lab.accession.create', 'lab.specimen.collect'], 'Riverside Laboratory (fictional)')
    const sent = serve({ [SESSION]: [sessionAt(lab, [lab])], [LAB_WORK]: [() => json({ items: [toCollect] })], [PROBE]: [billingOff] })
    await openStaffApp('/provider/laboratory/work/work-item-1')
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeDefined()
    await act(async () => {})
    // The work list's own payment-settings read waits for #64 (Laboratory.tsx); the request itself reads nothing unserved.
    expect(sent.map(request => request.route)).not.toContain(CATALOGUE)
  })

  it('shows a released result without offering to send it', async () => {
    const lab = riverside([...LAB, ...SHARE], 'Riverside Laboratory (fictional)')
    const sent = serve({ [SESSION]: [sessionAt(lab, [lab])], ...releasedRecord() })
    await openStaffApp('/provider/laboratory/results/work-item-1')
    expect(await screen.findByText('Hemoglobin')).toBeDefined()
    expect(screen.queryByRole('heading', { name: 'Give the result' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Send to/ })).toBeNull()
    expect(unserved(sent)).toEqual([])
  })
})

describe('at the demo facilities, as before', () => {
  it('opens Demo Pharmacy on Sell, with every counter page in its menu', async () => {
    const demo = facility(DEMO_PHARMACY_ID, 'Demo Pharmacy', [...PHARMACY, ...BILLING], ['pharmacist'])
    serve({ [SESSION]: [sessionAt(demo, [demo])] })
    await openStaffApp('/provider')
    await waitFor(() => expect(where()).toBe('/provider/pharmacy/sell'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Sell' })).toBeDefined()
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(linksIn(nav)).toEqual(expect.arrayContaining(['Prescriptions', ...PHARMACY_COUNTER]))
  })

  it('lists every page of Demo Laboratory, and opens Tests & prices', async () => {
    const demo = facility(DEMO_LABORATORY, 'Demo Laboratory', [...LAB, ...BILLING], ['lab'])
    serve({ [SESSION]: [sessionAt(demo, [demo])] })
    await openStaffApp('/provider/laboratory/tests')
    expect(await screen.findByRole('heading', { level: 1, name: 'Tests & prices' })).toBeDefined()
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(linksIn(nav)).toEqual(expect.arrayContaining(['Work list', 'Results', ...LAB_COUNTER]))
    expect(screen.queryByText(/part of the Health ID demo only/)).toBeNull()
  })

  it('lists Finance’s pages at Demo Hospital, and opens Payments, which reads its bills as it did', async () => {
    const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', [...CLINICAL, ...BILLING])
    const sent = serve({ [SESSION]: [sessionAt(demo, [demo])] })
    await openStaffApp('/provider/payments')
    expect(await screen.findByRole('heading', { level: 1, name: 'Payments' })).toBeDefined()
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(linksIn(nav)).toEqual(expect.arrayContaining(FINANCE))
    expect(screen.queryByText(/part of the Health ID demo only/)).toBeNull()
    await waitFor(() => expect(unserved(sent)).toContain('GET /api/v1/commercial/bills'))
  })

  it('offers Paper prescription at Demo Pharmacy, and opens it', async () => {
    const demo = facility(DEMO_PHARMACY_ID, 'Demo Pharmacy', [...PHARMACY, ...BILLING], ['pharmacist'])
    serve({ [SESSION]: [sessionAt(demo, [demo])], [PHARMACY_WORK]: [() => json({ items: [] })] })
    await openStaffApp('/provider/pharmacy/prescriptions')
    const link = await screen.findByRole('link', { name: 'Paper prescription' })
    fireEvent.click(link)
    expect(await screen.findByRole('heading', { level: 1, name: 'Paper prescription' })).toBeDefined()
    expect(where()).toBe('/provider/pharmacy/prescriptions/paper')
  })

  it('reads the price list for a sample guess at Demo Laboratory, as it did', async () => {
    const demo = facility(DEMO_LABORATORY, 'Demo Laboratory', [...LAB, ...BILLING, 'lab.accession.create', 'lab.specimen.collect'], ['lab'])
    const sent = serve({ [SESSION]: [sessionAt(demo, [demo])], [LAB_WORK]: [() => json({ items: [toCollect] })] })
    await openStaffApp('/provider/laboratory/work/work-item-1')
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeDefined()
    await waitFor(() => expect(sent.map(request => request.route)).toContain(CATALOGUE))
  })

  it('offers to send a released result at Demo Laboratory, as it did', async () => {
    const demo = facility(DEMO_LABORATORY, 'Demo Laboratory', [...LAB, ...SHARE], ['lab'])
    serve({ [SESSION]: [sessionAt(demo, [demo])], ...releasedRecord() })
    await openStaffApp('/provider/laboratory/results/work-item-1')
    expect(await screen.findByRole('heading', { name: 'Give the result' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Send to patient: Haemoglobin' })).toBeDefined()
  })
})

/*
 * Behind the production gateway (hid-system gateway/proxy-headers.conf `proxy_intercept_errors on`, error_page 502 503
 * 504), every 5xx from ehr-api or pharmacy-api reaches the browser as the gateway's own 503 UPSTREAM_UNAVAILABLE. Billing
 * switched off is 404 BILLING_NOT_AVAILABLE, which the gateway passes on as it is; but billing on a database without
 * 0162-0167 answers 503 BILLING_UNAVAILABLE (its switched-on check is a function of 0162), and that arrives renamed. Until
 * the page has seen billing answer at the facility, such a failure shows nothing (as the patient page's Appointments
 * card, #350 and #351); once it has, a failure is said in plain words with Try again.
 */
const gateway503 = () => json({ type: 'about:blank', title: 'Service unavailable', status: 503,
  detail: 'A required platform service is temporarily unavailable.', code: 'UPSTREAM_UNAVAILABLE' }, 503)
/** A read is tried three times (the client's read retry), each answered by the gateway's 503. */
const gatewayDown = (): Answer[] => [gateway503, gateway503, gateway503]
const COULD_NOT_REACH = 'Couldn’t reach Health ID. Check the connection and try again.'
const SUMMARY_ROUTE = 'GET /api/v1/commercial/bills/summary'

describe('behind the gateway, which answers billing’s 503 as its own 503 UPSTREAM_UNAVAILABLE', () => {
  it('lists no billing page, and shows no billing card and no error on Home, at a real facility', async () => {
    const here = riverside([...CLINICAL, ...BILLING])
    const sent = serve({ [SESSION]: [sessionAt(here, [here])], [PROBE]: gatewayDown() })
    await openStaffApp('/provider')
    await screen.findByRole('navigation', { name: 'Main navigation' }, { timeout: 10000 })
    await waitFor(() => expect(sent.filter(request => request.route === PROBE)).toHaveLength(3), { timeout: 5000 })
    await act(async () => {})
    const listed = linksIn(screen.getByRole('navigation', { name: 'Main navigation' }))
    for (const name of FINANCE) expect(listed).not.toContain(name)
    expect(screen.queryByRole('region', { name: 'Patient billing today' })).toBeNull()
    expect(screen.queryByText(COULD_NOT_REACH)).toBeNull()
    expect(unserved(sent)).toEqual([])
  }, 20000)

  it('opens a real pharmacy on Prescriptions, with no counter page and no error', async () => {
    const pharmacy = riverside([...PHARMACY, ...BILLING], 'Riverside Pharmacy (fictional)')
    const sent = serve({ [SESSION]: [sessionAt(pharmacy, [pharmacy])], [PHARMACY_WORK]: [() => json({ items: [] })], [PROBE]: gatewayDown() })
    await openStaffApp('/provider/pharmacy')
    await waitFor(() => expect(where()).toBe('/provider/pharmacy/prescriptions'))
    await waitFor(() => expect(sent.filter(request => request.route === PROBE)).toHaveLength(3), { timeout: 5000 })
    await act(async () => {})
    const listed = linksIn(screen.getByRole('navigation', { name: 'Main navigation' }))
    for (const name of PHARMACY_COUNTER) expect(listed).not.toContain(name)
    expect(screen.queryByText(COULD_NOT_REACH)).toBeNull()
    expect(unserved(sent)).toEqual([])
  }, 20000)

  it('shows no billing card and no error on Demo Hospital’s Home while billing has not answered there', async () => {
    const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', [...CLINICAL, ...BILLING], ['org_admin'])
    const sent = serve({ [SESSION]: [sessionAt(demo, [demo])], [SUMMARY_ROUTE]: gatewayDown() })
    await openStaffApp('/provider')
    await screen.findByRole('navigation', { name: 'Main navigation' })
    await waitFor(() => expect(sent.filter(request => request.route === SUMMARY_ROUTE)).toHaveLength(3), { timeout: 5000 })
    await act(async () => {})
    expect(screen.queryByText(COULD_NOT_REACH)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Patient billing today' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open payments' })).toBeNull()
  }, 20000)

  it('says the failure with Try again on Home at a real facility where billing has answered', async () => {
    const here = riverside([...CLINICAL, ...BILLING])
    serve({ [SESSION]: [sessionAt(here, [here])], [SUMMARY_ROUTE]: [() => json(SUMMARY), ...gatewayDown()] })
    await openStaffApp('/provider')
    expect(await screen.findByText(COULD_NOT_REACH, undefined, { timeout: 5000 })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined()
  }, 20000)

  it('says the failure with Try again on Demo Hospital’s Home once billing has answered there', async () => {
    const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', [...CLINICAL, ...BILLING], ['org_admin'])
    const { learnBillingServed } = await import('../../../../ehr-blue/departments/commerce/served')
    learnBillingServed(DEMO_HOSPITAL, true)
    serve({ [SESSION]: [sessionAt(demo, [demo])], [SUMMARY_ROUTE]: gatewayDown() })
    await openStaffApp('/provider')
    expect(await screen.findByText(COULD_NOT_REACH, undefined, { timeout: 5000 })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined()
  }, 20000)
})

/*
 * Home's live billing card while its first read is on its way (the coordinator's review, item 4): until billing has
 * answered at the facility it draws nothing, not even its loading rows, so at a demo facility the card does not appear
 * and then go on the gateway's 503. It appears with its figures once the read answers. Once billing has answered there,
 * a later read shows its loading rows as before, and so does a real facility, where the card shows only after that.
 */
const LOADING_BILLING = 'Loading today’s billing'

/** An answer held until the test lets it go. */
function held(): { answer: Answer; release: (response: Response) => void } {
  let release: (response: Response) => void = () => {}
  const waiting = new Promise<Response>(resolve => { release = resolve })
  return { answer: () => waiting, release }
}

describe('Home’s billing card while its first read is on its way', () => {
  it('draws nothing at Demo Hospital until billing answers, then shows today’s figures', async () => {
    const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', [...CLINICAL, ...BILLING], ['org_admin'])
    const summary = held()
    const sent = serve({ [SESSION]: [sessionAt(demo, [demo])], [SUMMARY_ROUTE]: [summary.answer] })
    await openStaffApp('/provider')
    await screen.findByRole('navigation', { name: 'Main navigation' })
    await waitFor(() => expect(sent.filter(request => request.route === SUMMARY_ROUTE)).toHaveLength(1))
    await act(async () => {})
    expect(screen.queryByRole('region', { name: 'Patient billing today' })).toBeNull()
    expect(screen.queryByRole('status', { name: LOADING_BILLING })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open payments' })).toBeNull()
    await act(async () => { summary.release(json(SUMMARY)) })
    const card = await screen.findByRole('region', { name: 'Patient billing today' })
    expect(within(card).getByText('Today · 3 bills')).toBeDefined()
    expect(within(card).getByText('₦3,000.00')).toBeDefined()
    expect(within(card).queryByRole('status', { name: LOADING_BILLING })).toBeNull()
  })

  it('shows its loading rows at Demo Hospital on a later read, once billing has answered there', async () => {
    const demo = facility(DEMO_HOSPITAL, 'Demo Hospital', [...CLINICAL, ...BILLING], ['org_admin'])
    const { learnBillingServed } = await import('../../../../ehr-blue/departments/commerce/served')
    learnBillingServed(DEMO_HOSPITAL, true)
    const summary = held()
    serve({ [SESSION]: [sessionAt(demo, [demo])], [SUMMARY_ROUTE]: [summary.answer] })
    await openStaffApp('/provider')
    const card = await screen.findByRole('region', { name: 'Patient billing today' })
    expect(within(card).getByRole('status', { name: LOADING_BILLING })).toBeDefined()
    await act(async () => { summary.release(json(SUMMARY)) })
    expect(await within(card).findByText('Today · 3 bills')).toBeDefined()
  })

  it('shows its loading rows at a real facility once billing has answered there, as before', async () => {
    const here = riverside([...CLINICAL, ...BILLING])
    const summary = held()
    serve({ [SESSION]: [sessionAt(here, [here])], [SUMMARY_ROUTE]: [() => json(SUMMARY), summary.answer] })
    await openStaffApp('/provider')
    const card = await screen.findByRole('region', { name: 'Patient billing today' }, { timeout: 5000 })
    expect(within(card).getByRole('status', { name: LOADING_BILLING })).toBeDefined()
    await act(async () => { summary.release(json(SUMMARY)) })
    expect(await within(card).findByText('Today · 3 bills')).toBeDefined()
  })
})

/*
 * The frame's question after a server error (gateway 503, any code, or no answer): it learns nothing, so it is asked
 * again when the window comes back into focus or into view, or the address changes, at most once a minute and three
 * more times in the page's life (each server error counts towards the gateway's alarm). Decided by the status alone,
 * whatever the code. A refusal in billing's own words is an answer. A role that reads no bills is asked through a read
 * it holds. Every account and facility here is fictional.
 */
describe('the frame’s question about billing, asked again after a server error', () => {
  /** The clock this many milliseconds ahead from now on: the time between two questions, without waiting for it. */
  function clockAhead(): (ms: number) => void {
    const real = Date.now.bind(Date)
    let ahead = 0
    vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead)
    return ms => { ahead += ms }
  }
  const asked = (sent: readonly Sent[], route = PROBE) => sent.filter(request => request.route === route).length
  const financeListed = () => linksIn(screen.getByRole('navigation', { name: 'Main navigation' })).includes('Payments')
  const billingUnavailable = () => json({ type: 'about:blank', title: 'Service unavailable', status: 503,
    detail: 'Billing is not available just now.', code: 'BILLING_UNAVAILABLE' }, 503)
  const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) }) }

  it.each([['UPSTREAM_UNAVAILABLE', gateway503], ['BILLING_UNAVAILABLE', billingUnavailable]])(
    'hides billing after a 503 %s, then asks again when the window comes back a minute later, and lists Finance once it answers',
    async (_code, unavailable) => {
      const ahead = clockAhead()
      const here = riverside([...CLINICAL, ...BILLING])
      const sent = serve({ [SESSION]: [sessionAt(here, [here])], [PROBE]: [unavailable, unavailable, unavailable, () => json(SUMMARY), () => json(SUMMARY)] })
      await openStaffApp('/provider')
      await screen.findByRole('navigation', { name: 'Main navigation' })
      await waitFor(() => expect(asked(sent)).toBe(3), { timeout: 5000 })
      await settle()
      expect(financeListed()).toBe(false)
      // Back within the minute: not asked again.
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      await settle()
      expect(asked(sent)).toBe(3)
      ahead(60_000)
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      await waitFor(() => expect(asked(sent)).toBeGreaterThanOrEqual(4))
      await waitFor(() => expect(financeListed()).toBe(true))
    }, 20000)

  it('asks again when the page comes back into view, and when the address changes', async () => {
    const ahead = clockAhead()
    const here = riverside([...CLINICAL, ...BILLING])
    const sent = serve({ [SESSION]: [sessionAt(here, [here])], [PROBE]: [...gatewayDown(), ...gatewayDown(), () => json(SUMMARY), () => json(SUMMARY)],
    })
    await openStaffApp('/provider')
    await screen.findByRole('navigation', { name: 'Main navigation' })
    await waitFor(() => expect(asked(sent)).toBe(3), { timeout: 5000 })
    await settle()
    ahead(60_000)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(asked(sent)).toBe(6), { timeout: 5000 })
    await settle()
    expect(financeListed()).toBe(false)
    ahead(60_000)
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', { name: 'Patients' }))
    await waitFor(() => expect(where()).toBe('/provider/patients'))
    await waitFor(() => expect(asked(sent)).toBe(7), { timeout: 5000 })
    await waitFor(() => expect(financeListed()).toBe(true))
  }, 30000)

  it('asks at most three more times in the page’s life', async () => {
    const ahead = clockAhead()
    const here = riverside([...CLINICAL, ...BILLING])
    const sent = serve({ [SESSION]: [sessionAt(here, [here])], [PROBE]: Array.from({ length: 30 }, () => gateway503) })
    await openStaffApp('/provider')
    await screen.findByRole('navigation', { name: 'Main navigation' })
    await waitFor(() => expect(asked(sent)).toBe(3), { timeout: 5000 })
    for (let again = 1; again <= 4; again += 1) {
      await settle()
      ahead(60_000)
      await act(async () => { window.dispatchEvent(new Event('focus')) })
      if (again <= 3) await waitFor(() => expect(asked(sent)).toBe(3 * (again + 1)), { timeout: 5000 })
    }
    await settle()
    // The first question and three more, each tried three times by the client: never a fifth.
    expect(asked(sent)).toBe(12)
    expect(financeListed()).toBe(false)
  }, 60000)

  it('takes a refusal in billing’s own words (403 BILLING_NOT_ALLOWED) as billing answering, and asks no more', async () => {
    const ahead = clockAhead()
    const here = riverside([...CLINICAL, ...BILLING])
    const sent = serve({ [SESSION]: [sessionAt(here, [here])],
      [PROBE]: [() => json({ code: 'BILLING_NOT_ALLOWED', detail: 'Not for this role.' }, 403), () => json(SUMMARY)] })
    await openStaffApp('/provider')
    await waitFor(() => expect(financeListed()).toBe(true))
    await settle()
    // Home's billing card reads today's figures once billing has answered: that read, and no more questions.
    const before = asked(sent)
    ahead(60_000)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await settle()
    expect(asked(sent)).toBe(before)
  })

  it('asks a role that reads no bills through the price list, and lists Price list once it answers', async () => {
    const here = riverside([...CLINICAL, 'billing.catalogue.read'])
    const sent = serve({ [SESSION]: [sessionAt(here, [here])], [CATALOGUE]: [() => json({ items: [], page: 1, pageSize: 50, more: false })] })
    await openStaffApp('/provider')
    await waitFor(() => expect(linksIn(screen.getByRole('navigation', { name: 'Main navigation' }))).toContain('Price list'))
    expect(asked(sent, CATALOGUE)).toBe(1)
    expect(asked(sent)).toBe(0)
  })

  it('asks a role that only oversees the days through every day’s list', async () => {
    const here = riverside([...CLINICAL, 'billing.shift.manage'])
    const sent = serve({ [SESSION]: [sessionAt(here, [here])], 'GET /api/v1/commercial/shifts': [() => json({ items: [], nextPage: null })] })
    await openStaffApp('/provider')
    await waitFor(() => expect(linksIn(screen.getByRole('navigation', { name: 'Main navigation' }))).toContain('End of day'))
    expect(asked(sent, 'GET /api/v1/commercial/shifts')).toBe(1)
  })
})

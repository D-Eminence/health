import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { DEMO_HOSPITAL, REAL_FACILITY, SESSION, facility, homeHeading, json, openStaffApp, problem, serve, sessionAt, type Answer } from '../frame/blueHarness'

/*
 * Home's Departments card, at every facility: a link to each department the sidebar lists here, built from the very
 * pages the menu lists (its permission, visible(), listed() and what this site serves), with one plain line each and no
 * counts. A real facility gets it as a demo one does (a real hospital's Home used to show none). Every account and
 * facility here is fictional, and the hosts are only set as the page's address: nothing is sent there.
 */
vi.mock('../../../staff/env', () => ({ getEnvironment: () => ({ apiBaseUrl: 'https://gateway.example.test', turnstileSiteKey: null }) }))
vi.mock('../../../ehr-blue/clinicSwitch', () => ({ BLUE_FOR_ALL: true }))
const jsdom = (globalThis as unknown as { jsdom: { reconfigure(options: { url: string }): void } }).jsdom
const servedFrom = window.location.href
afterEach(() => { jsdom.reconfigure({ url: servedFrom }); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules() })

const EHR = 'ehr.healthidentitydirectory.com'
const LAB = 'lab.healthidentitydirectory.com'
const PHARMACY = 'pharmacy.healthidentitydirectory.com'

const FRONT_DESK = ['ehr.appointment.read', 'ehr.appointment.write', 'ehr.encounter.read', 'ehr.encounter.write', 'identity.patient.read']
const NURSE = ['ehr.ed.read', 'ehr.encounter.read', 'ehr.encounter.write', 'identity.patient.read']
const LAB_SCIENTIST = ['lab.work-item.read']
const PHARMACIST = ['pharmacy.work-item.read', 'pharmacy.walk-in.create']
const CASHIER = ['billing.catalogue.read', 'billing.bill.read', 'billing.bill.create', 'billing.payment.record', 'billing.shift.own']
/** Someone holding the work of every department, to see what each site offers of it. */
const EVERY_DEPARTMENT = [...FRONT_DESK, ...NURSE, ...LAB_SCIENTIST, ...PHARMACIST]

const CLINICS = 'GET /api/v1/ehr/appointment-clinics'
const BILLING = 'GET /api/v1/commercial/bills/summary'
const clinics = () => json({ items: [{ clinicId: 'c0000000-0000-4000-8000-0000000000c1', name: 'Medical outpatients (fictional)',
  departmentCode: 'general_outpatient', defaultLengthMinutes: 20, active: true, rowVersion: 1 }] })
const summary = () => json({ date: '2026-11-26', billedKobo: 0, collectedKobo: 0, waivedKobo: 0, hmoCoveredKobo: 0, outstandingKobo: 0, billCount: 0 })
const many = (answer: Answer, times = 12): Answer[] => Array.from({ length: times }, () => answer)

/** An answer held until the test lets it go. */
function held(): { answer: Answer; release: (response: Response) => void } {
  let release: (response: Response) => void = () => {}
  const waiting = new Promise<Response>(resolve => { release = resolve })
  return { answer: () => waiting, release }
}

async function homeAt(host: string | null, permissions: readonly string[], routes: Record<string, Answer[]> = {},
  { id = REAL_FACILITY, roles = ['clinician'] }: { id?: string; roles?: readonly string[] } = {}) {
  if (host) jsdom.reconfigure({ url: `https://${host}/provider` })
  const here = facility(id, 'Riverside Teaching Hospital (fictional)', permissions, roles)
  serve({ [SESSION]: [sessionAt(here, [here])], ...routes })
  await openStaffApp('/provider')
  await screen.findByRole('heading', { level: 1, name: homeHeading() })
}

const card = () => screen.queryByRole('heading', { name: 'Departments' })?.closest('section') ?? null
/** Each department the card names, with where its link goes. */
function departments(): [string, string][] {
  const found = card()
  if (!found) return []
  return within(found).queryAllByRole('link').map(link => [link.querySelector('.font-medium')?.textContent ?? '', link.getAttribute('href') ?? ''])
}
const titles = () => departments().map(([title]) => title)

describe('Home’s Departments card at a real hospital', () => {
  it('lists the waiting list to the front desk, and Appointments only once Health ID says they are served', async () => {
    const clinicsRead = held()
    await homeAt(EHR, FRONT_DESK, { [CLINICS]: [clinicsRead.answer] })
    await waitFor(() => expect(titles()).toEqual(['Waiting list']))
    await act(async () => { clinicsRead.release(clinics()) })
    await waitFor(() => expect(titles()).toEqual(['Appointments', 'Waiting list']))
    expect(departments()).toEqual([['Appointments', '/provider/appointments'], ['Waiting list', '/provider/waiting-list']])
    expect(within(card()!).getByText('The day’s appointments at each clinic.')).toBeDefined()
  })

  it('leaves Appointments out where they are switched off', async () => {
    await homeAt(EHR, FRONT_DESK, { [CLINICS]: [() => problem(503, 'APPOINTMENTS_NOT_AVAILABLE', 'Appointments are not available yet.')] })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(titles()).toEqual(['Waiting list'])
  })

  it('lists the emergency department and the waiting list to a nurse, as the sidebar does', async () => {
    await homeAt(EHR, NURSE)
    await waitFor(() => expect(departments()).toEqual([['Waiting list', '/provider/waiting-list'],
      ['Emergency department', '/provider/emergency-department']]))
  })

  it('lists the Laboratory only with lab.work-item.read', async () => {
    await homeAt(EHR, LAB_SCIENTIST)
    await waitFor(() => expect(departments()).toEqual([['Laboratory', '/provider/laboratory']]))
    vi.unstubAllGlobals(); vi.resetModules(); document.body.innerHTML = ''
    await homeAt(EHR, ['lab.walk-in.create', 'workforce.manage'])
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(titles()).not.toContain('Laboratory')
  })

  it('lists Payments to a cashier only once billing has answered here, and nothing else', async () => {
    const probe = held()
    await homeAt(EHR, CASHIER, { [BILLING]: [probe.answer] }, { roles: ['cashier'] })
    await act(async () => {})
    expect(card()).toBeNull()
    await act(async () => { probe.release(summary()) })
    await waitFor(() => expect(departments()).toEqual([['Payments', '/provider/payments']]))
  })

  it('lists no Payments where billing is not switched on', async () => {
    await homeAt(EHR, CASHIER, { [BILLING]: [() => json({ code: 'BILLING_NOT_AVAILABLE', detail: 'Billing is not switched on here yet.' }, 404)] },
      { roles: ['cashier'] })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(card()).toBeNull()
  })

  it('names no department the menu does not list, and has no card for a role with none', async () => {
    await homeAt(EHR, ['identity.patient.read'])
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(card()).toBeNull()
  })

  it('says every department’s line in plain words, with no counts', async () => {
    // Finance is listed beside the pharmacy's own pages to whoever manages every cashier's day (billing.shift.manage).
    await homeAt(EHR, [...EVERY_DEPARTMENT, ...CASHIER, 'billing.shift.manage', 'ocr.job.read'], { [CLINICS]: [clinics], [BILLING]: many(summary) })
    await waitFor(() => expect(titles()).toEqual(['Appointments', 'Waiting list', 'Emergency department', 'Laboratory', 'Pharmacy',
      'Payments', 'Scan paper records']))
    const words = card()!.textContent ?? ''
    expect(words).not.toMatch(/visit|encounter|permission|unverified|[\u2013\u2014]|\d/i)
    // Every link here is one the sidebar lists.
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    for (const group of within(nav).queryAllByRole('button', { expanded: false })) fireEvent.click(group)
    const menu = within(nav).queryAllByRole('link').map(link => link.getAttribute('href'))
    for (const [, href] of departments()) expect(menu, href).toContain(href)
  })
})

describe('Home’s Departments card on a product’s own site', () => {
  it('on the Lab site, offers a cashier only what the Lab site opens them: Payments', async () => {
    await homeAt(LAB, CASHIER, { [CLINICS]: [clinics], [BILLING]: many(summary) }, { roles: ['cashier'] })
    await waitFor(() => expect(departments()).toEqual([['Payments', '/provider/payments']]))
  })

  // Finance is listed on the Lab site only for a session whose work is billing only (commerce/page.tsx financeListedHere).
  it('on the Lab site, offers none of the hospital’s departments, and no Payments to a cashier who also works the front desk and wards', async () => {
    await homeAt(LAB, [...CASHIER, ...FRONT_DESK, ...NURSE], { [CLINICS]: [clinics], [BILLING]: many(summary) }, { roles: ['cashier'] })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(card()).toBeNull()
  })

  it('on the Pharmacy site, offers none of the hospital’s or the laboratory’s departments', async () => {
    await homeAt(PHARMACY, [...FRONT_DESK, ...NURSE, ...LAB_SCIENTIST, 'workforce.manage'], { [CLINICS]: [clinics] })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(card()).toBeNull()
  })
})

describe('no demo branch decides the card', () => {
  it('gives a demo hospital and a real one with the same menu the same departments', async () => {
    await homeAt(EHR, FRONT_DESK, { [CLINICS]: [clinics] }, { id: DEMO_HOSPITAL })
    await waitFor(() => expect(titles()).toEqual(['Appointments', 'Waiting list']))
    const demo = departments()
    vi.unstubAllGlobals(); vi.resetModules(); document.body.innerHTML = ''
    await homeAt(EHR, FRONT_DESK, { [CLINICS]: [clinics] })
    await waitFor(() => expect(departments()).toEqual(demo))
  })
})

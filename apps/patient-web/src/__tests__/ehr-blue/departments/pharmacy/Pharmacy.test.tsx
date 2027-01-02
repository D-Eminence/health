import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import { formatTimeOrDateTime } from '@hid/ui/display'
import type { PharmacyWorkItem } from '../../../../staff/api'
import { pharmacyPage, pharmacyPages } from '../../../../ehr-blue/departments/pharmacy/page'
import { pointOfCareShown } from '../../../../ehr-blue/departments/commerce/served'
import { OTHER_PHARMACY_PAGE_PERMISSIONS } from '../../../../staff/refusedWork'
import { Pharmacy } from '../../../../ehr-blue/departments/pharmacy/Pharmacy'
import { PharmacyRecord, type PharmacyRecordProps } from '../../../../ehr-blue/departments/pharmacy/PharmacyRecord'
import { dateText } from '../../../../ehr-blue/departments/parts/format'
import { DEMO_HOSPITAL_ID, DEMO_PHARMACY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { asBrowsersFocus, Frame } from '../framed'
import { SAID_NOT_TURNED_ON, SAID_REFUSED, SAID_TRY_SHORTLY, SAID_UNAVAILABLE } from '../../../said'
import {
  accepted, ALL, AMOXICILLIN, cardOf, CREATE, deferred, dispensed, expectNoFullPatientIds, facts, IBUPROFEN, METFORMIN, otherActions,
  otherFacilityItem, PATIENT, pickCard, PRESCRIPTIONS, READ, recordStatus, reversed, routed, row, SALBUTAMOL, showTab, Where,
} from './fixtures'

/**
 * Pharmacy's Prescriptions page (the owner's product menu): who may open it, the queue of cards with its tabs, loading,
 * empty, refused and cut-short states, its search and pages, opening a prescription's picking view by its address and
 * going back, and the working facility. Dispensing and work from other facilities have their own files.
 */
const session = vi.hoisted(() => ({ ready: true, facility: undefined as FakeFacility | undefined }))
const api = vi.hoisted(() => ({ pharmacyWorkItems: vi.fn(), dispense: vi.fn(), dispensing: vi.fn(), reverseDispensing: vi.fn() }))
const routes = vi.hoisted(() => ({ incoming: vi.fn(), accept: vi.fn(), decline: vi.fn(), get: vi.fn(), reportWrongPatient: vi.fn(),
  cannotComplete: vi.fn(), findCorrectable: vi.fn(), correctWrongPatient: vi.fn() }))
/** Any staffApi member the page reaches for besides the four it may use. */
const strays = vi.hoisted(() => new Set<string>())

const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => session.ready ? staffContext(session.facility) : { state: { status: 'loading' }, lock: null } }
})
vi.mock('../../../../staff/api', () => ({
  staffApi: new Proxy(api, { get(target, key) {
    if (typeof key === 'string' && !(key in target)) strays.add(key)
    return target[key as keyof typeof target]
  } }),
  orderRoutesApi: routes,
}))

function working(permissions: string[], overrides: Partial<FakeFacility> = {}) {
  session.facility = fakeFacility(permissions, { id: DEMO_PHARMACY_ID, name: 'Demo Pharmacy', roles: ['pharmacist'], ...overrides })
}

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  vi.resetAllMocks()
  strays.clear()
  session.ready = true
  working([READ])
  api.pharmacyWorkItems.mockResolvedValue({ items: [accepted, dispensed, reversed] })
})
afterEach(() => {
  expect([...strays]).toEqual([])
  // Nothing about the work reaches the address or the browser's storage.
  expect(window.location.hash).toBe('')
  expect(window.localStorage.length).toBe(0)
  expect(window.sessionStorage.length).toBe(0)
})

/** Prescriptions at its address, with the address shown beside it. */
function renderPage(route = PRESCRIPTIONS) {
  return renderDept(<><Pharmacy /><Where /></>, { route })
}

async function renderList() {
  renderPage()
  await screen.findByRole('button', { name: cardOf(AMOXICILLIN) })
}

/** A fictional facility that is not one of the demo facilities. */
const REAL_PHARMACY_ID = 'f0000000-0000-4000-8000-000000000003'

/** One prescription's record on its own, as the list opens it, at Demo Pharmacy unless `props` says otherwise. */
function renderRecord(item: PharmacyWorkItem, permissions: readonly string[], props: Partial<PharmacyRecordProps> = {}) {
  const noop = () => {}
  return renderDept(<PharmacyRecord facilityId={DEMO_PHARMACY_ID} item={item} permissions={permissions} undispensable={false}
    onUndispensable={noop} said={null} holds={false} onChanged={async () => {}} onBusy={noop} onEnded={noop} onNotCompleted={noop}
    onReread={async () => {}} {...props} />, { route: `${PRESCRIPTIONS}/${item.id}` })
}

describe('the page entry', () => {
  it('is listed, partial, in the Pharmacy group for members who read pharmacy work, and says today’s refusal to others in plain words', () => {
    expect(pharmacyPage).toMatchObject({ path: 'pharmacy/prescriptions/*', group: 'Pharmacy', label: 'Prescriptions', permission: READ, status: 'partial' })
    renderDept(<>{pharmacyPage.refusal}</>)
    expect(screen.getByRole('heading', { level: 1, name: 'Pharmacy unavailable' })).toBeTruthy()
    expect(screen.getByText('Your role at this facility doesn’t include pharmacy work. Ask your facility administrator.')).toBeTruthy()
  })

  /*
   * The classic Pharmacy chooses its words from the same list without loading these pages (staff/refusedWork.ts
   * pharmacyWorkFor), and counts it only where the point-of-care pages open, as each of these shows only there.
   */
  it('names the other pages’ permissions as the classic Pharmacy reads them, and where they open, so both refusals name the same work', () => {
    const others = pharmacyPages.filter(page => page !== pharmacyPage && page.permission !== undefined)
    // Payments and Sales & receipts are both opened by the reading of bills: each permission is named once.
    expect([...OTHER_PHARMACY_PAGE_PERMISSIONS].sort()).toEqual([...new Set(others.map(page => page.permission))].sort())
    for (const page of others) expect(page.visible).toBe(pointOfCareShown)
  })
})

describe('who may open Prescriptions', () => {
  function expectRefused() {
    expect(screen.getByRole('heading', { level: 1, name: 'Prescriptions' })).toBeTruthy()
    // The plain refusal sentence the Pharmacy's other refusals use (staff/refusedWork.ts), naming no permission.
    expect(screen.getByText(/^You can’t open Prescriptions here\. Your role at this facility doesn’t include prescriptions\. Ask your facility administrator\.$/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/permission/i)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Refresh work' })).toBeNull()
    expect(api.pharmacyWorkItems).not.toHaveBeenCalled()
    expect(api.dispense).not.toHaveBeenCalled()
    expect(api.dispensing).not.toHaveBeenCalled()
    expect(api.reverseDispensing).not.toHaveBeenCalled()
    expect(routes.incoming).not.toHaveBeenCalled()
  }

  it('refuses a membership without pharmacy work-item read permission, and reads nothing', () => {
    working([CREATE, 'pharmacy.dispensing.read', 'pharmacy.dispensing.reverse'])
    renderPage()
    expectRefused()
  })

  it.each([
    ['the staff session is not ready', () => { session.ready = false }],
    ['no facility is active', () => { session.facility = undefined }],
  ])('refuses when %s', (_case, arrange) => {
    working(ALL)
    arrange()
    renderPage()
    expectRefused()
  })

  it('refuses a prescription opened by its address too, and reads nothing', () => {
    working([CREATE])
    renderPage(`${PRESCRIPTIONS}/${accepted.id}`)
    expectRefused()
  })
})

describe('the queue', () => {
  it('has one heading, the search, Paper prescription by permission, and opens on what is waiting', async () => {
    working([READ, 'pharmacy.walk-in.create'])
    await renderList()
    expect(screen.getAllByRole('heading', { level: 1 }).map(heading => heading.textContent)).toEqual(['Prescriptions'])
    expect(screen.getByRole('searchbox', { name: 'Search Pharmacy' }).getAttribute('placeholder')).toBe('Search by drug or patient')
    expect(screen.getByRole('link', { name: 'Paper prescription' }).getAttribute('href')).toBe(`${PRESCRIPTIONS}/paper`)
    const tabs = screen.getByRole('navigation', { name: 'Show prescriptions' })
    expect(within(tabs).getAllByRole('button').map(tab => [tab.textContent, tab.getAttribute('aria-pressed')]))
      .toEqual([['To dispense1', 'true'], ['Dispensed1', 'false'], ['All3', 'false']])
    const list = screen.getByRole('list', { name: 'Prescriptions' })
    expect(within(list).getAllByRole('button').map(card => card.textContent)).toEqual([expect.stringContaining('Amoxicillin capsule 500 mg · Capsule')])
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(1)
    expect(api.pharmacyWorkItems).toHaveBeenCalledWith(DEMO_PHARMACY_ID)
  })

  it('offers no Paper prescription without pharmacy.walk-in.create', async () => {
    await renderList()
    expect(screen.queryByRole('link', { name: 'Paper prescription' })).toBeNull()
  })

  it('shows each prescription with its medicine, dose and how often with units, masked patient and status in words', async () => {
    await renderList()
    showTab('All')
    const first = row(AMOXICILLIN)
    expect(within(first).getByText('Patient (name not shown)')).toBeTruthy()
    expect(within(first).getByText('500 mg · Capsule')).toBeTruthy()
    expect(first.textContent).toContain('1 capsule · Three times daily')
    expect(within(first).getByText('To dispense')).toBeTruthy()
    expect(within(first).getByTitle(`Accepted ${dateText(accepted.acceptedAt)}`)).toBeTruthy()
    expect(within(row(METFORMIN)).getByText('Dispensed')).toBeTruthy()
    expect(within(row(METFORMIN)).getByText('Patient (name not shown)')).toBeTruthy()
    // A dispensed card says when it was accepted by the shared Lagos date helper, never "… ago".
    expect(row(METFORMIN).textContent).toContain(`Accepted ${formatTimeOrDateTime(dispensed.acceptedAt)}`)
    expect(row(METFORMIN).textContent).not.toMatch(/ ago|yesterday|just now/)
    const third = row(SALBUTAMOL)
    expect(within(third).getByText('Reversed')).toBeTruthy()
    expect(within(third).getByText('Dose not recorded')).toBeTruthy()
    expect(within(third).getByText('How often not recorded')).toBeTruthy()
    // Done work is never marked as missing its dose.
    expect(within(third).queryByText('Can’t dispense: dose missing')).toBeNull()
    expect(document.body.textContent).not.toMatch(/From |Synced/)
    expectNoFullPatientIds()
  })

  it('marks work still to dispense whose dose or how often is missing', async () => {
    api.pharmacyWorkItems.mockResolvedValue({ items: [{ ...accepted, frequency: null }] })
    await renderList()
    expect(within(row(AMOXICILLIN)).getByText('Can’t dispense: dose missing')).toBeTruthy()
  })

  it('marks a dose given without its unit, or a unit without its dose', async () => {
    api.pharmacyWorkItems.mockResolvedValue({ items: [{ ...accepted, doseUnit: null },
      { ...otherFacilityItem, doseQuantity: null }] })
    await renderList()
    expect(within(row(AMOXICILLIN)).getByText('Can’t dispense: dose missing')).toBeTruthy()
    expect(within(row(IBUPROFEN)).getByText('Can’t dispense: dose missing')).toBeTruthy()
    // A unit without its dose: "Dose not recorded" is the problem, so it is drawn as a warning.
    expect(within(row(IBUPROFEN)).getByText('Dose not recorded').className).toContain('text-warn-ink')
  })

  it('does not mark a prescription saved with no dose and no unit (a cream, or “as directed”), and keeps it in its turn', async () => {
    const cream: PharmacyWorkItem = { ...accepted, id: 'f6a7b8c9-work-item-6', acceptedAt: '2026-10-08T08:00:00.000Z',
      medication: { display: 'Hydrocortisone 1% cream' }, doseQuantity: null, doseUnit: null, routeCode: 'topical',
      frequency: 'Twice daily', instructions: 'Apply thinly to the rash' }
    api.pharmacyWorkItems.mockResolvedValue({ items: [accepted, cream] })
    await renderList()
    const card = row('Hydrocortisone 1% cream')
    // As classic said it: the dose is not recorded, which is no reason to stop the counter.
    expect(card.textContent).toContain('Dose not recorded · Twice daily')
    expect(within(card).queryByText('Can’t dispense: dose missing')).toBeNull()
    // Nor drawn as a warning: that colour marks a prescription that can't be dispensed.
    expect(within(card).getByText('Dose not recorded').className).not.toContain('text-warn-ink')
    // Accepted first, so first in the queue.
    const list = screen.getByRole('list', { name: 'Prescriptions' })
    expect(within(list).getAllByRole('button').map(button => button.textContent)).toEqual([expect.stringContaining('Hydrocortisone'), expect.stringContaining('Amoxicillin')])
  })

  it('makes each card one real button, named by what is read on it', async () => {
    await renderList()
    const open = screen.getByRole('button', { name: /^To dispense Amoxicillin capsule 500 mg · Capsule 1 capsule ?· ?Three times daily Take with food\.\s+Finish the course\. For Patient / })
    expect(open.tagName).toBe('BUTTON')
    expect(open.getAttribute('type')).toBe('button')
    expect(open.getAttribute('tabindex')).toBeNull()
    expect(open.getAttribute('aria-describedby')).toBeNull()
  })

  it('shows a loading state while the list is read, with Refresh busy but focusable', async () => {
    const load = deferred<{ items: PharmacyWorkItem[] }>()
    api.pharmacyWorkItems.mockReturnValueOnce(load.promise)
    renderPage()
    expect(screen.getByRole('status', { name: 'Loading prescriptions' })).toBeTruthy()
    const refresh = screen.getByRole('button', { name: 'Refresh work' })
    expect(refresh.getAttribute('aria-busy')).toBe('true')
    expect(refresh.hasAttribute('disabled')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Nothing waiting to dispense')).toBeNull()
    // A second press while it reads does nothing.
    fireEvent.click(refresh)
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(1)
    await act(async () => { load.resolve({ items: [accepted] }) })
    expect(await screen.findByRole('button', { name: cardOf(AMOXICILLIN) })).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Loading prescriptions' })).toBeNull()
    expect(refresh.getAttribute('aria-busy')).toBeNull()
  })

  it('says when there are no prescriptions in classic’s words, and finds new ones on its Refresh (parity row 3.3-69)', async () => {
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: [accepted] })
    renderPage()
    expect(await screen.findByText('No accepted prescriptions')).toBeTruthy()
    expect(screen.getByText('Refresh to check for new work at this facility.')).toBeTruthy()
    expect(screen.queryByText('Nothing waiting to dispense')).toBeNull()
    expect(screen.queryByRole('list', { name: 'Prescriptions' })).toBeNull()
    // Classic's words under the heading, and its toolbar's Refresh work beside the empty list's Refresh.
    expect(screen.getByText('Accepted prescriptions and full dispensing records for the active facility. The server checks '
      + 'patient authorization before dispensing or reversal.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Refresh work' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByRole('button', { name: cardOf(AMOXICILLIN) })).toBeTruthy()
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(2)
    expect(api.pharmacyWorkItems).toHaveBeenLastCalledWith(DEMO_PHARMACY_ID)
  })

  it('says a refused read in an error box, without any patient data, and recovers on Try again', async () => {
    api.pharmacyWorkItems.mockRejectedValueOnce(new HidApiError(403, 'You do not have permission to do that.', { code: 'PERMISSION_DENIED' }))
      .mockResolvedValueOnce({ items: [accepted] })
    renderPage()
    const alert = await screen.findByRole('alert')
    // Classic's ListState: the failure alone, with no title (parity 3.3-69, Q143 B).
    expect(alert.textContent).not.toMatch(/Couldn’t (load|refresh) prescriptions/)
    expect(within(alert).getByText(SAID_REFUSED)).toBeTruthy()
    expect(document.body.textContent).not.toContain('You do not have permission to do that.')
    expect(screen.queryByText('Nothing waiting to dispense')).toBeNull()
    expect(document.body.textContent).not.toContain('Patient ••••')
    expectNoFullPatientIds()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: cardOf(AMOXICILLIN) })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['a rejection with no message', { status: 0 }, 'Work could not be loaded.'],
    ['Pharmacy switched off on this deployment', new HidApiError(404, 'Not found', { code: 'API_ROUTE_NOT_FOUND' }), SAID_NOT_TURNED_ON],
    ['a fault between Health ID services', new HidApiError(503, 'Upstream', { code: 'PHARMACY_SERVICE_AUTH_UNAVAILABLE' }), SAID_TRY_SHORTLY],
  ])('says %s plainly', async (_case, refusal, text) => {
    api.pharmacyWorkItems.mockRejectedValueOnce(refusal)
    renderPage()
    expect(within(await screen.findByRole('alert')).getByText(text)).toBeTruthy()
    // Never the gateway's words, a code or a word about deployments or services (owner's rule, 1 Nov 2026).
    expect(document.body.textContent).not.toMatch(/Upstream|API_ROUTE|SERVICE_AUTH|deployment|between Health ID services/)
  })

  it('keeps the list on screen while it is read again, and when that read fails', async () => {
    const reload = deferred<{ items: PharmacyWorkItem[] }>()
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted] }).mockReturnValueOnce(reload.promise)
    await renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh work' }))
    expect(screen.getByRole('button', { name: cardOf(AMOXICILLIN) })).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Loading prescriptions' })).toBeNull()
    await act(async () => { reload.reject(new HidApiError(503, 'Pharmacy work is temporarily unavailable.', { code: 'PHARMACY_SERVICE_UNAVAILABLE' })) })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).not.toMatch(/Couldn’t (load|refresh) prescriptions/)
    expect(alert.textContent).toContain(`${SAID_UNAVAILABLE} What is shown may be out of date.`)
    expect(alert.textContent).not.toContain('Pharmacy work is temporarily unavailable.')
    expect(screen.getByRole('button', { name: cardOf(AMOXICILLIN) })).toBeTruthy()
  })
})

describe('the list cut short at 200', () => {
  const many = (count: number) => Array.from({ length: count }, (_, n) => ({ ...accepted, id: `${String(n).padStart(8, '0')}-w` }))

  it('says newer work can’t be reached here, and that work Pharmacy won’t dispense still counts', async () => {
    api.pharmacyWorkItems.mockResolvedValue({ items: many(200) })
    renderPage()
    expect(await screen.findByText(/^This list can show only the 200 oldest accepted work items\./)).toBeTruthy()
    expect(screen.getByText(/^Work whose prescription changed after Pharmacy accepted it can’t be/).textContent?.replace(/\s+/g, ' '))
      .toBe('Work whose prescription changed after Pharmacy accepted it can’t be dispensed, but it stays listed and counts toward these 200.')
  })

  it('says nothing of it for a shorter list', async () => {
    api.pharmacyWorkItems.mockResolvedValue({ items: many(199) })
    renderPage()
    await screen.findAllByRole('button', { name: cardOf(AMOXICILLIN) })
    expect(screen.queryByText(/oldest accepted work items/)).toBeNull()
    expect(screen.queryByText(/counts toward these 200/)).toBeNull()
  })

  it('shows 50 records a page', async () => {
    api.pharmacyWorkItems.mockResolvedValue({ items: many(120) })
    renderPage()
    await screen.findAllByRole('button', { name: cardOf(AMOXICILLIN) })
    const pages = screen.getByRole('navigation', { name: 'Record pages' })
    expect(within(pages).getByText('Page 1 of 3')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: cardOf(AMOXICILLIN) })).toHaveLength(50)
    expect(within(pages).getByRole('button', { name: 'Previous page' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(within(pages).getByRole('button', { name: 'Next page' }))
    fireEvent.click(within(pages).getByRole('button', { name: 'Next page' }))
    expect(within(pages).getByText('Page 3 of 3')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: cardOf(AMOXICILLIN) })).toHaveLength(20)
    expect(within(pages).getByRole('button', { name: 'Next page' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(within(pages).getByRole('button', { name: 'Previous page' }))
    expect(within(pages).getByText('Page 2 of 3')).toBeTruthy()
  })
})

describe('the search', () => {
  it('filters what is loaded, sends nothing, and says when nothing matches', async () => {
    await renderList()
    showTab('All')
    const search = screen.getByRole('searchbox', { name: 'Search Pharmacy' })
    fireEvent.change(search, { target: { value: 'metformin twice' } })
    expect(screen.getByRole('button', { name: cardOf(METFORMIN) })).toBeTruthy()
    expect(screen.queryByRole('button', { name: cardOf(AMOXICILLIN) })).toBeNull()
    fireEvent.change(search, { target: { value: 'reversed' } })
    expect(screen.getByRole('button', { name: cardOf(SALBUTAMOL) })).toBeTruthy()
    expect(screen.queryByRole('button', { name: cardOf(METFORMIN) })).toBeNull()
    fireEvent.change(search, { target: { value: 'warfarin' } })
    expect(screen.getByText('No matching prescriptions')).toBeTruthy()
    expect(screen.getByText('Check the spelling, or search by another drug or patient name.')).toBeTruthy()
    expect(await screen.findByText('No matching prescriptions', { selector: '[role=status]' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect((search as HTMLInputElement).value).toBe('')
    expect(screen.getByRole('button', { name: cardOf(AMOXICILLIN) })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(1)
  })
})

describe('the picking view', () => {
  it('opens from its card at its own address, focus on its title, and goes back to the list with focus on the card', async () => {
    await renderList()
    const card = screen.getByRole('button', { name: cardOf(AMOXICILLIN) })
    card.focus()
    fireEvent.click(card)
    expect(screen.getAllByRole('heading', { level: 1 }).map(heading => heading.textContent)).toEqual([AMOXICILLIN])
    await waitFor(() => expect(document.activeElement?.id).toBe(`pharmacy-${accepted.id}-title`))
    // Only the prescription's id is in the address, never anything about the patient.
    expect(screen.getByTestId('where').textContent).toBe(`${PRESCRIPTIONS}/${accepted.id}`)
    // The list is hidden while the record is open: one view at a time.
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('list', { name: 'Prescriptions' })).toBeNull()
    // Who it is for, in the same place on every record. This pharmacy's own work, sent without its patient: nothing was
    // left unsent by another facility.
    const banner = screen.getByRole('region', { name: 'Patient: Patient (name not shown)' })
    expect(banner.textContent).toContain('Health ID not shown')
    expect(banner.textContent).not.toContain('Health ID not sent')
    expect(recordStatus()).toBe('To dispense')
    expect(facts()).toEqual({ Medicine: AMOXICILLIN, Dose: '1capsule', 'How often': 'Three times daily', Route: 'By mouthMore details: RouteRoute code: oral',
      Instructions: 'Take with food.\nFinish the course.', Dispensed: 'No', Accepted: dateText(accepted.acceptedAt) })
    // The route in plain words first; the prescriber's route code waits, closed, under More details (owner decision 33.4).
    const route = screen.getByText('Route', { selector: 'dt' }).nextElementSibling!
    expect(route.querySelector('details')?.open).toBe(false)
    expect(screen.getByText('Pick', { selector: 'p' }).nextElementSibling?.nextElementSibling?.textContent).toMatch(/ · by mouth$/)
    // This member can't dispense or reverse: nothing is offered, and the record says why.
    expect(screen.getByText('You can’t dispense here')).toBeTruthy()
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Other actions' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Back to prescriptions' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Prescriptions' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Prescription' })).toBeNull()
    expect(screen.getByTestId('where').textContent).toBe(PRESCRIPTIONS)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: cardOf(AMOXICILLIN) })))
    expect(api.pharmacyWorkItems).toHaveBeenCalledTimes(1)
  })

  it('goes back to the card just read in the workspace too, whose frame takes a lost focus to the heading', async () => {
    asBrowsersFocus()
    renderDept(<Frame><Pharmacy /><Where /></Frame>, { route: PRESCRIPTIONS })
    fireEvent.click(await screen.findByRole('button', { name: cardOf(AMOXICILLIN) }))
    const back = await screen.findByRole('button', { name: 'Back to prescriptions' })
    await waitFor(() => expect(document.activeElement?.closest('h1')?.textContent).toBe(AMOXICILLIN))
    back.focus()
    fireEvent.click(back)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: cardOf(AMOXICILLIN) })))
  })

  it.each([
    { sent: 'the patient without a Health ID', patient: { ...PATIENT, healthIdLast4: null }, region: 'Patient: Patient One' },
    { sent: 'no patient', patient: undefined, region: 'Patient: Patient (name not shown)' },
  ])('says the Health ID was not sent on a prescription another facility sent with $sent', ({ patient, region }) => {
    renderRecord(routed({ patient }), [READ])
    const banner = screen.getByRole('region', { name: region })
    expect(banner.textContent).toContain('Health ID not sent')
    expect(banner.textContent).not.toContain('Health ID not shown')
  })

  it('opens straight from its address, as a shared link or a refresh would', async () => {
    renderPage(`${PRESCRIPTIONS}/${accepted.id}`)
    expect(await screen.findByRole('heading', { level: 1, name: AMOXICILLIN })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to prescriptions' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Prescriptions' })).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe(PRESCRIPTIONS)
  })

  it('says what is missing on a record with no dose, frequency or route', async () => {
    await renderList()
    showTab('All')
    fireEvent.click(screen.getByRole('button', { name: cardOf(SALBUTAMOL) }))
    expect(facts()).toMatchObject({ Medicine: SALBUTAMOL, Dose: 'Not recorded', 'How often': 'Not recorded', Route: 'Not recorded', Dispensed: 'Reversed' })
    expect(facts()).not.toHaveProperty('Instructions')
    expect(recordStatus()).toBe('Reversed')
    expect(screen.getByText('This dispensing was reversed. A new prescription is needed to dispense it again.')).toBeTruthy()
  })

  it('offers Dispense on accepted work and Reverse dispensing on a dispensing still in effect, by permission', async () => {
    working(ALL)
    await renderList()
    fireEvent.click(screen.getByRole('button', { name: cardOf(AMOXICILLIN) }))
    expect(within(pickCard()).getByRole('button', { name: 'Dispense' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Other actions' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to prescriptions' }))
    showTab('All')
    fireEvent.click(screen.getByRole('button', { name: cardOf(METFORMIN) }))
    expect(screen.queryByRole('form', { name: 'Dispense' })).toBeNull()
    expect(within(otherActions()).getAllByRole('button').map(button => button.textContent)).toEqual(['Reverse dispensing'])
    fireEvent.click(screen.getByRole('button', { name: 'Back to prescriptions' }))
    fireEvent.click(screen.getByRole('button', { name: cardOf(SALBUTAMOL) }))
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Other actions' })).toBeNull()
    expectNoFullPatientIds()
  })

  it('goes back to the list, focus on its heading, when its address names work the list doesn’t hold', async () => {
    api.pharmacyWorkItems.mockResolvedValue({ items: [dispensed] })
    renderPage(`${PRESCRIPTIONS}/${accepted.id}`)
    await screen.findByText('Nothing waiting to dispense')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(PRESCRIPTIONS))
    expect(screen.getByRole('heading', { level: 1, name: 'Prescriptions' })).toBeTruthy()
    expect(screen.queryByText(AMOXICILLIN)).toBeNull()
    await waitFor(() => expect(document.activeElement?.id).toBe('pharmacy-heading'))
  })
})

describe('payment first', () => {
  const settings = { wherePaid: 'cashier', methods: ['cash'], payBefore: { pharmacy: true, lab: false }, allowDeferredFor: [], hmos: [],
    dayCloseBy: 'facility', tills: [], version: 1 }
  const owed = { ...accepted, bill: { billId: 'bill-1', status: 'unpaid', dueKobo: 250_000, receiptNumber: null } } as PharmacyWorkItem
  const paid = { id: 'bill-1', number: 'B-0001', status: 'paid', dueKobo: 0, receiptNumber: 'R-0001' }

  // Payment setup is read only by a role that may read it (billing.bill.read, BILL-1): a role without it never asks, so
  // opening the list sends no request that can only fail, and nothing waits for payment (CounterPayment.test.tsx has
  // the read for a role that holds it).
  it('reads no payment settings for a role that can’t read bills, so nothing waits for payment even where it would come first', async () => {
    working(ALL)
    api.pharmacyWorkItems.mockResolvedValue({ items: [owed] })
    const paymentSettings = vi.fn(async () => ({ ok: true, data: settings }))
    commerceApi.paymentSettings = paymentSettings
    const bill = vi.fn(async () => ({ ok: true, data: paid }))
    commerceApi.bill = bill
    await renderList()
    expect(within(row(AMOXICILLIN)).getByText(/Unpaid/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: cardOf(AMOXICILLIN) }))
    expect(screen.getByRole('form', { name: 'Dispense' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Payment first' })).toBeNull()
    await act(async () => {})
    expect(paymentSettings).not.toHaveBeenCalled()
    expect(bill).not.toHaveBeenCalled()
  })

  // The list reads the setup for where payment is taken (2A), never to hold dispensing back: its "pay before" stays with
  // the setup, so a pharmacist who reads bills still dispenses an unpaid prescription where pay before is switched on.
  it('reads the payment settings for a role that reads bills, yet nothing waits for payment even where it would come first', async () => {
    const reads = [...ALL, 'billing.bill.read']
    working(reads)
    api.pharmacyWorkItems.mockResolvedValue({ items: [owed] })
    const paymentSettings = vi.fn(async () => ({ ok: true, data: settings }))
    commerceApi.paymentSettings = paymentSettings
    const bill = vi.fn(async () => ({ ok: true, data: paid }))
    commerceApi.bill = bill
    await renderList()
    await waitFor(() => expect(paymentSettings).toHaveBeenCalled())
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: cardOf(AMOXICILLIN) }))
    expect(screen.getByRole('form', { name: 'Dispense' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Payment first' })).toBeNull()
    await act(async () => {})
    expect(bill).not.toHaveBeenCalled()
  })

  it('offers no Dispense while the transfer that paid the bill waits for its check', async () => {
    working(ALL)
    const checking = { ...accepted, bill: { billId: 'bill-1', status: 'paid', dueKobo: 0, pendingCheckKobo: 250_000, receiptNumber: 'R-0001' } } as PharmacyWorkItem
    commerceApi.bill = async () => ({ ok: false, notAvailable: true })
    renderRecord(checking, ALL, { settings: settings as never })
    expect(await screen.findByRole('heading', { name: 'Waiting for check' })).toBeTruthy()
    expect(screen.queryByRole('form', { name: 'Dispense' })).toBeNull()
  })

  // The record's payment step, once the list passes the payment setup and pay before is switched on.
  it('waits for payment on the record where it comes first: no Dispense until the bill is paid, then the picking view', async () => {
    working(ALL)
    const bill = vi.fn(async () => ({ ok: false, notAvailable: true }))
    commerceApi.bill = bill
    renderRecord(owed, ALL, { settings: settings as never })
    expect(await screen.findByRole('heading', { name: 'Payment first' })).toBeTruthy()
    expect(screen.queryByRole('form', { name: 'Dispense' })).toBeNull()
    expect(screen.getByText('Ask the patient to pay at the cashier with this bill number. Then check again.')).toBeTruthy()
    bill.mockResolvedValueOnce({ ok: true, data: paid } as never)
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByRole('form', { name: 'Dispense' })).toBeTruthy()
    expect(screen.getByText('Paid, receipt R-0001. You can go on.')).toBeTruthy()
    expect(bill).toHaveBeenLastCalledWith(DEMO_PHARMACY_ID, 'bill-1')
    expect(api.dispense).not.toHaveBeenCalled()
  })
})

describe('out of stock', () => {
  const STOCK_MANAGE = 'pharmacy.stock.manage'
  const empty = { ...accepted, stock: { onHand: 0, unit: 'capsules' } } as PharmacyWorkItem

  it('offers Receive stock at a demo pharmacy to members who manage stock', () => {
    working([...ALL, STOCK_MANAGE])
    renderRecord(empty, [...ALL, STOCK_MANAGE])
    expect(screen.getByRole('heading', { name: 'Out of stock' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Receive stock' }).getAttribute('href')).toBe('/provider/pharmacy/stock/receive')
  })

  // Stock is a point-of-care page, shown only at the demo facilities until Health ID serves it (commerce/served.ts).
  it('offers no Receive stock at a real facility, whatever it holds', () => {
    working([...ALL, STOCK_MANAGE], { id: REAL_PHARMACY_ID, name: 'Riverside Pharmacy (fictional)' })
    renderRecord(empty, [...ALL, STOCK_MANAGE], { facilityId: REAL_PHARMACY_ID })
    expect(screen.getByRole('heading', { name: 'Out of stock' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Receive stock' })).toBeNull()
  })
})

describe('the working facility', () => {
  it('drops the previous facility’s work, its open record, and reads the new one', async () => {
    const second = deferred<{ items: PharmacyWorkItem[] }>()
    api.pharmacyWorkItems.mockResolvedValueOnce({ items: [accepted] }).mockReturnValueOnce(second.promise)
    const view = renderPage()
    fireEvent.click(await screen.findByRole('button', { name: cardOf(AMOXICILLIN) }))
    working([READ], { id: DEMO_HOSPITAL_ID, name: 'Demo Hospital', membershipId: 'membership-demo-2' })
    view.rerender(<MemoryRouter><div className="hid-ehr"><Pharmacy /><Where /></div></MemoryRouter>)
    expect(screen.queryByText(AMOXICILLIN)).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Prescriptions' })).toBeTruthy()
    expect(screen.getByRole('status', { name: 'Loading prescriptions' })).toBeTruthy()
    expect(api.pharmacyWorkItems).toHaveBeenLastCalledWith(DEMO_HOSPITAL_ID)
    await act(async () => { second.resolve({ items: [otherFacilityItem] }) })
    expect(await screen.findByRole('button', { name: cardOf(IBUPROFEN) })).toBeTruthy()
    expect(screen.queryByRole('button', { name: cardOf(AMOXICILLIN) })).toBeNull()
  })

  it('ignores a late answer for the previous facility', async () => {
    const first = deferred<{ items: PharmacyWorkItem[] }>()
    api.pharmacyWorkItems.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ items: [otherFacilityItem] })
    const view = renderPage()
    working([READ], { id: DEMO_HOSPITAL_ID, name: 'Demo Hospital', membershipId: 'membership-demo-2' })
    view.rerender(<MemoryRouter><div className="hid-ehr"><Pharmacy /><Where /></div></MemoryRouter>)
    await screen.findByRole('button', { name: cardOf(IBUPROFEN) })
    await act(async () => { first.resolve({ items: [accepted, dispensed] }) })
    expect(screen.queryByText(AMOXICILLIN)).toBeNull()
    expect(screen.queryByText(METFORMIN)).toBeNull()
    expect(document.body.textContent).not.toContain('••••6f8a10')
  })
})

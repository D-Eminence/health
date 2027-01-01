import { formatDateTime } from '@hid/ui/display'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { Route, Routes, useParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RELOAD_FAILED } from '../../../ehr-blue/clinical/consult/encounters'
import { CONNECTED_ORDERS_NOTE, EncounterOrderPages, EncounterOrders, orderPath } from '../../../ehr-blue/clinical/consult/orders'
import { OVERRIDES_NOT_SHOWN } from '../../../ehr-blue/clinical/consult/orders/AllergyOverrides'
import { readDiscussionList } from '../../../ehr-blue/clinical/consult/orders/discussed'
import { learnFrom, ownDepartment } from '../../../ehr-blue/clinical/consult/orders/orders'
import {
  ACK_REFUSED_ERROR, ALLERGY_CHANGED_ERROR, ALLERGY_CHECK_FAILED_ERROR, ALLERGY_TICK_AGAIN_ERROR, ALLERGY_TICK_AND_REASON_ERROR,
  MEDICINE_CHANGED_ERROR,
} from '../../../ehr-blue/clinical/consult/orders/prescribingAllergies'
import { PHARMACY_NOT_TOLD } from '../../../ehr-blue/clinical/consult/orders/words'
import { parseAllergyList } from '../../../staff/allergies'
import { ALLERGIES_NOT_SHOWN, ALLERGIES_UNREAD, NOTHING_REPORTED } from '../../../ehr-blue/clinical/patients/AllergiesCard'
import { forgetListsChanged, useRecordList } from '../../../ehr-blue/clinical/consult/records'
import {
  ACK_NOT_ACCEPTED, ACK_REASON_HINT, ACK_REASON_LONG, ACK_REASON_NO_WORD, ACK_REASON_SHORT, ALLERGY_GO_AHEAD_ERROR, ALLERGY_WARNING_CHANGED,
  ALLERGY_WARNING_UNREAD, NO_WARNING_NOT_SAFE, tickError, tickLabel,
} from '../../../ehr-blue/clinical/parts/allergyWarning'
import type { Chart } from '../../../ehr-blue/clinical/parts/chart'
import { ChartProvider, READ_ONLY, useChart } from '../../../ehr-blue/clinical/parts/chart'
import { formatWhen } from '../../../ehr-blue/clinical/parts/format'
import { medicineMayHaveChanged, onMedicineChanged } from '../../../ehr-blue/clinical/parts/leftPapers'
import { Workspace } from '../../../ehr-blue/clinical/parts/Workspace'
import { forgetLateCorrectionServed } from '../../../lateCorrectionServed'
import { forgetWrongPatientServed } from '../../../wrongPatientServed'
import { SAID_CHANGED, SAID_FIELDS_REFUSED, SAID_REFUSED, SAID_UNAVAILABLE } from '../../said'
import { listenForReports } from '../../reports'
import { COLLEAGUE, DEMO_HOSPITAL_ID, ENCOUNTER_ID, FACILITY_ID, FACILITY_NAME, PATIENT_HID, PATIENT_ID, PATIENT_NAME, SIGNED_IN, activePatient, allowedLookup, deniedLookup, labelled, patientBanner, renderPage, type SignedIn, pressPrint } from './harness'

/**
 * Orders raised from a consultation (prescriptions and lab requests): the design's "Connected orders", create and
 * record pages on today's API, with Send to Pharmacy, Send to Lab, sending to another facility (Demo Pharmacy, Demo
 * Laboratory) and what the receiving side reported. Everything is fictional.
 */

const paperPdf = vi.hoisted(() => vi.fn<(root: Element) => Promise<Blob>>())
vi.mock('../../../print/paperPdf', () => ({ paperPdf }))
const api = vi.hoisted(() => ({
  lookupPatient: vi.fn(), consentStatus: vi.fn(), records: vi.fn(), createRecord: vi.fn(), updateRecord: vi.fn(),
  acceptPrescription: vi.fn(), sendLabRequestToLab: vi.fn(), labReleasedResultsForOrder: vi.fn(), reportedHealthProfile: vi.fn(),
  allergies: vi.fn(), allergyCheck: vi.fn(), duplicateMedicineCheck: vi.fn(),
}))
const routes = vi.hoisted(() => ({ destinations: vi.fn(), attestation: vi.fn(), send: vi.fn(), routes: vi.fn(), withdraw: vi.fn() }))
const staff = vi.hoisted(() => ({ permissions: [] as string[], activePatient: null as unknown, setActivePatient: vi.fn((_value: unknown) => true), facilityId: undefined as string | undefined, roles: undefined as string[] | undefined, signedIn: undefined as SignedIn | undefined }))

vi.mock('../../../staff/api', async () => ({
  staffApi: api,
  orderRoutesApi: routes,
  isAllowedPatientLookup: (await import('./harness')).isAllowedPatientLookup,
}))
// "Discussed with the patient" (hid-system #466): no backend serves its list by default (null, as for a 404).
const discussed = vi.hoisted(() => ({ list: vi.fn(), mark: vi.fn(), withdraw: vi.fn() }))
vi.mock('../../../ehr-blue/clinical/consult/orders/discussedApi', () => ({ discussedApi: discussed }))
vi.mock('../../../staff/App', async () => {
  const harness = await import('./harness')
  return { useStaff: () => harness.staffValue(staff as never) }
})

const RX = 'b0000000-0000-4000-8000-000000000001'
const LAB = 'c0000000-0000-4000-8000-000000000001'
const ROUTE = 'd0000000-0000-4000-8000-000000000001'
const PHARMACY_ID = 'f0000000-0000-4000-8000-0000000000a1'
const LABORATORY_ID = 'f0000000-0000-4000-8000-0000000000b1'
const READ_WRITE = ['ehr.encounter.read', 'ehr.prescription.read', 'ehr.prescription.write', 'ehr.lab-request.read', 'ehr.lab-request.write']

function prescription(overrides: Record<string, unknown> = {}) {
  return {
    id: RX, patientId: PATIENT_ID, encounterId: ENCOUNTER_ID, createdAt: '2026-10-30T09:00:00.000Z', medicationDisplay: 'Amoxicillin',
    doseQuantity: 500, doseUnit: 'mg', routeCode: 'oral', frequency: 'Twice daily', instructions: 'After meals', status: 'draft', rowVersion: 1,
    ...overrides,
  }
}

function labRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: LAB, patientId: PATIENT_ID, encounterId: ENCOUNTER_ID, createdAt: '2026-10-30T09:05:00.000Z', testCodeSystem: 'LOINC', testCode: '718-7',
    testDisplay: 'Haemoglobin', priority: 'routine', specimenTypeCode: 'blood', clinicalInformation: 'Tired for two weeks', status: 'draft', rowVersion: 1,
    ...overrides,
  }
}

function route(overrides: Record<string, unknown> = {}) {
  return {
    id: ROUTE, reference: '9C1B2D3E', kind: 'lab_request', version: 1, effectiveState: 'sent',
    receivingFacility: { id: LABORATORY_ID, name: 'Demo Laboratory', available: true }, createdAt: '2026-10-30T09:10:00.000Z',
    respondBy: '2026-11-06T09:10:00.000Z', acceptedAt: null, completedAt: null, endedAt: null, endedKind: null, declineReason: null,
    acceptLocked: false, resendAllowed: false, ...overrides,
  }
}

let lists: Record<string, unknown[]> = {}
let listExtra: Record<string, unknown> = {}

function setLists(prescriptions: unknown[], labs: unknown[], extra: Record<string, unknown> = {}) {
  lists = { prescriptions, 'lab-requests': labs }
  listExtra = extra
}

beforeEach(() => {
  staff.facilityId = undefined
  staff.roles = undefined
  staff.signedIn = undefined
  vi.clearAllMocks()
  discussed.list.mockResolvedValue(null)
  forgetWrongPatientServed()
  forgetLateCorrectionServed()
  forgetListsChanged()
  staff.permissions = [...READ_WRITE]
  staff.activePatient = activePatient()
  staff.setActivePatient.mockImplementation(value => { staff.activePatient = value; return true })
  api.lookupPatient.mockResolvedValue(allowedLookup)
  api.consentStatus.mockResolvedValue({ writeAllowed: true })
  setLists([prescription()], [labRequest()])
  api.records.mockImplementation(async (_facility: string, _patient: string, _encounter: string, kind: string) => ({
    items: lists[kind] ?? [], nextCursor: null, ...listExtra,
  }))
  api.createRecord.mockResolvedValue(prescription())
  api.updateRecord.mockResolvedValue(prescription())
  api.reportedHealthProfile.mockResolvedValue(null)
  // A backend before hid-system 0117 (allergies): both allergy routes answer 404.
  api.allergies.mockRejectedValue(new HidApiError(404, 'Cannot GET', { code: 'NOT_FOUND' }))
  api.allergyCheck.mockRejectedValue(new HidApiError(404, 'Cannot POST', { code: 'NOT_FOUND' }))
  api.duplicateMedicineCheck.mockResolvedValue({ checked: true, matches: [], message: null })
  routes.routes.mockResolvedValue({ items: [] })
  routes.attestation.mockImplementation(async (_facility: string, kind: string) => kind === 'lab_request'
    ? { kind, version: 'order-route-lab-attestation-v1', text: 'I confirm that {patient} agreed that {orderingFacility} sends this test request to {receivingFacility}.' }
    : { kind, version: 'order-route-prescription-attestation-v1', text: 'I confirm that {patient} agreed that {orderingFacility} sends this prescription to {receivingFacility}.' })
  routes.destinations.mockImplementation(async (_facility: string, kind: string) => ({
    items: [kind === 'pharmacy'
      ? { facilityId: PHARMACY_ID, facilityName: 'Demo Pharmacy', organizationName: 'Demo Health Ltd', registeredAddress: '1 Example Street, Lagos', newOnHealthId: false }
      : { facilityId: LABORATORY_ID, facilityName: 'Demo Laboratory', organizationName: null, registeredAddress: null, newOnHealthId: true }],
  }))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

function EncounterStub() {
  const chart = useChart()
  const { recordId = '' } = useParams()
  if (!chart) return <p>No patient open</p>
  return <OrdersStub chart={chart} encounterId={recordId} />
}

/** The visit page's two order lists, read as it reads them (direct care only: emergency never reaches the visit page). */
function OrdersStub({ chart, encounterId }: { chart: Chart; encounterId: string }) {
  const direct = chart.purpose === 'direct-care'
  const pharmacy = useRecordList(chart, encounterId, 'prescriptions', direct && chart.can('ehr.prescription.read'), learnFrom)
  const laboratory = useRecordList(chart, encounterId, 'lab-requests', direct && chart.can('ehr.lab-request.read'), learnFrom)
  return (
    <section aria-label="Available actions">
      <EncounterOrders chart={chart} lists={{ pharmacy, laboratory }} encounter={{ id: encounterId, patientId: PATIENT_ID, facilityId: staff.facilityId ?? FACILITY_ID, encounterType: 'ambulatory', status: 'in_progress', startedAt: '2026-10-30T08:00:00.000Z', chiefComplaint: null, rowVersion: 1 }} />
    </section>
  )
}

/** As the consultation workspace mounts these parts: the encounter page and `:recordId/orders/*`. */
function Consult() {
  return (
    <Workspace path="consult">
      <ChartProvider>
        <Routes>
          <Route path=":recordId" element={<EncounterStub />} />
          <Route path=":recordId/orders/*" element={<EncounterOrderPages />} />
        </Routes>
      </ChartProvider>
    </Workspace>
  )
}

function open(rest: string) {
  return renderPage(<Consult />, 'consult', `/${rest}`)
}

function where() {
  return screen.queryByTestId('elsewhere')?.textContent ?? null
}

function field(label: string) {
  return screen.getByLabelText(labelled(label)) as HTMLInputElement
}

/** The open status form's button, which says the change in its plain verb ("Activate", "Cancel order"). */
function statusSubmit(name: string) {
  return within(field('Reason for change').closest('form')!).getByRole('button', { name })
}

function change(label: string, value: string) {
  fireEvent.change(field(label), { target: { value } })
}

/**
 * The confirm-patient sheet every order save asks first (wrong-patient prevention): the open patient, compact, and what
 * saving does. Confirms it, so the save goes on.
 */
async function confirmPatient(effect: string, confirmLabel: string) {
  const sheet = await screen.findByRole('dialog', { name: 'Confirm the patient' })
  expect(within(sheet).getByRole('region', { name: `Patient: ${PATIENT_NAME}` })).toBeTruthy()
  // Most tests save as soon as the form is filled in, before the same-medicine check has answered: the question says so.
  expect([effect, `${effect}${STILL_CHECKING}`, `${effect}${CHECKED_NONE}`]).toContain(within(sheet).getByText(effect.replace(QUESTION_LIVE, '')).textContent)
  fireEvent.click(within(sheet).getByRole('button', { name: confirmLabel }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirm the patient' })).toBeNull())
}

/** What the same-medicine check adds to the question, live, after its fixed words. */
const QUESTION_LIVE = / ((This page (hasn’t finished checking|couldn’t check) whether t|T)hey already have a current prescription for this medicine|The check has finished\. .*)\.$/
const STILL_CHECKING = ' This page hasn’t finished checking whether they already have a current prescription for this medicine.'
const CHECKED_NONE = ' The check has finished. It found no current prescription with this medicine name at this facility. Ask the patient what else they take.'
const SAVE_RX = (medicine = 'Amoxicillin') => `Save this prescription of ${medicine} for ${PATIENT_NAME}?`
const SAVE_LAB = (test = 'Haemoglobin') => `Save this lab request (${test}) for ${PATIENT_NAME} as a draft?`
const SEND_LAB = (test = 'Haemoglobin') => `Send this lab request (${test}) for ${PATIENT_NAME} to ${FACILITY_NAME} laboratory?`

/** A saved record's value by its label, and the closed "More details" under it (owner decision 33.4), if any. */
function savedValue(label: string) {
  const value = screen.getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement
  const details = value.querySelector('details')
  if (details) {
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toMatch(/^More details/)
  }
  return { lead: details ? value.querySelector(':scope > span > span')?.textContent : value.textContent, more: details?.querySelector(':scope > div')?.textContent }
}

async function openOrder(kind: 'pharmacy' | 'laboratory', id: string) {
  open(orderPath(ENCOUNTER_ID, kind, id))
  return screen.findByRole('heading', { level: 1 })
}

describe('Connected orders', () => {
  it('shows the design’s create steps, its note and this encounter’s orders, read as today’s page reads them', async () => {
    // Radiology and referrals are samples, offered only at a demo facility.
    staff.facilityId = DEMO_HOSPITAL_ID
    open(ENCOUNTER_ID)
    // The encounter page's "Orders" card holds these steps (its heading is the encounter page's own).
    for (const name of ['New prescription', 'New lab request', 'New radiology request', 'New referral']) {
      expect((await screen.findByRole('button', { name })).tagName).toBe('BUTTON')
    }
    expect(screen.getByText(CONNECTED_ORDERS_NOTE)).toBeTruthy()
    // The owner's decision of 4 Dec: the note is signed when the consultation ends, not before orders are sent.
    expect(screen.getByText('Each order is for this patient and this consultation. Sign the note when you finish the consultation.')).toBeTruthy()
    expect(screen.queryByText(/before you send orders/)).toBeNull()
    const list = await screen.findByRole('list', { name: 'Orders from this consultation' })
    const rx = within(list).getByRole('link', { name: 'Pharmacy · Amoxicillin' })
    expect(rx.getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}/orders/pharmacy/${RX}`)
    expect(within(list).getByRole('link', { name: 'Laboratory · Haemoglobin' }).getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}/orders/laboratory/${LAB}`)
    expect(within(list).getAllByText('Draft')).toHaveLength(2)
    expect(api.records).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions')
    expect(api.records).toHaveBeenCalledWith(DEMO_HOSPITAL_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests')
    expect(api.lookupPatient).not.toHaveBeenCalled()
  })

  it('offers no sample radiology or referral step at a real facility, only today’s pharmacy and laboratory', async () => {
    open(ENCOUNTER_ID)
    for (const name of ['New prescription', 'New lab request']) {
      expect((await screen.findByRole('button', { name })).tagName).toBe('BUTTON')
    }
    await screen.findByRole('list', { name: 'Orders from this consultation' })
    expect(screen.queryByRole('button', { name: 'New radiology request' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New referral' })).toBeNull()
    for (const link of screen.queryAllByRole('link')) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/^\/provider\/(radiology|referrals)(\/|$)/)
    }
  })

  it('offers a demo facility\'s administrator no radiology or referral step: the design gives the role neither sample', async () => {
    staff.facilityId = DEMO_HOSPITAL_ID
    staff.roles = ['org_admin']
    open(ENCOUNTER_ID)
    expect(await screen.findByRole('button', { name: 'New prescription' })).toBeTruthy()
    await screen.findByRole('list', { name: 'Orders from this consultation' })
    expect(screen.queryByRole('button', { name: 'New radiology request' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New referral' })).toBeNull()
  })

  it('opens the pharmacy and laboratory create pages', async () => {
    open(ENCOUNTER_ID)
    fireEvent.click(await screen.findByRole('button', { name: 'New prescription' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Add prescriptions' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to consultation' }))
    fireEvent.click(await screen.findByRole('button', { name: 'New lab request' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Add lab requests' })).toBeTruthy()
  })

  it('links radiology and referrals to their sample workspaces with no record of this patient in the address', async () => {
    staff.facilityId = DEMO_HOSPITAL_ID
    open(ENCOUNTER_ID)
    fireEvent.click(await screen.findByRole('button', { name: 'New radiology request' }))
    expect(where()).toBe('/provider/radiology/new')
  })

  it('links referrals to the sample Referral Network workspace', async () => {
    staff.facilityId = DEMO_HOSPITAL_ID
    open(ENCOUNTER_ID)
    fireEvent.click(await screen.findByRole('button', { name: 'New referral' }))
    expect(where()).toBe('/provider/referrals/new')
  })

  it('offers no create step under read-only access, and still lists the orders', async () => {
    api.consentStatus.mockResolvedValue({ writeAllowed: false })
    open(ENCOUNTER_ID)
    await screen.findByRole('link', { name: 'Pharmacy · Amoxicillin' })
    expect(screen.queryByRole('button', { name: /^New / })).toBeNull()
  })

  it('offers each create step only with its write permission', async () => {
    staff.permissions = ['ehr.encounter.read', 'ehr.prescription.read', 'ehr.lab-request.read', 'ehr.lab-request.write']
    open(ENCOUNTER_ID)
    await screen.findByRole('button', { name: 'New lab request' })
    expect(screen.queryByRole('button', { name: 'New prescription' })).toBeNull()
  })

  it('says today’s empty sentences, and a refused read', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    expect(screen.getByText('No lab requests for this consultation.')).toBeTruthy()
  })

  it('shows a refused read in the design’s error box', async () => {
    api.records.mockRejectedValue(new HidApiError(503, 'Records are unavailable'))
    open(ENCOUNTER_ID)
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toBe(SAID_UNAVAILABLE)
    expect(document.body.textContent).not.toContain('Records are unavailable')
    // A read that failed is not still loading.
    expect(screen.queryByText('Loading records…')).toBeNull()
  })

  it('shows nothing of orders for an emergency patient, and the order pages show the read-only notice', async () => {
    // QA 1 Dec item 7: said on the page, even to a role that may open the emergency summary, not sent there silently.
    staff.permissions = [...staff.permissions, 'identity.break-glass.write']
    staff.activePatient = activePatient('emergency')
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    expect(await screen.findByText('Emergency access is read-only: you can’t place or change orders.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open read-only emergency summary →' }).getAttribute('href')).toBe('/provider/emergency/summary')
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
    expect(api.records).not.toHaveBeenCalled()
  })
})

/** Fictional orders past today's 50 to a page: "Test medicine 1" … and "Test 1" … with ids of their own. */
function manyPrescriptions(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) => prescription({
    id: `b1000000-0000-4000-8000-${String(from + index).padStart(12, '0')}`, medicationDisplay: `Test medicine ${from + index}`,
  }))
}

function manyLabRequests(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) => labRequest({
    id: `c1000000-0000-4000-8000-${String(from + index).padStart(12, '0')}`, testDisplay: `Test ${from + index}`,
  }))
}

type PageAnswer = { items: unknown[]; nextCursor: string | null }

/** Each kind's pages by cursor (none: the first page); a cursor with no page is refused as today's EHR refuses a stale one. */
function pagedLists(pages: Record<string, Record<string, PageAnswer>>) {
  api.records.mockImplementation(async (_facility: string, _patient: string, _encounter: string, kind: string, page?: { cursor?: string }) => {
    const answer = pages[kind]?.[page?.cursor ?? 'first']
    if (!answer) throw new HidApiError(400, 'The cursor is invalid.', { code: 'INVALID_CURSOR' })
    return answer
  })
}

const RX_PAGES = { first: { items: manyPrescriptions(1, 50), nextCursor: 'rx-page-2' }, 'rx-page-2': { items: manyPrescriptions(51, 53), nextCursor: null } }
const LAB_PAGES = { first: { items: manyLabRequests(1, 50), nextCursor: 'lab-page-2' }, 'lab-page-2': { items: manyLabRequests(51, 52), nextCursor: null } }

async function pagerOf(list: 'Pharmacy' | 'Laboratory') {
  const group = await screen.findByRole('group', { name: list })
  return { group, pager: within(group).getByRole('navigation', { name: 'Record pages' }) }
}

function pageButton(pager: HTMLElement, name: 'Previous page' | 'Next page') {
  return within(pager).getByRole('button', { name }) as HTMLButtonElement
}

/** A page button that cannot act is unavailable (aria-disabled) but stays focusable, as today's Pager. */
function unavailable(button: HTMLButtonElement) {
  return button.getAttribute('aria-disabled') === 'true' && !button.disabled
}

describe('Connected orders past 50 (review item 6: pagers past 50)', () => {
  it('item 6: pages more than 50 prescriptions with Next and Previous, sending today’s cursor', async () => {
    pagedLists({ prescriptions: RX_PAGES, 'lab-requests': { first: { items: [labRequest()], nextCursor: null } } })
    open(ENCOUNTER_ID)
    const { pager } = await pagerOf('Pharmacy')
    // The lab requests fit on one page: only the prescriptions are paged.
    expect(screen.getAllByRole('navigation', { name: 'Record pages' })).toHaveLength(1)
    expect(within(pager).getByText('Page 1')).toBeTruthy()
    expect(unavailable(pageButton(pager, 'Previous page'))).toBe(true)
    const list = screen.getByRole('list', { name: 'Orders from this consultation' })
    expect(within(list).getAllByRole('link', { name: /^Pharmacy · / })).toHaveLength(50)
    expect(within(list).queryByRole('link', { name: 'Pharmacy · Test medicine 51' })).toBeNull()
    // Today's first read takes no page argument.
    expect(api.records).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions')

    fireEvent.click(pageButton(pager, 'Next page'))
    expect(await within(pager).findByText('Page 2')).toBeTruthy()
    expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: 'rx-page-2', fresh: false })
    const second = screen.getByRole('list', { name: 'Orders from this consultation' })
    expect(within(second).getAllByRole('link', { name: /^Pharmacy · / }).map(link => link.textContent))
      .toEqual(['Pharmacy · Test medicine 51', 'Pharmacy · Test medicine 52', 'Pharmacy · Test medicine 53'])
    expect(within(second).getByRole('link', { name: 'Laboratory · Haemoglobin' })).toBeTruthy()
    expect(unavailable(pageButton(pager, 'Next page'))).toBe(true)
    expect(pageButton(pager, 'Previous page').getAttribute('aria-disabled')).toBeNull()

    fireEvent.click(pageButton(pager, 'Previous page'))
    expect(await within(pager).findByText('Page 1')).toBeTruthy()
    expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: false })
    expect(screen.getByRole('link', { name: 'Pharmacy · Test medicine 1' })).toBeTruthy()
    // As today, moving between record pages re-checks no access.
    expect(api.lookupPatient).not.toHaveBeenCalled()
  })

  it('item 6: pages more than 50 lab requests with Next and Previous on their own pager, sending today’s cursor', async () => {
    pagedLists({ prescriptions: RX_PAGES, 'lab-requests': LAB_PAGES })
    open(ENCOUNTER_ID)
    const lab = await pagerOf('Laboratory')
    const rx = await pagerOf('Pharmacy')
    expect(screen.getAllByRole('navigation', { name: 'Record pages' })).toHaveLength(2)
    expect(within(screen.getByRole('list', { name: 'Orders from this consultation' })).getAllByRole('link', { name: /^Laboratory · / })).toHaveLength(50)

    fireEvent.click(pageButton(lab.pager, 'Next page'))
    expect(await within(lab.pager).findByText('Page 2')).toBeTruthy()
    expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', { cursor: 'lab-page-2', fresh: false })
    const list = screen.getByRole('list', { name: 'Orders from this consultation' })
    expect(within(list).getAllByRole('link', { name: /^Laboratory · / }).map(link => link.textContent))
      .toEqual(['Laboratory · Test 51', 'Laboratory · Test 52'])
    // The prescriptions stay on their own first page.
    expect(within(rx.pager).getByText('Page 1')).toBeTruthy()
    expect(within(list).getAllByRole('link', { name: /^Pharmacy · / })).toHaveLength(50)
    expect(unavailable(pageButton(lab.pager, 'Next page'))).toBe(true)

    fireEvent.click(pageButton(lab.pager, 'Previous page'))
    expect(await within(lab.pager).findByText('Page 1')).toBeTruthy()
    expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', { cursor: undefined, fresh: false })
    expect(screen.getByRole('link', { name: 'Laboratory · Test 1' })).toBeTruthy()
  })

  it('item 6: starts a list again from the newest, with today’s notice, when EHR no longer accepts its cursor', async () => {
    // EHR refuses the second page's cursor (400 INVALID_CURSOR): the list is read again from the newest, afresh.
    pagedLists({ prescriptions: { first: RX_PAGES.first }, 'lab-requests': { first: { items: [labRequest()], nextCursor: null } } })
    open(ENCOUNTER_ID)
    const { group, pager } = await pagerOf('Pharmacy')
    const regions = within(group).getAllByRole('status')
    fireEvent.click(pageButton(pager, 'Next page'))
    // Said in a status region of its own (the pager's page is one too), which was on the page before its words.
    const notice = await within(group).findByText('This list changed since it was opened, so it shows the newest entries again.')
    expect(regions).toContain(notice.closest('[role="status"]'))
    expect(api.records).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: 'rx-page-2', fresh: false })
    expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: true })
    const shown = within(screen.getByRole('group', { name: 'Pharmacy' })).getByRole('navigation', { name: 'Record pages' })
    expect(within(shown).getByText('Page 1')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Pharmacy · Test medicine 1' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('item 6: says a page that could not be loaded beside its pager, in today’s words, and keeps the page shown', async () => {
    pagedLists({ prescriptions: RX_PAGES, 'lab-requests': { first: { items: [labRequest()], nextCursor: null } } })
    open(ENCOUNTER_ID)
    const { group, pager } = await pagerOf('Pharmacy')
    api.records.mockRejectedValueOnce(new HidApiError(503, 'EHR is unavailable.', { code: 'UNAVAILABLE' }))
    fireEvent.click(pageButton(pager, 'Next page'))
    expect((await within(group).findByRole('alert')).textContent).toBe(`The page could not be loaded. ${SAID_UNAVAILABLE}`)
    expect(document.body.textContent).not.toContain('EHR is unavailable.')
    expect(within(pager).getByText('Page 1')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Pharmacy · Test medicine 1' })).toBeTruthy()
    // The next move clears the notice and reads the page.
    fireEvent.click(pageButton(pager, 'Next page'))
    expect(await within(pager).findByText('Page 2')).toBeTruthy()
    expect(within(group).queryByRole('alert')).toBeNull()
  })

  it('item 6: shows no pager while each list fits on one page', async () => {
    open(ENCOUNTER_ID)
    await screen.findByRole('list', { name: 'Orders from this consultation' })
    expect(screen.queryByRole('navigation', { name: 'Record pages' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Pharmacy' })).toBeNull()
  })

  it('item 6: opens a prescription past the first 50 from its page, found by the order page’s own search across pages', async () => {
    pagedLists({ prescriptions: RX_PAGES, 'lab-requests': { first: { items: [labRequest()], nextCursor: null } } })
    open(ENCOUNTER_ID)
    const { pager } = await pagerOf('Pharmacy')
    fireEvent.click(pageButton(pager, 'Next page'))
    const link = await screen.findByRole('link', { name: 'Pharmacy · Test medicine 52' })
    expect(link.getAttribute('href')).toBe(`/provider/clinical/${ENCOUNTER_ID}/orders/pharmacy/b1000000-0000-4000-8000-000000000052`)
    api.records.mockClear()
    fireEvent.click(link)
    expect(await screen.findByRole('heading', { level: 1, name: 'Test medicine 52' })).toBeTruthy()
    expect(api.records).toHaveBeenNthCalledWith(1, FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions')
    expect(api.records).toHaveBeenNthCalledWith(2, FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: 'rx-page-2', fresh: false })
  })
})

describe('New pharmacy (prescription)', () => {
  async function form() {
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Add prescriptions' })).toBeTruthy()
    return screen.findByRole('button', { name: 'Save draft' })
  }

  it('saves today’s draft after the patient is confirmed and the access re-check, then opens the saved order', async () => {
    const save = await form()
    // The patient is the banner; the consultation carries in.
    expect(within(patientBanner()).getByText(PATIENT_NAME)).toBeTruthy()
    expect(within(patientBanner()).getByText(new RegExp(PATIENT_HID))).toBeTruthy()
    expect(screen.getByText('For this consultation')).toBeTruthy()
    expect(screen.getByText('This saves a draft. The pharmacy accepts and dispenses it as a next step.')).toBeTruthy()
    change('Medication', ' Amoxicillin ')
    change('Dose quantity', '500')
    change('Dose unit', 'mg')
    change('Route code', 'oral')
    change('Frequency', 'Twice daily')
    change('Instructions', 'After meals')
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
    expect(await screen.findByText('Clinical record saved.')).toBeTruthy()
    expect(api.createRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', {
      medicationDisplay: 'Amoxicillin', doseQuantity: 500, doseUnit: 'mg', routeCode: 'oral', frequency: 'Twice daily', instructions: 'After meals', status: 'draft',
    }, expect.any(String))
    expect(api.lookupPatient.mock.invocationCallOrder[0]!).toBeLessThan(api.createRecord.mock.invocationCallOrder[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
  })

  it('says to open the saved prescription to send it elsewhere, as Send to a pharmacy is on its own page (review)', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [], { crossFacilityOrders: true })
    await form()
    expect(await screen.findByText('This saves a draft. To send it to a pharmacy elsewhere, open it and choose Send to a pharmacy.')).toBeTruthy()
    expect(screen.queryByText(/in the list/)).toBeNull()
  })

  it('sends nothing when the patient is not confirmed (Cancel), and keeps what was typed', async () => {
    const save = await form()
    fill()
    fireEvent.click(save)
    const sheet = await screen.findByRole('dialog', { name: 'Confirm the patient' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirm the patient' })).toBeNull())
    expect(api.lookupPatient).not.toHaveBeenCalled()
    expect(api.createRecord).not.toHaveBeenCalled()
    expect(field('Medication').value).toBe('Amoxicillin')
    // Asked again, it saves.
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
  })

  it('keeps today’s limits and checks: required fields, and a dose with its unit picked from the list', async () => {
    const save = await form()
    expect(field('Medication').maxLength).toBe(500)
    expect(field('Route code').maxLength).toBe(100)
    expect(field('Frequency').maxLength).toBe(240)
    expect(field('Instructions').maxLength).toBe(4000)
    expect(field('Dose quantity').maxLength).toBe(12)
    expect(field('Dose quantity').inputMode).toBe('decimal')
    // The unit is a pick-list ("Other…" opens a field for one not listed).
    expect(field('Dose unit').tagName).toBe('SELECT')
    expect(options('Dose unit')).toEqual(['Select…', 'mg', 'g', 'mcg', 'mL', 'units', 'tablet(s)', 'capsule(s)', 'drop(s)', 'puff(s)', 'Other…'])
    expect(screen.queryByLabelText(labelled('Other unit'))).toBeNull()
    fireEvent.click(save)
    // Medication, frequency and instructions are required, as in classic; the dose and its unit are optional, together.
    expect(screen.getAllByText('Complete this field.')).toHaveLength(3)
    expect(field('Dose quantity').getAttribute('aria-invalid')).toBeNull()
    expect(field('Dose unit').getAttribute('aria-invalid')).toBeNull()
    expect(document.activeElement).toBe(field('Medication'))
    change('Medication', 'Amoxicillin')
    change('Frequency', 'Twice daily')
    change('Instructions', 'After meals')
    change('Dose quantity', '500')
    // Enter in a field submits the form: a dose without its unit is refused at the unit.
    fireEvent.submit(field('Frequency').closest('form')!)
    expect(await screen.findByText('Enter both dose quantity and dose unit, or leave both blank.')).toBeTruthy()
    expect(field('Dose unit').getAttribute('aria-invalid')).toBe('true')
    expect(screen.queryByText('Complete this field.')).toBeNull()
    // A dose is a number with at most four decimal places.
    change('Dose unit', 'mg')
    change('Dose quantity', '0.00001')
    fireEvent.submit(field('Frequency').closest('form')!)
    expect(await screen.findByText('Enter the dose as a number, like 0.5 or 250 (up to 4 decimal places).')).toBeTruthy()
    expect(field('Dose quantity').getAttribute('aria-invalid')).toBe('true')
    // Nor more than the record keeps (99,999,999.9999).
    change('Dose quantity', '100000000')
    fireEvent.submit(field('Frequency').closest('form')!)
    expect(await screen.findByText('This dose is too large. Check the number and its unit.')).toBeTruthy()
    expect(field('Dose quantity').getAttribute('aria-invalid')).toBe('true')
    // "Other…" asks for the unit, up to today's 80 characters (needed only with a dose).
    change('Dose unit', 'other')
    expect(field('Other unit').maxLength).toBe(80)
    expect(field('Other unit').required).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.createRecord).not.toHaveBeenCalled()
  })

  function fill() {
    change('Medication', 'Amoxicillin')
    change('Dose quantity', '500')
    change('Dose unit', 'mg')
    change('Frequency', 'Twice daily')
    change('Instructions', 'After meals')
  }

  it('gap: saves a prescription with no dose, the dose and its unit both left blank, as today (Clinical.tsx:505-512, :567)', async () => {
    const save = await form()
    change('Medication', 'Hydrocortisone 1% cream')
    change('Frequency', 'Twice daily')
    change('Instructions', 'Apply thinly to the rash')
    fireEvent.click(save)
    await confirmPatient(SAVE_RX('Hydrocortisone 1% cream'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    const body = api.createRecord.mock.calls[0]![4] as Record<string, unknown>
    expect(body).toEqual({ medicationDisplay: 'Hydrocortisone 1% cream', doseQuantity: undefined, doseUnit: undefined, routeCode: undefined,
      frequency: 'Twice daily', instructions: 'Apply thinly to the rash', status: 'draft' })
    expect(screen.queryByText('Complete this field.')).toBeNull()
  })

  it('marks the fields the EHR refused, and says each refusal', async () => {
    const save = await form()
    fill()
    api.createRecord.mockRejectedValue(new HidApiError(400, 'One or more request fields are invalid.', {
      code: 'VALIDATION_FAILED', details: [{ field: 'medicationDisplay', messages: ['medicationDisplay must be shorter than or equal to 500 characters'] }],
    }))
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(SAID_FIELDS_REFUSED)
    expect(document.body.textContent).not.toContain('request fields are invalid')
    expect(document.body.textContent).not.toContain('shorter than or equal to 500 characters')
    expect(field('Medication').getAttribute('aria-invalid')).toBe('true')
  })

  it('says a permission refusal, and an unanswered save sent again is the same create', async () => {
    const save = await form()
    fill()
    api.createRecord.mockRejectedValueOnce(new Error('Network error'))
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe('Record could not be saved.')
    expect(document.body.textContent).not.toContain('Network error')
    api.createRecord.mockRejectedValueOnce(new HidApiError(403, 'Your role may not write prescriptions.', { code: 'FORBIDDEN' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_RX(), 'Save prescription')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(SAID_REFUSED))
    expect(document.body.textContent).not.toContain('Your role may not write prescriptions.')
    expect(api.createRecord.mock.calls[1]![5]).toBe(api.createRecord.mock.calls[0]![5])
  })

  it('closes the patient when the re-check refuses, and shows that access ended', async () => {
    const save = await form()
    fill()
    api.lookupPatient.mockResolvedValue(deniedLookup)
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
    expect(await screen.findByText('Access to this patient ended')).toBeTruthy()
    expect(screen.getByText('Open the patient again to keep working.')).toBeTruthy()
    expect(staff.setActivePatient).toHaveBeenCalledWith(null)
    expect(api.createRecord).not.toHaveBeenCalled()
  })

  it('offers no form under read-only access, with today’s sentence', async () => {
    api.consentStatus.mockResolvedValue({ writeAllowed: false })
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    expect(await screen.findByText(READ_ONLY)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
  })

  it('refuses the page without the write permission', async () => {
    staff.permissions = ['ehr.encounter.read', 'ehr.prescription.read']
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    expect((await screen.findByRole('alert')).textContent).toBe('Your role can’t add this order.')
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
  })

  it('goes back to the encounter', async () => {
    await form()
    fireEvent.click(screen.getByRole('button', { name: 'Back to consultation' }))
    const actions = await screen.findByRole('region', { name: 'Available actions' })
    expect(within(actions).getByRole('button', { name: 'New prescription' })).toBeTruthy()
  })
})

describe('A prescription with no dose (a cream, or "as directed"), as classic allowed', () => {
  const PAIR = 'Enter both dose quantity and dose unit, or leave both blank.'

  async function form() {
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    return screen.findByRole('button', { name: 'Save draft' })
  }

  function fillWithoutDose(medicine = 'Hydrocortisone 1% cream') {
    change('Medication', medicine)
    change('Frequency', 'Twice daily')
    change('Instructions', 'Apply thinly to the rash')
  }

  it('saves with the dose and unit left blank, and sends no dose, as classic did', async () => {
    const save = await form()
    // Dose quantity and dose unit are optional (no asterisk); medication, frequency and instructions stay required, as in classic.
    expect(field('Dose quantity').required).toBe(false)
    expect(field('Dose unit').required).toBe(false)
    expect(field('Frequency').required).toBe(true)
    expect(field('Instructions').required).toBe(true)
    fillWithoutDose()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX('Hydrocortisone 1% cream'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    const [facility, patient, encounter, kind, body] = api.createRecord.mock.calls[0]!
    expect([facility, patient, encounter, kind]).toEqual([FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions'])
    // What goes to Health ID: no dose and no unit at all (and no route), exactly as classic's blank dose.
    expect(JSON.parse(JSON.stringify(body))).toEqual({
      medicationDisplay: 'Hydrocortisone 1% cream', frequency: 'Twice daily', instructions: 'Apply thinly to the rash', status: 'draft',
    })
  })

  it('refuses a dose without its unit, and a unit without a dose, with the paired sentence', async () => {
    const save = await form()
    fillWithoutDose()
    change('Dose quantity', '1')
    fireEvent.click(save)
    expect(await screen.findByText(PAIR)).toBeTruthy()
    expect(field('Dose unit').getAttribute('aria-invalid')).toBe('true')
    // At the missing half, with focus, as classic's FieldRefusal (Clinical.tsx:505-512).
    expect(document.activeElement).toBe(field('Dose unit'))
    expect(screen.queryByText('Complete this field.')).toBeNull()
    change('Dose quantity', '')
    change('Dose unit', 'g')
    fireEvent.click(save)
    expect(await screen.findByText(PAIR)).toBeTruthy()
    expect(field('Dose quantity').getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(field('Dose quantity'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.createRecord).not.toHaveBeenCalled()
  })

  it('asks for the other unit only when a dose is given', async () => {
    const save = await form()
    fillWithoutDose()
    change('Dose unit', 'other')
    // "Other…" with no dose and no unit typed is still a prescription with no dose.
    expect(field('Other unit').required).toBe(false)
    fireEvent.click(save)
    await confirmPatient(SAVE_RX('Hydrocortisone 1% cream'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(JSON.parse(JSON.stringify(api.createRecord.mock.calls[0]![4]))).not.toHaveProperty('doseUnit')
  })

  it('refuses a dose with "Other…" picked and no unit typed, at the other unit', async () => {
    const save = await form()
    fillWithoutDose()
    change('Dose quantity', '2')
    change('Dose unit', 'other')
    fireEvent.click(save)
    expect(await screen.findByText(PAIR)).toBeTruthy()
    expect(field('Other unit').getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(field('Other unit'))
    expect(api.createRecord).not.toHaveBeenCalled()
    change('Other unit', 'sachet(s)')
    fireEvent.click(save)
    await confirmPatient(SAVE_RX('Hydrocortisone 1% cream'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(api.createRecord.mock.calls[0]![4]).toMatchObject({ doseQuantity: 2, doseUnit: 'sachet(s)' })
  })

  it('offers New prescription only where the saved prescription can be read back, as classic did', async () => {
    staff.permissions = ['ehr.encounter.read', 'ehr.prescription.write', 'ehr.lab-request.read', 'ehr.lab-request.write']
    open(ENCOUNTER_ID)
    await screen.findByRole('button', { name: 'New lab request' })
    expect(screen.queryByRole('button', { name: 'New prescription' })).toBeNull()
  })

  it('offers New lab request only where the saved request can be read back, as classic did', async () => {
    staff.permissions = ['ehr.encounter.read', 'ehr.prescription.read', 'ehr.prescription.write', 'ehr.lab-request.write']
    open(ENCOUNTER_ID)
    await screen.findByRole('button', { name: 'New prescription' })
    expect(screen.queryByRole('button', { name: 'New lab request' })).toBeNull()
  })

  it('refuses the create page by its address without the read permission, so a real save never looks like a failure', async () => {
    staff.permissions = ['ehr.encounter.read', 'ehr.prescription.write']
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    expect((await screen.findByRole('alert')).textContent).toBe('Your role can’t add this order.')
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
  })
})

describe('New laboratory (lab request)', () => {
  async function form() {
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Add lab requests' })).toBeTruthy()
    return screen.findByRole('button', { name: 'Create lab request' })
  }

  function fill() {
    change('Test code system', 'LOINC')
    change('Test code', '718-7')
    change('Test display', 'Haemoglobin')
  }

  function handling() {
    return Array.from((field('Request handling') as unknown as HTMLSelectElement).options).map(option => option.value)
  }

  it('saves a draft with today’s fields and limits', async () => {
    api.createRecord.mockResolvedValue(labRequest())
    const save = await form()
    expect(field('Test code system').maxLength).toBe(255)
    expect(field('Test code').maxLength).toBe(100)
    expect(field('Test display').maxLength).toBe(500)
    expect(field('Specimen type code').maxLength).toBe(100)
    expect(field('Clinical information').maxLength).toBe(4000)
    expect(handling()).toEqual(['draft'])
    expect(screen.getByText('A draft is not sent to the Laboratory until it is activated. Only someone who may send requests to Lab can activate it or create an active request.')).toBeTruthy()
    fill()
    fireEvent.change(field('Priority'), { target: { value: 'urgent' } })
    fireEvent.click(save)
    await confirmPatient(SAVE_LAB(), 'Save draft')
    expect(await screen.findByText('Clinical record saved.')).toBeTruthy()
    expect(api.createRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', {
      testCodeSystem: 'LOINC', testCode: '718-7', testDisplay: 'Haemoglobin', priority: 'urgent', status: 'draft', specimenTypeCode: undefined, clinicalInformation: undefined,
    }, expect.any(String))
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
  })

  it('creates an active request that Lab accepts', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    api.createRecord.mockResolvedValue({ ...labRequest({ status: 'active' }), labHandoff: { state: 'accepted' } })
    await form()
    expect(handling()).toEqual(['draft', 'active'])
    expect(options('Request handling')).toEqual(['Save EHR draft', 'Create active request and send to Lab'])
    expect(screen.getByText('Active creation saves the request, then asks Lab to accept it. If Lab does not, the request stays saved and active, even when an error is shown: '
      + 'check the list before creating it again, then open the request and use Send to Lab.')).toBeTruthy()
    fill()
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SEND_LAB(), 'Send lab request')
    expect(await screen.findByText(`Lab request created and sent to ${FACILITY_NAME} laboratory.`)).toBeTruthy()
    expect(api.createRecord.mock.calls[0]![4]).toMatchObject({ status: 'active' })
  })

  it('words: says today’s refusal when the request handling chosen is not one offered (Clinical.tsx:518)', async () => {
    await form()
    fill()
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SAVE_LAB(), 'Save draft')
    expect(await screen.findByText('Choose a draft request.')).toBeTruthy()
    expect(api.createRecord).not.toHaveBeenCalled()
  })

  it('says Lab refused a saved active request, without its id, on the saved request’s page', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active' })])
    api.createRecord.mockRejectedValue(new HidApiError(409, `Lab request ${LAB} is saved and active in the EHR, but Lab refused it (LAB_TEST_UNKNOWN)`, { code: 'LAB_HANDOFF_REFUSED' }))
    await form()
    fill()
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SEND_LAB(), 'Send lab request')
    const alert = await screen.findByText(/^Lab request saved and active in the EHR, but Lab refused it/)
    expect(alert.textContent).toBe('Lab request saved and active in the EHR, but Lab refused it, so the Laboratory does not have it. Do not create it again: once that is resolved, use Send to Lab on the request.')
    expect(document.body.textContent).not.toContain('LAB_TEST_UNKNOWN')
    expect(alert.textContent).not.toContain(LAB)
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
    expect(api.records).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', { cursor: undefined, fresh: true })
  })

  it('says an active create may have been saved when the answer is unclear, and sends the same create again', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    api.createRecord.mockRejectedValue(new HidApiError(503, 'Lab is unavailable'))
    await form()
    fill()
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SEND_LAB(), 'Send lab request')
    expect((await screen.findByRole('alert')).textContent).toBe(`${SAID_UNAVAILABLE} The lab request may have been saved and active even so: check the list before creating it again.`)
    expect(document.body.textContent).not.toContain('Lab is unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SEND_LAB(), 'Send lab request')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(2))
    expect(api.createRecord.mock.calls[1]![5]).toBe(api.createRecord.mock.calls[0]![5])
  })

  it('creates and sends a request to another laboratory, after the patient’s agreement is ticked', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [labRequest()], { crossFacilityOrders: true })
    api.createRecord.mockResolvedValue(labRequest())
    routes.send.mockResolvedValue({})
    const save = await form()
    await waitFor(() => expect(handling()).toEqual(['draft', 'route']))
    expect(options('Request handling')).toEqual(['Save EHR draft', 'Create and send to another laboratory'])
    fill()
    fireEvent.change(field('Priority'), { target: { value: 'stat' } })
    fireEvent.change(field('Request handling'), { target: { value: 'route' } })
    expect(screen.getByText('The request is saved as a draft, then sent to the laboratory you choose: sending it activates it. If it can’t be sent, it stays a draft.')).toBeTruthy()
    fireEvent.click(save)
    // With no laboratory chosen nothing is asked or sent: the missing choice is said.
    expect(await screen.findByText('Choose the laboratory the patient will use.')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Confirm the patient' })).toBeNull()
    expect(api.createRecord).not.toHaveBeenCalled()
    change('Search for the laboratory', 'Demo  Laboratory ')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('radio', { name: /^Demo Laboratory · Registered office not on record/ }))
    expect(routes.destinations).toHaveBeenCalledWith(FACILITY_ID, 'laboratory', 'Demo Laboratory')
    expect(screen.getByText('Demo Laboratory is not alerted when it arrives: phone them.')).toBeTruthy()
    const send = screen.getByRole('button', { name: 'Create and send to Demo Laboratory' })
    fireEvent.click(send)
    expect(await screen.findByText('Tick the box to confirm that the patient agreed.')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Confirm the patient' })).toBeNull()
    expect(api.createRecord).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: `I confirm that Patient One agreed that ${FACILITY_NAME} sends this test request to Demo Laboratory.` }))
    fireEvent.click(send)
    await confirmPatient(`Send this lab request (Haemoglobin) for ${PATIENT_NAME} to Demo Laboratory?`, 'Send lab request')
    expect(await screen.findByText('Lab request created and sent to Demo Laboratory. It waits there until Demo Laboratory accepts it, and Patient One is told in the Health ID app.')).toBeTruthy()
    expect(api.createRecord.mock.calls[0]![4]).toMatchObject({ status: 'draft', priority: 'stat' })
    expect(routes.send).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab_request', LAB,
      { expectedRowVersion: 1, receivingFacilityId: LABORATORY_ID, attestationTextVersion: 'order-route-lab-attestation-v1' }, expect.any(String))
    expect(routes.send.mock.calls[0]![6]).not.toBe(api.createRecord.mock.calls[0]![5])
  })

  it('says a refused send leaves the saved draft', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [labRequest()], { crossFacilityOrders: true })
    api.createRecord.mockResolvedValue(labRequest())
    routes.send.mockRejectedValue(new HidApiError(409, 'Not eligible', { code: 'ORDER_ROUTE_DESTINATION_INELIGIBLE' }))
    await form()
    await waitFor(() => expect(handling()).toEqual(['draft', 'route']))
    fill()
    fireEvent.change(field('Request handling'), { target: { value: 'route' } })
    change('Search for the laboratory', 'Demo')
    fireEvent.keyDown(field('Search for the laboratory'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('radio', { name: /^Demo Laboratory/ }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm that Patient One agreed/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Create and send to Demo Laboratory' }))
    await confirmPatient(`Send this lab request (Haemoglobin) for ${PATIENT_NAME} to Demo Laboratory?`, 'Send lab request')
    expect(await screen.findByText('Saved as a draft. Not sent: Demo Laboratory can’t receive this order on Health ID at the moment. Choose another laboratory.')).toBeTruthy()
  })
})

describe('A prescription’s page', () => {
  it('shows the design’s record page: meta, saved record and today’s status changes', async () => {
    expect((await openOrder('pharmacy', RX)).textContent).toBe('Amoxicillin')
    expect(within(patientBanner()).getByText(PATIENT_NAME)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Back to consultation' })).toBeTruthy()
    expect(screen.getByText('Twice daily')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Saved record' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Actions' })).toBeTruthy()
    for (const name of ['Activate', 'Cancel order', 'Mark entered in error']) expect(screen.getByRole('button', { name })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send to Pharmacy' })).toBeNull()
    expect(api.records).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions')
  })

  it('says the route in plain words, with the route code under More details', async () => {
    await openOrder('pharmacy', RX)
    expect(savedValue('Route')).toEqual({ lead: 'By mouth', more: 'Route code: oral' })
    expect(screen.queryByText('oral')).toBeNull()
  })

  it('shows a route with no plain words as written', async () => {
    setLists([prescription({ routeCode: 'intrathecal' })], [])
    await openOrder('pharmacy', RX)
    expect(savedValue('Route')).toEqual({ lead: 'intrathecal', more: undefined })
  })

  it('says a missing route is not recorded', async () => {
    setLists([prescription({ routeCode: null })], [])
    await openOrder('pharmacy', RX)
    expect(savedValue('Route')).toEqual({ lead: 'Not recorded', more: undefined })
  })

  it('shows the loading state, then a missing order', async () => {
    setLists([], [])
    open(orderPath(ENCOUNTER_ID, 'pharmacy', RX))
    expect(screen.getByText('Loading records…')).toBeTruthy()
    expect(await screen.findByRole('heading', { level: 1, name: 'Record not found' })).toBeTruthy()
  })

  it('changes the status after the re-check, with a reason', async () => {
    await openOrder('pharmacy', RX)
    const activate = screen.getByRole('button', { name: 'Activate' })
    fireEvent.click(activate)
    expect(activate.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Prescription status')).toBeTruthy()
    // The form's button says the change in the action's plain verb, never "New status: Activate" (QA of 1 Dec, item 5).
    expect(screen.queryByText(/New status/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Update status' })).toBeNull()
    const submit = statusSubmit('Activate')
    change('Reason for change', 'ok')
    fireEvent.click(submit)
    expect(await screen.findByText('Give a reason of at least 3 characters.')).toBeTruthy()
    expect(api.updateRecord).not.toHaveBeenCalled()
    change('Reason for change', 'Treatment starts today')
    setLists([prescription({ status: 'active', rowVersion: 2 })], [])
    fireEvent.submit(field('Reason for change').closest('form')!)
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(api.updateRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', RX,
      { expectedRowVersion: 1, changeReason: 'Treatment starts today', status: 'active' })
    expect(api.lookupPatient.mock.invocationCallOrder[0]!).toBeLessThan(api.updateRecord.mock.invocationCallOrder[0]!)
    expect(await screen.findByRole('button', { name: 'Put on hold' })).toBeTruthy()
    expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: true })
  })

  it('asks a plain confirmation before cancelling; Escape keeps the order', async () => {
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    expect(screen.queryByText(/New status/)).toBeNull()
    expect(statusSubmit('Cancel order')).toBeTruthy()
    change('Reason for change', 'Prescribed in error')
    fireEvent.submit(field('Reason for change').closest('form')!)
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancel order?' })
    expect(within(dialog).queryByRole('textbox')).toBeNull()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.updateRecord).not.toHaveBeenCalled()
    fireEvent.submit(field('Reason for change').closest('form')!)
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel order' }))
    await waitFor(() => expect(api.updateRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', RX,
      { expectedRowVersion: 1, changeReason: 'Prescribed in error', status: 'cancelled' }))
  })

  it.each([
    // As it is sent, and again once it is answered, unless the answer is that nothing was changed.
    ['is changed', null, ['sent', 'answered']],
    ['may be changed, with no answer', new HidApiError(504, 'Gateway timeout'), ['sent', 'answered']],
    ['may be changed, with no answer in time', new HidApiError(408, 'Request timed out', { code: 'REQUEST_TIMEOUT' }), ['sent', 'answered']],
    ['was changed by a colleague', new HidApiError(412, 'Prescription changed since it was loaded', { code: 'VERSION_CONFLICT' }), ['sent', 'answered']],
    ['is refused', new HidApiError(403, 'Forbidden', { code: 'PERMISSION_DENIED' }), ['sent']],
    ['is refused for an allergy', new HidApiError(409, 'Allergy', { code: 'ALLERGY_WARNING_TOKEN_STALE' }), ['sent']],
  ])('tells a visit’s paper that waits when a prescription on it %s', async (_what, refused, told) => {
    const changed: string[] = []
    const stop = onMedicineChanged((ids, on, answered) => { if (on === '' && ids.join() === RX) changed.push(answered ? 'answered' : 'sent') })
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    if (refused) api.updateRecord.mockRejectedValue(refused)
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    change('Reason for change', 'Waiting for results')
    fireEvent.submit(field('Reason for change').closest('form')!)
    await waitFor(() => expect(api.updateRecord).toHaveBeenCalled())
    await act(async () => {})
    expect(changed).toEqual(told)
    stop()
  })

  it('keeps a conflict in the form', async () => {
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    api.updateRecord.mockRejectedValue(new HidApiError(412, 'Prescription changed since it was loaded'))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    expect(screen.getByText(/^This hospital’s pharmacy can no longer dispense the version it was sent/)).toBeTruthy()
    change('Reason for change', 'Waiting for results')
    fireEvent.submit(field('Reason for change').closest('form')!)
    expect((await screen.findByRole('alert')).textContent).toBe(SAID_CHANGED)
    expect(document.body.textContent).not.toContain('Prescription changed since it was loaded')
  })

  it('sends an active prescription to Pharmacy, the same send again after no answer', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    expect(screen.getByText('Send active prescription to Pharmacy')).toBeTruthy()
    change('Reason', 'Collect')
    fireEvent.submit(field('Reason').closest('form')!)
    expect(await screen.findByText('Give a reason of at least 8 characters.')).toBeTruthy()
    change('Reason', 'Patient collecting today')
    api.acceptPrescription.mockRejectedValueOnce(new Error('Network error'))
    fireEvent.submit(field('Reason').closest('form')!)
    expect((await screen.findByRole('alert')).textContent).toBe('Send to Pharmacy could not be completed.')
    expect(document.body.textContent).not.toContain('Network error')
    api.acceptPrescription.mockResolvedValueOnce({})
    fireEvent.submit(field('Reason').closest('form')!)
    expect(await screen.findByText('Pharmacy accepted this exact prescription version.')).toBeTruthy()
    expect(api.acceptPrescription).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, RX, 3, 'Patient collecting today', expect.any(String))
    expect(api.acceptPrescription.mock.calls[1]![6]).toBe(api.acceptPrescription.mock.calls[0]![6])
  })

  it('says why Pharmacy did not take it, reading the order again', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    api.acceptPrescription.mockRejectedValue(new HidApiError(409, 'Not eligible', { code: 'PHARMACY_PRESCRIPTION_NOT_ELIGIBLE' }))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    fireEvent.submit(field('Reason').closest('form')!)
    expect(await screen.findByText('This prescription no longer matches what was sent (it was changed, put on hold or cancelled meanwhile), so Pharmacy did not accept it. The list was reloaded.')).toBeTruthy()
  })

  // hid-system 0100: Pharmacy checks the prescription itself as it accepts it, and the EHR passes its refusal on.
  it.each([
    ['PRESCRIPTION_SOURCE_VERSION_MISMATCH', 409, 'This prescription changed since it was read; reload it and send it again',
      'This prescription changed since it was loaded, so it was not sent to Pharmacy: check it, and send it again if it is still needed.'],
    ['PRESCRIPTION_SOURCE_NOT_ACTIVE', 409, 'This prescription is no longer active, so Pharmacy did not accept it',
      'This prescription is no longer active, so it was not sent to Pharmacy.'],
    ['PRESCRIPTION_SOURCE_NOT_FOUND', 404, 'The prescription was not found at this facility',
      'This prescription can’t be sent to Pharmacy as it is: check it, and try again if it is still needed.'],
    ['PRESCRIPTION_SOURCE_MISMATCH', 422, 'The details sent do not match the prescription, so Pharmacy did not accept it',
      'This prescription can’t be sent to Pharmacy as it is: check it, and try again if it is still needed.'],
  ])('reads the order again and says plainly why Pharmacy refused it (%s)', async (code, status, detail, said) => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    api.acceptPrescription.mockRejectedValueOnce(new HidApiError(status, detail, { code }))
    await openOrder('pharmacy', RX)
    api.records.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    fireEvent.submit(field('Reason').closest('form')!)

    expect(await screen.findByText(`${said} The list was reloaded.`)).toBeTruthy()
    expect(api.records).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: true })
    expect(document.body.textContent).not.toContain(code)
    expect(document.body.textContent).not.toContain(detail)
    expect(screen.queryByText('Pharmacy accepted this exact prescription version.')).toBeNull()
  })

  it('sends the version read again, under a new key, after Pharmacy found the prescription changed', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    api.acceptPrescription.mockRejectedValueOnce(new HidApiError(409, 'This prescription changed since it was read; reload it and send it again',
      { code: 'PRESCRIPTION_SOURCE_VERSION_MISMATCH' }))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    setLists([prescription({ status: 'active', rowVersion: 4, instructions: 'Before meals' })], [])
    fireEvent.submit(field('Reason').closest('form')!)
    expect(await screen.findByText(/^This prescription changed since it was loaded/)).toBeTruthy()

    api.acceptPrescription.mockResolvedValueOnce({})
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    fireEvent.submit(field('Reason').closest('form')!)
    expect(await screen.findByText('Pharmacy accepted this exact prescription version.')).toBeTruthy()
    expect(api.acceptPrescription).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, RX, 4, 'Patient collecting today', expect.any(String))
    expect(api.acceptPrescription.mock.calls[1]![6]).not.toBe(api.acceptPrescription.mock.calls[0]![6])
  })

  it('says Pharmacy already holds work for it', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    api.acceptPrescription.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'IDEMPOTENCY_CONFLICT' }))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    fireEvent.submit(field('Reason').closest('form')!)
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Pharmacy already holds work for this prescription/)
  })

  it('offers no change under read-only access', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    api.consentStatus.mockResolvedValue({ writeAllowed: false })
    await openOrder('pharmacy', RX)
    expect(await screen.findByText(READ_ONLY)).toBeTruthy()
    // Printing is a read, so it stays; nothing that changes the order is offered.
    expect(screen.getByRole('button', { name: 'Print prescription' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send to Pharmacy' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull()
  })

  it('shows today’s message when the order cannot be read', async () => {
    api.records.mockRejectedValue(new HidApiError(503, 'Identity is unavailable'))
    open(orderPath(ENCOUNTER_ID, 'pharmacy', RX))
    expect((await screen.findByRole('alert')).textContent).toBe(SAID_UNAVAILABLE)
    expect(document.body.textContent).not.toContain('Identity is unavailable')
  })
})

describe('A lab request’s page', () => {
  it('names the test, with its code under More details rather than a code line', async () => {
    await openOrder('laboratory', LAB)
    expect(savedValue('Test')).toEqual({ lead: 'Haemoglobin', more: 'Code: LOINC 718-7' })
    expect(screen.queryByText('Code', { selector: 'dt' })).toBeNull()
    expect(screen.queryByText('LOINC 718-7')).toBeNull()
  })

  it('names a test with no name by its code, with no More details', async () => {
    setLists([], [labRequest({ testDisplay: '  ' })])
    await openOrder('laboratory', LAB)
    expect(savedValue('Test')).toEqual({ lead: 'LOINC 718-7', more: undefined })
  })

  it('offers today’s draft changes to a role that can’t send to Lab, and says who can', async () => {
    expect((await openOrder('laboratory', LAB)).textContent).toBe('Haemoglobin')
    expect(screen.getByRole('button', { name: 'Cancel order' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mark entered in error' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Activate and send to Lab' })).toBeNull()
    expect(screen.getByText('Only someone who may send requests to Lab can activate this draft.')).toBeTruthy()
    expect(screen.getByText('Routine')).toBeTruthy()
  })

  it('activates a draft and says what Lab answered', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    api.updateRecord.mockResolvedValue({ ...labRequest({ status: 'active', rowVersion: 2 }), labHandoff: { state: 'already_accepted', code: 'LAB_ORDER_ALREADY_ACCEPTED' } })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'Activate and send to Lab' }))
    expect(screen.getByText('Lab request status')).toBeTruthy()
    expect(screen.queryByText(/New status/)).toBeNull()
    expect(statusSubmit('Activate and send to Lab')).toBeTruthy()
    change('Reason for change', 'Results needed today')
    fireEvent.submit(field('Reason for change').closest('form')!)
    expect(await screen.findByText('Lab request activated in the EHR, but Lab holds an earlier version of it, so this change is not in Lab. Contact the laboratory.')).toBeTruthy()
  })

  it('sends an active request to Lab, the same send again after Lab did not confirm', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    await openOrder('laboratory', LAB)
    expect(screen.getByText(/^Lab may already be working on this request/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
    expect(screen.getByText(/^Sends this active request to Lab if Lab does not have it yet/)).toBeTruthy()
    api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' }))
    const send = screen.getAllByRole('button', { name: 'Send to Lab' })[1]!
    fireEvent.click(send)
    expect((await screen.findByRole('alert')).textContent).toBe('Lab did not confirm that it accepted this request, so the Laboratory may not have it: send again.')
    api.sendLabRequestToLab.mockResolvedValueOnce({})
    fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
    expect(await screen.findByText('Lab accepted this lab request at its current version.')).toBeTruthy()
    expect(api.sendLabRequestToLab).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, LAB, 3, expect.any(String))
    expect(api.sendLabRequestToLab.mock.calls[1]![5]).toBe(api.sendLabRequestToLab.mock.calls[0]![5])
    // The page's own re-check before its first read, then one before each send.
    expect(api.lookupPatient).toHaveBeenCalledTimes(3)
  })

  it('reads the request again when Lab says it is no longer active', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    api.sendLabRequestToLab.mockRejectedValue(new HidApiError(409, 'Not eligible', { code: 'LAB_REQUEST_NOT_ELIGIBLE' }))
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
    expect(await screen.findByText('This lab request is no longer active, so it was not sent to Lab. The list was reloaded.')).toBeTruthy()
  })

  it('reads released results only when asked, with today’s words', async () => {
    staff.permissions = [...READ_WRITE, 'lab.result.released.read']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    api.labReleasedResultsForOrder.mockResolvedValue({
      workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID, acceptedAt: '2026-10-30T10:00:00.000Z',
      test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' },
      results: [{ id: 'r1', executionId: 'x1', status: 'released', verificationStatus: 'verified', currentVersion: 2, currentReleasedVersion: 2, revisions: [
        { version: 2, resultType: 'numeric', numericValue: 9.8, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low', entrySource: 'manual',
          verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-30T11:00:00.000Z', releasedAt: '2026-10-30T11:30:00.000Z', correctionReason: null },
      ] }],
    })
    await openOrder('laboratory', LAB)
    expect(api.labReleasedResultsForOrder).not.toHaveBeenCalled()
    const view = screen.getByRole('button', { name: 'View released results' })
    fireEvent.click(view)
    expect(view.getAttribute('aria-expanded')).toBe('true')
    // Classic's line: the value, then Lab's flag in its words (staff/labRevisions.tsx:47).
    expect(await screen.findByText('9.8 g/dL · low')).toBeTruthy()
    expect(screen.getByText('Reference range: 12.0-15.5')).toBeTruthy()
    expect(screen.getByText('Result 1')).toBeTruthy()
    // The test leads with its name; its code waits under a closed "More details" (owner decision 33.4).
    const named = screen.getByText(/^Haemoglobin · accepted by Lab /)
    expect(named.textContent).toBe(`Haemoglobin · accepted by Lab ${formatDateTime('2026-10-30T10:00:00.000Z')}`)
    expect(named.textContent).not.toContain('718-7')
    const details = named.parentElement!.querySelector(':scope > details') as HTMLDetailsElement
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('More details: Haemoglobin')
    expect(details.querySelector(':scope > div')?.textContent).toBe('Code: LOINC 718-7')
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledWith(FACILITY_ID, LAB, 'direct-care')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
    await waitFor(() => expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2))
  })

  describe('"Discussed with the patient"', () => {
    const answer = {
      workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID, acceptedAt: '2026-10-30T10:00:00.000Z',
      test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' },
      results: [{ id: 'r1', executionId: 'x1', status: 'released', verificationStatus: 'verified', currentVersion: 1, currentReleasedVersion: 1,
        revisions: [
          { version: 1, resultType: 'numeric', numericValue: 9.8, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low', entrySource: 'manual',
            verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-30T11:00:00.000Z', releasedAt: '2026-10-30T11:30:00.000Z', correctionReason: null },
        ] }],
    }
    const held = (fields: Record<string, unknown> = {}) => readDiscussionList({ results: [{ resultId: 'r1', resultVersion: 1, test: answer.test,
      releasedAt: '2026-10-30T11:30:00.000Z', gate: { sensitive: false, critical: true, earlierVersion: false }, finishedVisit: true, discussion: null,
      fromMergedRecord: false, visibleToPatient: false, ...fields }], nextCursor: null })
    async function openResults(request: Record<string, unknown>, ...permissions: string[]) {
      staff.permissions = [...READ_WRITE, 'lab.result.released.read', ...permissions]
      setLists([], [labRequest({ rowVersion: 3, ...request })])
      api.labReleasedResultsForOrder.mockResolvedValue(answer)
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
      expect(await screen.findByText('9.8 g/dL · low')).toBeTruthy()
      await act(async () => {})
    }

    it('is offered on the order page only for a held result, once the routes are served', async () => {
      // Today's backends do not serve the list: nothing is said.
      await openResults({ status: 'active' }, 'lab.result.discuss')
      expect(discussed.list).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID)
      expect(document.body.textContent).not.toMatch(/discussed/i)
      discussed.list.mockResolvedValue(held())
      fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
      expect(await screen.findByRole('button', { name: 'Mark as discussed with the patient' })).toBeTruthy()
      expect(discussed.list).toHaveBeenCalledTimes(2)
    })

    it.each([
      ['cancelled', /This request was cancelled, so the patient's chat doesn't use its results\.$/],
      ['entered_in_error', /This request was marked entered in error, so the patient's chat doesn't use its results\.$/],
    ])('says of a %s request’s result that the patient’s chat doesn’t use it', async (status, words) => {
      discussed.list.mockResolvedValue(held())
      await openResults({ status }, 'lab.result.discuss')
      fireEvent.click(screen.getByRole('button', { name: 'Mark as discussed with the patient' }))
      expect(within(screen.getByRole('alertdialog')).getByText(words)).toBeTruthy()
    })

    it('says what to do where the laboratory withdrew the result while the page was open, also once the request is read again for it', async () => {
      discussed.list.mockResolvedValue(held())
      await openResults({ status: 'active' }, 'lab.result.discuss')
      discussed.mark.mockRejectedValue(new HidApiError(409, 'This result was entered in error', { code: 'RESULT_ENTERED_IN_ERROR' }))
      api.labReleasedResultsForOrder.mockResolvedValue({ ...answer, results: [{ ...answer.results[0]!, status: 'entered_in_error',
        withdrawal: { at: '2026-10-31T09:00:00.000Z', reason: 'other_person', releasedAt: '2026-10-30T11:30:00.000Z', wasCritical: false } }] })
      setLists([], [labRequest({ rowVersion: 3, status: 'active', labProgress: 'result_entered_in_error' })])
      fireEvent.click(screen.getByRole('button', { name: 'Mark as discussed with the patient' }))
      await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Mark as discussed with the patient' })) })
      await act(async () => {})
      expect(screen.getByText('Result 1, version 1: the laboratory withdrew this result, so it can\'t be marked. Do not use it. See below what to tell the patient.')).toBeTruthy()
      expect(screen.getByText(/If the patient was told this result, tell them it was withdrawn\.$/)).toBeTruthy()
      expect(screen.queryByText('9.8 g/dL · low')).toBeNull()
    })

    it('asks for nothing while the account has no right to mark, as every account before the backend serves it', async () => {
      await openResults({ status: 'active' })
      expect(discussed.list).not.toHaveBeenCalled()
      expect(document.body.textContent).not.toMatch(/discussed/i)
    })
  })

  it('names released results for a test with no name by its code, with no More details, and prints it by its code', async () => {
    staff.permissions = [...READ_WRITE, 'lab.result.released.read']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    api.labReleasedResultsForOrder.mockResolvedValue({ workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID,
      acceptedAt: '2026-10-30T10:00:00.000Z', test: { codeSystem: 'LOINC', code: '718-7', name: '' },
      results: [{ id: 'r1', executionId: 'x1', status: 'released', verificationStatus: 'verified', currentVersion: 1, currentReleasedVersion: 1, revisions: [
        { version: 1, resultType: 'numeric', numericValue: 9.8, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low', entrySource: 'manual',
          verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-30T11:00:00.000Z', releasedAt: '2026-10-30T11:30:00.000Z', correctionReason: null },
      ] }] })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
    const named = await screen.findByText(/^LOINC 718-7 · accepted by Lab /)
    // In classic's date format (toLocaleString), as every released-results date is (Clinical.tsx:931).
    expect(named.textContent).toBe(`LOINC 718-7 · accepted by Lab ${formatDateTime('2026-10-30T10:00:00.000Z')}`)
    expect(named.parentElement!.querySelector(':scope > details')).toBeNull()
    // The printed result names the test the same way.
    let printed = ''
    vi.spyOn(window, 'print').mockImplementation(() => { printed = document.querySelector('[data-clinical-print="lab-result"]')?.textContent ?? '' })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print result' })) })
    expect(printed).toContain('LOINC 718-7')
    act(() => { window.dispatchEvent(new Event('afterprint')) })
  })

  it('prints the released result as a lab result paper', async () => {
    staff.permissions = [...READ_WRITE, 'lab.result.released.read']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    api.labReleasedResultsForOrder.mockResolvedValue({
      workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID, acceptedAt: '2026-10-30T10:00:00.000Z',
      test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' },
      results: [{ id: 'r1', executionId: 'x1', status: 'released', verificationStatus: 'verified', currentVersion: 2, currentReleasedVersion: 2, revisions: [
        { version: 2, resultType: 'numeric', numericValue: 9.8, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low', entrySource: 'manual',
          verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-30T11:00:00.000Z', releasedAt: '2026-10-30T11:30:00.000Z', correctionReason: null },
      ] }],
    })
    let printed = ''
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => { printed = document.querySelector('[data-clinical-print="lab-result"]')?.textContent ?? '' })
    await openOrder('laboratory', LAB)
    // No print until a result is read and shown.
    expect(screen.queryByRole('button', { name: 'Print result' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
    const button = await screen.findByRole('button', { name: 'Print result' })
    await act(async () => { fireEvent.click(button) })
    expect(printSpy).toHaveBeenCalledTimes(1)
    for (const words of [FACILITY_NAME, PATIENT_NAME, PATIENT_HID, 'Laboratory result', 'Haemoglobin', '9.8 g/dL', '12.0-15.5', 'Low']) expect(printed).toContain(words)
    // The results were read again first, once.
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
  })

  it('never prints a value the laboratory has corrected since the page was opened: the new one is shown, and the next press prints it', async () => {
    staff.permissions = [...READ_WRITE, 'lab.result.released.read']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    const version = (number: number, value: number) => ({ version: number, resultType: 'numeric', numericValue: value, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5',
      abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-30T11:00:00.000Z',
      releasedAt: '2026-10-30T11:30:00.000Z', correctionReason: number > 1 ? 'Wrong tube' : null })
    const released = (...revisions: ReturnType<typeof version>[]) => ({ workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID,
      acceptedAt: '2026-10-30T10:00:00.000Z', test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' },
      results: [{ id: 'r1', executionId: 'x1', status: 'released', verificationStatus: 'verified', currentVersion: revisions.length, currentReleasedVersion: revisions.length, revisions }] })
    api.labReleasedResultsForOrder.mockResolvedValue(released(version(1, 7.1)))
    let printed = ''
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => { printed = document.querySelector('[data-clinical-print="lab-result"]')?.textContent ?? '' })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
    const button = await screen.findByRole('button', { name: 'Print result' })
    api.labReleasedResultsForOrder.mockResolvedValue(released(version(1, 7.1), version(2, 9.8)))
    await act(async () => { fireEvent.click(button) })
    expect(printSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('These results have changed since you opened them, so they were not printed. Check them, then press Print result again.')
    expect(screen.getByText(/9\.8 g\/dL/)).toBeTruthy()
    await act(async () => { fireEvent.click(button) })
    expect(printSpy).toHaveBeenCalledTimes(1)
    expect(printed).toContain('9.8 g/dL')
    expect(printed).not.toContain('7.1')
    act(() => { window.dispatchEvent(new Event('afterprint')) })
  })

  describe('in Safari, which prints a PDF in a tab opened in the press', () => {
    /** Each tab as window.open gives it: its own page, and an address the PDF is put at. */
    const tabs: { document: Document; location: { replace: ReturnType<typeof vi.fn> }; close: ReturnType<typeof vi.fn>; closed: boolean; opener: unknown }[] = []
    const released = (value: number) => ({ workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID,
      acceptedAt: '2026-10-30T10:00:00.000Z', test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' },
      results: [{ id: 'r1', executionId: 'x1', status: 'released', verificationStatus: 'verified', currentVersion: 1, currentReleasedVersion: 1,
        revisions: [{ version: 1, resultType: 'numeric', numericValue: value, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low', entrySource: 'manual',
          verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-30T11:00:00.000Z', releasedAt: '2026-10-30T11:30:00.000Z', correctionReason: null }] }] })
    const made: string[] = []
    beforeEach(() => {
      tabs.length = 0; made.length = 0
      staff.permissions = [...READ_WRITE, 'lab.result.released.read']
      setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
      api.labReleasedResultsForOrder.mockResolvedValue(released(7.1))
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15')
      vi.spyOn(window, 'open').mockImplementation(() => {
        const tab = { document: document.implementation.createHTMLDocument(''), location: { replace: vi.fn() }, close: vi.fn(), closed: false, opener: null }
        tabs.push(tab)
        return tab as unknown as Window
      })
      paperPdf.mockImplementation((root: Element) => { made.push(root.textContent ?? ''); return Promise.resolve(new Blob(['%PDF-1.3'])) })
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:https://ehr.example.test/0b7c4c4e'), revokeObjectURL: vi.fn() }))
    })
    afterEach(() => { vi.unstubAllGlobals() })
    /** The results shown, then "Print result" pressed; its read is answered with `answer`. */
    async function pressPrint() {
      const page = open(orderPath(ENCOUNTER_ID, 'laboratory', LAB))
      fireEvent.click(await screen.findByRole('button', { name: 'View released results' }))
      const button = await screen.findByRole('button', { name: 'Print result' })
      let settle!: (value: unknown) => void
      api.labReleasedResultsForOrder.mockImplementationOnce(() => new Promise(resolve => { settle = resolve }))
      fireEvent.click(button)
      return { page, button, answer: (value: unknown) => act(async () => { settle(value) }) }
    }

    it('opens the tab before the read is answered, saying what is coming, and puts the PDF in it', async () => {
      const { answer } = await pressPrint()
      expect(tabs).toHaveLength(1)
      expect(tabs[0]!.document.title).toBe('Lab result')
      expect(tabs[0]!.document.body.textContent).toMatch(/^Getting the paper ready to print…/)
      expect(made).toEqual([])
      await answer(released(7.1))
      await waitFor(() => expect(tabs[0]!.location.replace).toHaveBeenCalledTimes(1))
      expect(made).toEqual([expect.stringContaining('7.1 g/dL')])
      expect(tabs).toHaveLength(1)
      expect(tabs[0]!.close).not.toHaveBeenCalled()
    })

    it('closes the tab where the results have changed, and the next press opens one more for the new ones', async () => {
      const { button, answer } = await pressPrint()
      await answer(released(9.8))
      expect(tabs[0]!.close).toHaveBeenCalledTimes(1)
      expect(made).toEqual([])
      api.labReleasedResultsForOrder.mockResolvedValue(released(9.8))
      await act(async () => { fireEvent.click(button) })
      await waitFor(() => expect(tabs[1]!.location.replace).toHaveBeenCalledTimes(1))
      expect(made).toEqual([expect.stringContaining('9.8 g/dL')])
      expect(tabs).toHaveLength(2)
    })

    it('closes the tab where the page is left before the answer, and makes nothing of a late one', async () => {
      const { page, answer } = await pressPrint()
      page.unmount()
      expect(tabs[0]!.close).toHaveBeenCalledTimes(1)
      await answer(released(7.1))
      expect(made).toEqual([])
    })
  })

  it('offers no result print when nothing is released', async () => {
    staff.permissions = [...READ_WRITE, 'lab.result.released.read']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    api.labReleasedResultsForOrder.mockResolvedValue({ workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID,
      acceptedAt: '2026-10-30T10:00:00.000Z', test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, results: [] })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
    expect(await screen.findByText('No result released yet.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Print result' })).toBeNull()
  })

  it('prints a prescription with the patient, Health ID, the medicine and the prescriber', async () => {
    staff.permissions = [...READ_WRITE]
    // As production has them: the session's actor.id is the sign-in subject, the prescription carries the author's account.
    staff.signedIn = SIGNED_IN
    setLists([prescription({ status: 'active', rowVersion: 3, createdBy: SIGNED_IN.accountId, createdByMembershipId: SIGNED_IN.membershipId,
      startsOn: '2026-10-30', endsOn: '2026-11-05' })], [])
    let printed = ''
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => { printed = document.querySelector('[data-clinical-print="prescription"]')?.textContent ?? '' })
    await openOrder('pharmacy', RX)
    const button = screen.getByRole('button', { name: 'Print prescription' })
    expect(button.getAttribute('aria-expanded')).toBeNull()
    await pressPrint(button)
    expect(printSpy).toHaveBeenCalledTimes(1)
    for (const words of [FACILITY_NAME, PATIENT_NAME, PATIENT_HID, 'Amoxicillin 500 mg', 'By mouth · Twice daily · for 7 days', 'After meals', 'Demo Clinician', 'Licence number']) {
      expect(printed).toContain(words)
    }
    // The paper leaves the page once the print dialog closes.
    act(() => { window.dispatchEvent(new Event('afterprint')) })
    expect(document.querySelector('[data-clinical-print]')).toBeNull()
  })

  it('prints the patient’s allergies on it, read when Print is pressed (question 322)', async () => {
    staff.permissions = [...READ_WRITE, 'ehr.note.read']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    let printed = ''
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => { printed = document.querySelector('[data-paper-allergies]')?.textContent ?? '' })
    await openOrder('pharmacy', RX)
    const before = api.allergies.mock.calls.length
    let answer: (value: unknown) => void = () => {}
    api.allergies.mockImplementation(() => new Promise(done => { answer = done }))
    const button = screen.getByRole('button', { name: 'Print prescription' })
    await pressPrint(button)
    expect(api.allergies).toHaveBeenCalledTimes(before + 1)
    expect(printSpy).not.toHaveBeenCalled()
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('Getting the paper ready to print…')).toBeTruthy()
    await act(async () => { answer({ recorded: [{ id: 'al-1', substance: 'Penicillin', severity: 'severe', reaction: 'Anaphylaxis', status: 'active', rowVersion: 1 }], patientReported: { allergies: null, updatedAt: null } }) })
    expect(printed).toBe('AllergiesPenicillin (severe: Anaphylaxis)')
    expect(button.getAttribute('aria-disabled')).toBeNull()
    act(() => { window.dispatchEvent(new Event('afterprint')) })
    api.allergies.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'UNAVAILABLE' }))
    await pressPrint(button)
    expect(printed).toBe('Allergies: Allergies couldn’t be loaded when this was printed. Ask the patient.')
  })

  describe('while the prescription is changed on its own page', () => {
    const NONE = { recorded: [], patientReported: { allergies: null, updatedAt: null } }
    const UNREAD = 'Not printed: the prescription may have changed. Open it again, then print.'
    let printSpy: ReturnType<typeof vi.spyOn>
    let answer: (value: unknown) => void
    beforeEach(() => {
      staff.permissions = [...READ_WRITE, 'ehr.note.read']
      setLists([prescription({ status: 'active', rowVersion: 3 })], [])
      printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})
      api.allergies.mockImplementation(() => new Promise(done => { answer = done }))
    })
    const cancelOrder = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
      change('Reason for change', 'Prescribed in error')
      fireEvent.submit(field('Reason for change').closest('form')!)
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel order' }))
      await waitFor(() => expect(api.updateRecord).toHaveBeenCalled())
    }

    it('a paper that waits isn’t printed as the change is on its way, nor once it is cancelled', async () => {
      let saved: (value: unknown) => void = () => {}
      api.updateRecord.mockImplementation(() => new Promise(done => { saved = done }))
      await openOrder('pharmacy', RX)
      await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
      await cancelOrder()
      await act(async () => { answer(NONE) })
      expect(printSpy).not.toHaveBeenCalled()
      setLists([prescription({ status: 'cancelled', rowVersion: 4 })], [])
      await act(async () => { saved(prescription({ status: 'cancelled', rowVersion: 4 })) })
      expect(await screen.findByText('Not printed: the prescription is no longer active.')).toBeTruthy()
      expect(printSpy).not.toHaveBeenCalled()
    })

    it('a paper that waits is printed all the same where the change is refused', async () => {
      let refuse: (reason: unknown) => void = () => {}
      api.updateRecord.mockImplementation(() => new Promise((_done, fail) => { refuse = fail }))
      await openOrder('pharmacy', RX)
      await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
      await cancelOrder()
      await act(async () => { answer(NONE) })
      expect(printSpy).not.toHaveBeenCalled()
      await act(async () => { refuse(new HidApiError(403, 'Forbidden', { code: 'PERMISSION_DENIED' })) })
      expect(printSpy).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['was saved, but couldn’t be read again', () => { api.updateRecord.mockImplementation(async () => { api.records.mockRejectedValue(new HidApiError(503, 'Unavailable')); return prescription({ status: 'cancelled', rowVersion: 4 }) }) }],
      ['may have been saved: its answer was lost', () => { api.updateRecord.mockRejectedValue(new TypeError('Failed to fetch')) }],
      ['may have been saved: no answer came in time', () => { api.updateRecord.mockRejectedValue(new HidApiError(408, 'Request timed out', { code: 'REQUEST_TIMEOUT' })) }],
      ['was refused: a colleague had changed it first', () => { api.updateRecord.mockRejectedValue(new HidApiError(412, 'x', { code: 'VERSION_CONFLICT' })) }],
      ['was refused: its visit is entered in error', () => { api.updateRecord.mockRejectedValue(new HidApiError(409, 'x', { code: 'VISIT_ENTERED_IN_ERROR' })) }],
    ])('nothing is printed of it, now or at the next press, where the change %s', async (_what, arrange) => {
      await openOrder('pharmacy', RX)
      await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
      arrange()
      await cancelOrder()
      expect(await screen.findByText(UNREAD)).toBeTruthy()
      await act(async () => { answer(NONE) })
      await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
      await act(async () => { answer(NONE) })
      expect(screen.getByText(UNREAD)).toBeTruthy()
      expect(printSpy).not.toHaveBeenCalled()
    })
  })

  describe('while something else changes it', () => {
    const NONE = { recorded: [], patientReported: { allergies: null, updatedAt: null } }
    let printSpy: ReturnType<typeof vi.spyOn>
    let answer: (value: unknown) => void
    beforeEach(() => {
      staff.permissions = [...READ_WRITE, 'ehr.note.read']
      setLists([prescription({ status: 'active', rowVersion: 3 })], [])
      printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})
      api.allergies.mockImplementation(() => new Promise(done => { answer = done }))
    })

    it('a paper waits for every change on its way: one that is refused doesn’t print it before the other is answered', async () => {
      const ends: Array<{ done: (value: unknown) => void; fail: (reason: unknown) => void }> = []
      api.updateRecord.mockImplementation(() => new Promise((done, fail) => { ends.push({ done, fail }) }))
      await openOrder('pharmacy', RX)
      await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
      change('Reason for change', 'Prescribed in error')
      fireEvent.submit(field('Reason for change').closest('form')!)
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel order' }))
      await waitFor(() => expect(ends).toHaveLength(1))
      fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
      change('Reason for change', 'Waiting for results')
      fireEvent.submit(field('Reason for change').closest('form')!)
      await waitFor(() => expect(ends).toHaveLength(2))
      await act(async () => { ends[1]!.fail(new HidApiError(403, 'Forbidden', { code: 'PERMISSION_DENIED' })) })
      await act(async () => { answer(NONE) })
      expect(printSpy).not.toHaveBeenCalled()
      setLists([prescription({ status: 'cancelled', rowVersion: 4 })], [])
      await act(async () => { ends[0]!.done(prescription({ status: 'cancelled', rowVersion: 4 })) })
      expect(await screen.findByText('Not printed: the prescription is no longer active.')).toBeTruthy()
      expect(printSpy).not.toHaveBeenCalled()
    })

    it('a paper isn’t printed, now or at the next press, once its visit is cancelled on the visit’s own page', async () => {
      await openOrder('pharmacy', RX)
      await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
      act(() => { medicineMayHaveChanged([RX], { on: ENCOUNTER_ID }) })
      const said = 'Not printed: the prescription may have changed. Open it again, then print.'
      expect(screen.getByText(said)).toBeTruthy()
      await act(async () => { answer(NONE) })
      await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
      await act(async () => { answer(NONE) })
      expect(screen.getByText(said)).toBeTruthy()
      expect(printSpy).not.toHaveBeenCalled()
    })
  })

  it('leaves the prescriber’s name for handwriting when a colleague wrote the prescription', async () => {
    staff.permissions = [...READ_WRITE]
    staff.signedIn = SIGNED_IN
    setLists([prescription({ status: 'active', rowVersion: 3, createdBy: COLLEAGUE.accountId, createdByMembershipId: COLLEAGUE.membershipId })], [])
    let printed = ''
    vi.spyOn(window, 'print').mockImplementation(() => { printed = document.querySelector('[data-clinical-print="prescription"]')?.textContent ?? '' })
    await openOrder('pharmacy', RX)
    await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
    expect(printed).toContain('Amoxicillin 500 mg')
    expect(printed).not.toContain('Demo Clinician')
    expect(document.querySelector('[data-clinical-print] .hid-clinical-paper-sign .hid-clinical-paper-line')?.textContent).toBe('')
  })

  it.each(['draft', 'on_hold', 'completed', 'cancelled', 'entered_in_error'])('offers no print for a prescription that is %s', async status => {
    staff.permissions = [...READ_WRITE]
    setLists([prescription({ status, rowVersion: 3 })], [])
    await openOrder('pharmacy', RX)
    expect(screen.queryByRole('button', { name: 'Print prescription' })).toBeNull()
  })

  it('says when no result is released, and today’s refusals', async () => {
    staff.permissions = [...READ_WRITE, 'lab.result.released.read']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    api.labReleasedResultsForOrder.mockResolvedValueOnce({ workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID,
      acceptedAt: '2026-10-30T10:00:00.000Z', test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, results: [] })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
    expect(await screen.findByText('No result released yet.')).toBeTruthy()
    api.labReleasedResultsForOrder.mockRejectedValueOnce(new HidApiError(404, 'Not found', { code: 'LAB_WORK_ITEM_NOT_FOUND' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
    expect((await screen.findByRole('alert')).textContent).toBe('The laboratory hasn’t accepted this request here yet, or your access to this patient doesn’t cover it.')
    expect(document.body.textContent).not.toContain('work item')
    api.labReleasedResultsForOrder.mockRejectedValueOnce(new HidApiError(403, 'Forbidden', { code: 'LAB_ACCESS_DENIED' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('You can’t see this request’s lab results here.'))
    expect(document.body.textContent).not.toContain('LAB_ACCESS_DENIED')
  })

  it('offers no released results for a draft', async () => {
    staff.permissions = [...READ_WRITE, 'lab.result.released.read']
    await openOrder('laboratory', LAB)
    expect(screen.queryByRole('button', { name: 'View released results' })).toBeNull()
  })
})

describe('Sending to another facility, and what it reported', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
  })

  it('finds Demo Pharmacy through today’s destination search and sends the prescription there', async () => {
    setLists([prescription({ orderRoute: null })], [], { crossFacilityOrders: true })
    routes.send.mockResolvedValue({})
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to a pharmacy' }))
    expect(routes.attestation).toHaveBeenCalledWith(FACILITY_ID, 'prescription')
    change('Search for the pharmacy', 'De')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(screen.getByText('Type 3 to 80 letters of the facility’s name.')).toBeTruthy()
    expect(routes.destinations).not.toHaveBeenCalled()
    change('Search for the pharmacy', 'Demo Pharmacy')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByText('1 pharmacy found.')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Demo Pharmacy · Demo Health Ltd · Registered office: 1 Example Street, Lagos' }))
    expect(screen.getByText('If this is a controlled medicine, Demo Pharmacy may ask the patient for a paper prescription.')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: `I confirm that Patient One agreed that ${FACILITY_NAME} sends this prescription to Demo Pharmacy.` }))
    setLists([prescription({ status: 'active', rowVersion: 2, orderRoute: route({ kind: 'prescription', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } }) })], [], { crossFacilityOrders: true })
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    expect(await screen.findByText('Prescription sent to Demo Pharmacy. It waits there until Demo Pharmacy accepts it, and Patient One is told in the Health ID app.')).toBeTruthy()
    expect(routes.send).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescription', RX,
      { expectedRowVersion: 1, receivingFacilityId: PHARMACY_ID, attestationTextVersion: 'order-route-prescription-attestation-v1' }, expect.any(String))
    expect(await screen.findByRole('heading', { level: 2, name: 'Sent to a pharmacy' })).toBeTruthy()
    expect(screen.getByText(/^Sent to Demo Pharmacy: waiting for it to accept, until/)).toBeTruthy()
  })

  it('keeps a refused send in its form, in today’s words', async () => {
    setLists([prescription({ orderRoute: null })], [], { crossFacilityOrders: true })
    routes.send.mockRejectedValue(new HidApiError(409, 'No app', { code: 'ORDER_ROUTE_PATIENT_APP_REQUIRED' }))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to a pharmacy' }))
    change('Search for the pharmacy', 'Demo Pharmacy')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('radio', { name: /^Demo Pharmacy/ }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm that Patient One agreed/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Patient One has no active Health ID account, so Health ID can’t tell them where the order went. Give them a paper prescription instead.')
  })

  it('offers no send without the send permission', async () => {
    setLists([prescription({ orderRoute: null })], [], { crossFacilityOrders: true })
    staff.permissions = [...READ_WRITE]
    await openOrder('pharmacy', RX)
    expect(screen.queryByRole('button', { name: 'Send to a pharmacy' })).toBeNull()
  })

  it('offers no send while Health ID has orders between facilities off', async () => {
    setLists([prescription({ orderRoute: null })], [], { crossFacilityOrders: false })
    await openOrder('pharmacy', RX)
    expect(screen.queryByRole('button', { name: 'Send to a pharmacy' })).toBeNull()
  })

  it('offers no send for an order whose routes the EHR did not send', async () => {
    setLists([prescription()], [], { crossFacilityOrders: true })
    await openOrder('pharmacy', RX)
    expect(screen.getByRole('button', { name: 'Activate' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send to a pharmacy' })).toBeNull()
  })

  it('offers no send on today’s main backend', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'main-v1')
    setLists([prescription({ orderRoute: null })], [], { crossFacilityOrders: true })
    await openOrder('pharmacy', RX)
    expect(screen.queryByRole('button', { name: 'Send to a pharmacy' })).toBeNull()
    expect(routes.attestation).not.toHaveBeenCalled()
  })

  it('withdraws a request still waiting, with a reason, and says the patient is told', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route() })], { crossFacilityOrders: true })
    routes.withdraw.mockResolvedValue({ route: route({ effectiveState: 'withdrawn' }) })
    await openOrder('laboratory', LAB)
    expect(screen.getByRole('heading', { level: 2, name: 'Sent to another laboratory' })).toBeTruthy()
    expect(screen.getByText('Ref 9C1B2D3E')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(await screen.findByText('Choose why it is being withdrawn.')).toBeTruthy()
    fireEvent.change(field('Withdraw it from Demo Laboratory'), { target: { value: 'patient_request' } })
    setLists([], [labRequest({ status: 'active', rowVersion: 3, orderRoute: route({ effectiveState: 'withdrawn', endedKind: null, resendAllowed: true }) })], { crossFacilityOrders: true })
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(await screen.findByText('Withdrawn from Demo Laboratory. Patient One is told in the Health ID app.')).toBeTruthy()
    expect(routes.withdraw).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab_request', LAB, expect.objectContaining({ id: ROUTE, version: 1 }), 'patient_request')
    expect(await screen.findByText('Withdrawn.')).toBeTruthy()
    // Only the page's own re-check before its first read: the withdrawal makes none, as today.
    expect(api.lookupPatient).toHaveBeenCalledTimes(1)
  })

  it('withdraws under read-only access too, as today', async () => {
    api.consentStatus.mockResolvedValue({ writeAllowed: false })
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route() })], { crossFacilityOrders: true })
    await openOrder('laboratory', LAB)
    expect(await screen.findByText(READ_ONLY)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Put on hold' })).toBeNull()
  })

  it('shows the wrong-patient report under the order, in today’s words', async () => {
    setLists([], [labRequest({ status: 'completed', rowVersion: 4, orderRoute: route({ effectiveState: 'completed', acceptedAt: '2026-10-21T10:00:00.000Z',
      completedAt: '2026-10-22T10:00:00.000Z', endedAt: '2026-10-23T10:00:00.000Z', endedKind: 'wrong_patient' }) })], { crossFacilityOrders: true, wrongPatientReports: true })
    await openOrder('laboratory', LAB)
    expect(screen.getByText('Demo Laboratory reports that the results it released belong to someone else, and has ended it. Do not use them.')).toBeTruthy()
    expect(screen.getByText('This order can’t be sent again. Write a new lab request if Patient One still needs it.')).toBeTruthy()
    expect(screen.getByText(/^Do not use any result from Demo Laboratory on this order/)).toBeTruthy()
  })

  it('asks the clinician to have an order accepted for the wrong person ended there first, before marking it entered in error, as today', async () => {
    // Today's item 3 (C1) warning (staff/routes/__tests__/LabRequestRoute.test.tsx:232-248): the ordering side has no
    // "This isn't the order's patient"; its correction is Mark entered in error, and Demo Laboratory ends the order there.
    setLists([], [labRequest({ status: 'active', rowVersion: 5, orderRoute: route({ effectiveState: 'accepted', acceptedAt: '2026-10-21T10:00:00.000Z' }) })],
      { crossFacilityOrders: true, wrongPatientReports: true })
    api.updateRecord.mockResolvedValue(labRequest({ status: 'entered_in_error', rowVersion: 6 }))
    await openOrder('laboratory', LAB)
    expect(screen.queryByRole('button', { name: /isn’t the order’s patient/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mark entered in error' }))
    expect(screen.queryByText(/New status/)).toBeNull()
    expect(statusSubmit('Mark entered in error')).toBeTruthy()
    expect(screen.getByText('Changing it withdraws it from Demo Laboratory, or cancels it there if Demo Laboratory has accepted it; a cancelled '
      + 'order can’t be resumed there. If Demo Laboratory accepted it for someone who was not Patient One, ask Demo Laboratory to end it from '
      + 'its work list first: once you change this order, Demo Laboratory can no longer withdraw a result or dispensing it sent back.')).toBeTruthy()
    change('Reason for change', 'Ordered for the wrong patient')
    fireEvent.submit(field('Reason for change').closest('form')!)
    await waitFor(() => expect(api.updateRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', LAB,
      { expectedRowVersion: 5, changeReason: 'Ordered for the wrong patient', status: 'entered_in_error' }))
  })

  it('keeps the earlier change warning while the backend has no wrong-patient report (D15), as today', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 5, orderRoute: route({ effectiveState: 'accepted', acceptedAt: '2026-10-21T10:00:00.000Z' }) })],
      { crossFacilityOrders: true })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'Mark entered in error' }))
    expect(screen.getByText('Changing it withdraws it from Demo Laboratory, or cancels it there if Demo Laboratory has accepted it; a cancelled '
      + 'order can’t be resumed there.')).toBeTruthy()
    expect(screen.queryByText(/end it from its work list/)).toBeNull()
  })

  it('shows a late report after the order came back', async () => {
    setLists([prescription({ status: 'active', rowVersion: 4, orderRoute: route({ kind: 'prescription', effectiveState: 'completed', acceptedAt: '2026-10-21T10:00:00.000Z',
      completedAt: '2026-10-22T10:00:00.000Z', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true },
      wrongPatient: { reportedAt: '2026-10-25T10:00:00.000Z', late: true }, correctableUntil: null }) })], [], { crossFacilityOrders: true, lateCorrection: true })
    await openOrder('pharmacy', RX)
    expect(screen.getByText('Demo Pharmacy reports that it dispensed this to someone who was not Patient One, and has reversed it.')).toBeTruthy()
    expect(screen.getByText(/^This was reported 3 days after it came back\. Anything you recorded from it/)).toBeTruthy()
    expect(screen.getByText(/^Demo Pharmacy reports that Patient One did not receive this medicine from it/)).toBeTruthy()
  })

  it('says what to do about a dispensing that was not the patient’s, until the late correction’s date', async () => {
    setLists([prescription({ status: 'active', rowVersion: 4, orderRoute: route({ kind: 'prescription', effectiveState: 'completed', acceptedAt: '2026-10-21T10:00:00.000Z',
      completedAt: '2026-10-22T10:00:00.000Z', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true },
      correctableUntil: '2027-04-19T10:00:00.000Z' }) })], [], { crossFacilityOrders: true, lateCorrection: true })
    await openOrder('pharmacy', RX)
    expect(screen.getByText(/^If Patient One did not receive this medicine from Demo Pharmacy, and no one collected it for them, phone Demo Pharmacy and give it the reference 9C1B2D3E: it can reverse the dispensing until 19 Apr 2027, 11:00\.$/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    expect(screen.getByText(/^Changing it withdraws it from Demo Pharmacy, or cancels it there if Demo Pharmacy has accepted it/)).toBeTruthy()
  })

  it('says why the receiving facility couldn’t complete it', async () => {
    setLists([prescription({ status: 'active', rowVersion: 4, orderRoute: route({ kind: 'prescription', effectiveState: 'cancelled', acceptedAt: '2026-10-21T10:00:00.000Z',
      endedAt: '2026-10-22T10:00:00.000Z', endedKind: 'receiving_unable', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true },
      notCompleted: { reason: 'controlled_requirements', sampleTaken: null, resultRecorded: null } }) })], [], { crossFacilityOrders: true })
    await openOrder('pharmacy', RX)
    expect(screen.getByText('Demo Pharmacy says it needs a signed or paper prescription for this controlled medicine. Give Patient One a signed paper prescription, or write a new prescription and send it to another pharmacy.')).toBeTruthy()
    expect(screen.getByText(/^Accepted by Demo Pharmacy on .*; ended on .*: Demo Pharmacy couldn’t complete it\.$/)).toBeTruthy()
  })

  it('keeps a lab request the laboratory couldn’t complete open here, as today: still active, its changes offered with today’s warning, and no Send', async () => {
    // Today's D18 row (staff/routes/__tests__/LabRequestRoute.test.tsx:390-401): the request stays as it was in the EHR;
    // only the route ended. Demo Laboratory is fictional.
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send', 'lab.work-item.accept', 'lab.result.released.read']
    setLists([], [labRequest({ status: 'active', rowVersion: 5, orderRoute: route({ effectiveState: 'cancelled', version: 4,
      acceptedAt: '2026-10-21T10:00:00.000Z', endedAt: '2026-10-23T10:00:00.000Z', endedKind: 'receiving_unable',
      notCompleted: { reason: 'supplies_unavailable', sampleTaken: true, resultRecorded: true } }) })], { crossFacilityOrders: true })
    await openOrder('laboratory', LAB)
    expect(screen.getByText('Demo Laboratory says it has run out of what this test needs. Write a new lab request if Patient One still '
      + 'needs it. A sample was taken there: phone Demo Laboratory if it could be sent to another laboratory. A result was recorded '
      + 'there but not released: phone Demo Laboratory if you need to know more.')).toBeTruthy()
    // Open: today's changes for a routed active request (ROUTED_LAB_CHOICES), never this facility's Send to Lab or results.
    for (const name of ['Put on hold', 'Complete', 'Cancel order', 'Mark entered in error']) expect(screen.getByRole('button', { name })).toBeTruthy()
    for (const name of ['Send to Lab', 'View released results', 'Send to another laboratory']) expect(screen.queryByRole('button', { name })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    expect(screen.getByText('Demo Laboratory has already ended this order there, so changing it here changes nothing at Demo Laboratory.')).toBeTruthy()
  })

  it('offers Send to another laboratory again on a request the laboratory couldn’t complete, only when the EHR allows it', async () => {
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [labRequest({ status: 'active', rowVersion: 5, orderRoute: route({ effectiveState: 'cancelled', version: 4,
      acceptedAt: '2026-10-21T10:00:00.000Z', endedAt: '2026-10-23T10:00:00.000Z', endedKind: 'receiving_unable', resendAllowed: true }) })],
    { crossFacilityOrders: true })
    await openOrder('laboratory', LAB)
    expect(screen.getByText('Write a new lab request if Patient One still needs it.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send to another laboratory' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Put on hold' })).toBeTruthy()
  })

  it('keeps a lab request the laboratory couldn’t complete in this consultation’s orders, still active, saying it ended there', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 5, orderRoute: route({ effectiveState: 'cancelled', version: 4,
      acceptedAt: '2026-10-21T10:00:00.000Z', endedAt: '2026-10-23T10:00:00.000Z', endedKind: 'receiving_unable',
      notCompleted: { reason: 'supplies_unavailable', sampleTaken: true, resultRecorded: true } }) })], { crossFacilityOrders: true })
    open(ENCOUNTER_ID)
    const list = await screen.findByRole('list', { name: 'Orders from this consultation' })
    const row = within(list).getByRole('link', { name: 'Laboratory · Haemoglobin' }).closest('li')!
    // Still active, which a lab request says as "Ordered" (QA of 1 Dec, item 5).
    expect(within(row).getByText('Ordered')).toBeTruthy()
    expect(within(row).getByText(/^Accepted by Demo Laboratory on .+; ended on .+: Demo Laboratory couldn’t complete it\.$/)).toBeTruthy()
  })

  it('reads what came back only when asked', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route({ effectiveState: 'completed', acceptedAt: '2026-10-21T10:00:00.000Z', completedAt: '2026-10-22T10:00:00.000Z' }) })], { crossFacilityOrders: true })
    routes.routes.mockResolvedValue({ items: [{ ...route({ effectiveState: 'completed', acceptedAt: '2026-10-21T10:00:00.000Z' }),
      attestation: { textVersion: 'v1', attestedByName: 'Demo Clinician', attestedAt: '2026-10-20T10:00:00.000Z', receivingFacilityName: 'Demo Laboratory' }, events: [],
      results: [{ resultId: 'res-1', resultVersion: 1, kind: 'released', test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, resultType: 'numeric',
        numericValue: 9.8, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low', revisionKind: 'original', correctionReason: null, occurredAt: '2026-10-22T10:00:00.000Z' }] }] })
    await openOrder('laboratory', LAB)
    expect(routes.routes).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Show details and results' }))
    expect(await screen.findByText(/^Haemoglobin: Released by Demo Laboratory on .*: 9\.8 g\/dL, flagged low, reference 12\.0-15\.5$/)).toBeTruthy()
    expect(routes.routes).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab_request', LAB)
    expect(screen.getByRole('button', { name: 'Hide details' }).getAttribute('aria-expanded')).toBe('true')
  })

  describe('a text result typed one value per line', () => {
    const counted = 'Haemoglobin 12.1 g/dL\nWBC 6.2 x10^9/L'
    const attestation = { textVersion: 'v1', attestedByName: 'Demo Clinician', attestedAt: '2026-10-20T10:00:00.000Z', receivingFacilityName: 'Demo Laboratory' }
    const textResult = { resultId: 'res-1', resultVersion: 1, kind: 'released', test: { codeSystem: 'LOINC', code: '58410-2', name: 'Full blood count' },
      resultType: 'text', numericValue: null, textValue: counted, unit: null, referenceRange: null, abnormalFlag: 'normal', revisionKind: 'original',
      correctionReason: null, occurredAt: '2026-10-22T10:00:00.000Z' }

    it('comes back one line per break', async () => {
      const done = { effectiveState: 'completed', acceptedAt: '2026-10-21T10:00:00.000Z', completedAt: '2026-10-22T10:00:00.000Z' }
      setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route(done) })], { crossFacilityOrders: true })
      routes.routes.mockResolvedValue({ items: [{ ...route(done), attestation, events: [], results: [textResult] }] })
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: 'Show details and results' }))
      const line = await screen.findByText(text => text.startsWith('Full blood count: Released by Demo Laboratory on ') && text.endsWith(`: ${counted}`),
        { normalizer: text => text })
      expect(line.tagName).toBe('LI')
      expect(line.closest('ul')!.className).toMatch(/\bwhitespace-pre-line\b/)
    })

    it('shows a withdrawn one, when asked for, one line per break', async () => {
      const ended = { effectiveState: 'completed', acceptedAt: '2026-10-21T10:00:00.000Z', completedAt: '2026-10-22T10:00:00.000Z',
        endedAt: '2026-10-23T10:00:00.000Z', endedKind: 'wrong_patient' }
      setLists([], [labRequest({ status: 'completed', rowVersion: 4, orderRoute: route(ended) })], { crossFacilityOrders: true, wrongPatientReports: true })
      routes.routes.mockResolvedValue({ items: [{ ...route(ended), attestation, events: [], results: [textResult,
        { ...textResult, kind: 'entered_in_error', resultType: null, textValue: null, abnormalFlag: null, revisionKind: null, occurredAt: '2026-10-23T10:00:00.000Z' }] }] })
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: 'Show details and results' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Show the withdrawn value' }))
      const value = screen.getByText(text => text.endsWith(`: ${counted}`), { normalizer: text => text })
      expect(value.tagName).toBe('SPAN')
      expect(value.className).toMatch(/\bwhitespace-pre-line\b/)
      expect(value.textContent).toMatch(/^ Withdrawn\. Do not use it\. Released by Demo Laboratory on /)
    })
  })
})

/**
 * Today's list says, under each order's row, where an order sent to another facility is and what became of it (the
 * OrderRoutePanel's heading and status, Clinical.tsx:1889-1893, OrderRoutes.tsx:384-387), so a clinician sees an order
 * refused, ended unfinished or reported for the wrong person without opening it. Read from the list's own answer.
 */
describe('Where each order stands, under its row in the orders list', () => {
  const ACCEPTED_AT = '2026-10-21T10:00:00.000Z'
  const ENDED_AT = '2026-10-22T10:00:00.000Z'
  /** The line for a route state this website does not know: where it went, and to check with it. */
  const UNKNOWN_STATE = 'Sent to Demo Laboratory. This page can’t show what became of it: contact Demo Laboratory to check.'

  beforeEach(() => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
  })

  async function rowOf(name: string) {
    open(ENCOUNTER_ID)
    const list = await screen.findByRole('list', { name: 'Orders from this consultation' })
    const link = within(list).getByRole('link', { name })
    return { link, row: link.closest('li')! }
  }

  it('says where a lab request sent to another laboratory waits, and the row’s link is described by it', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route() })], { crossFacilityOrders: true })
    const { link, row } = await rowOf('Laboratory · Haemoglobin')
    expect(within(row).getByText('Sent to another laboratory')).toBeTruthy()
    const status = within(row).getByText(/^Sent to Demo Laboratory: waiting for it to accept, until .+\.$/)
    expect(status.className).toBe('hid-ehr-clinical-orders-route-status hid-ehr-clinical-orders-tone-info')
    // The order's own status stays beside it, in words: an active lab request is "Ordered" (QA of 1 Dec, item 5).
    expect(within(row).getByText('Ordered')).toBeTruthy()
    const described = document.getElementById(link.getAttribute('aria-describedby') ?? '')
    expect(described?.textContent).toBe(`Sent to another laboratory${status.textContent}`)
    // No code in the row: not the reference, not a stored state.
    expect(row.textContent).not.toContain('9C1B2D3E')
    expect(row.textContent).not.toMatch(/Ref |lab_request|receiving_unable|effectiveState/)
    // From the list's answer: no route is read for it.
    expect(routes.routes).not.toHaveBeenCalled()
  })

  it.each([
    ['accepted', { effectiveState: 'accepted', acceptedAt: ACCEPTED_AT }, /^Accepted by Demo Laboratory on .+\.$/, 'positive'],
    ['refused', { effectiveState: 'declined', declineReason: 'test_not_offered', resendAllowed: true }, /^Declined by Demo Laboratory: This test isn’t offered\. Send it elsewhere\.$/, 'caution'],
    ['can’t complete', { effectiveState: 'cancelled', acceptedAt: ACCEPTED_AT, endedAt: ENDED_AT, endedKind: 'receiving_unable',
      notCompleted: { reason: 'sample_unusable', sampleTaken: true, resultRecorded: false } },
    /^Accepted by Demo Laboratory on .+; ended on .+: Demo Laboratory couldn’t complete it\.$/, 'caution'],
    ['results back', { effectiveState: 'completed', acceptedAt: ACCEPTED_AT, completedAt: ENDED_AT }, /^Results released by Demo Laboratory on .+\.$/, 'positive'],
    ['the wrong patient', { effectiveState: 'completed', acceptedAt: ACCEPTED_AT, completedAt: ENDED_AT, endedAt: ENDED_AT, endedKind: 'wrong_patient' },
      /^Demo Laboratory reports that the results it released belong to someone else, and has ended it\. Do not use them\.$/, 'caution'],
    ['withdrawn by the patient', { effectiveState: 'withdrawn', endedAt: ENDED_AT, endedKind: 'patient' }, /^Patient One stopped it in the Health ID app\.$/, 'neutral'],
    ['not accepted in time', { effectiveState: 'expired', resendAllowed: true }, /^Not accepted by Demo Laboratory within 7 days\. Send it elsewhere\.$/, 'caution'],
    ['accepted with nothing back in time', { effectiveState: 'expired', acceptedAt: ACCEPTED_AT },
      /^Accepted by Demo Laboratory on .+; nothing came back within 30 days\.$/, 'caution'],
  ])('says a lab request %s, in today’s words and tone', async (_name, state, words, tone) => {
    setLists([], [labRequest({ status: 'active', rowVersion: 3, orderRoute: route(state) })], { crossFacilityOrders: true })
    const { row } = await rowOf('Laboratory · Haemoglobin')
    expect(within(row).getByText('Sent to another laboratory')).toBeTruthy()
    expect(within(row).getByText(words).className).toBe(`hid-ehr-clinical-orders-route-status hid-ehr-clinical-orders-tone-${tone}`)
  })

  it('says where a prescription sent to a pharmacy is: dispensed there', async () => {
    setLists([prescription({ status: 'active', rowVersion: 4, orderRoute: route({ kind: 'prescription', effectiveState: 'completed', acceptedAt: ACCEPTED_AT,
      completedAt: ENDED_AT, receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } }) })], [], { crossFacilityOrders: true })
    const { row } = await rowOf('Pharmacy · Amoxicillin')
    expect(within(row).getByText('Sent to a pharmacy')).toBeTruthy()
    expect(within(row).getByText(/^Dispensed by Demo Pharmacy on .+\. Open the order to see if it was taken back\.$/)).toBeTruthy()
  })

  it('parity row 5: shows classic’s detail line and when each order was recorded (Clinical.tsx recordDetail, :1818-1852)', async () => {
    setLists([prescription()], [labRequest()])
    const { row: rx } = await rowOf('Pharmacy · Amoxicillin')
    expect(within(rx).getByText('Twice daily')).toBeTruthy()
    expect(within(rx).getByText(`Recorded: ${formatWhen('2026-10-30T09:00:00.000Z')}`)).toBeTruthy()
    const lab = screen.getByRole('link', { name: 'Laboratory · Haemoglobin' }).closest('li')!
    // Classic's test code, then the priority (Clinical.tsx:428): a test's code is clinical, not a code the house rule
    // keeps off facility screens.
    expect(within(lab as HTMLElement).getByText('718-7 · Routine')).toBeTruthy()
    expect(within(lab as HTMLElement).getByText(`Recorded: ${formatWhen('2026-10-30T09:05:00.000Z')}`)).toBeTruthy()
  })

  it('parity row 5: says under the row why the receiving facility couldn’t complete it, and its wrong-patient report (OrderRoutes.tsx:388-393)', async () => {
    setLists([prescription({ status: 'active', rowVersion: 4, orderRoute: route({ kind: 'prescription', effectiveState: 'cancelled', acceptedAt: ACCEPTED_AT,
      endedAt: ENDED_AT, endedKind: 'receiving_unable', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true },
      notCompleted: { reason: 'controlled_requirements', sampleTaken: null, resultRecorded: null } }) })],
    [labRequest({ status: 'active', rowVersion: 3, orderRoute: route({ effectiveState: 'completed', acceptedAt: ACCEPTED_AT, completedAt: ENDED_AT,
      endedAt: ENDED_AT, endedKind: 'wrong_patient' }) })], { crossFacilityOrders: true })
    const { row } = await rowOf('Pharmacy · Amoxicillin')
    expect(within(row).getByText('Demo Pharmacy says it needs a signed or paper prescription for this controlled medicine. Give Patient One a signed paper prescription, or write a new prescription and send it to another pharmacy.')).toBeTruthy()
    const lab = screen.getByRole('link', { name: 'Laboratory · Haemoglobin' }).closest('li') as HTMLElement
    expect(lab.querySelector('.hid-ehr-clinical-orders-danger')?.textContent).toBeTruthy()
    // From the list's answer: no route is read for either.
    expect(routes.routes).not.toHaveBeenCalled()
  })

  it('says nothing more for an order never sent elsewhere, one whose route the EHR did not send, or a malformed route', async () => {
    setLists([prescription({ orderRoute: null })], [labRequest({ orderRoute: { id: ROUTE, effectiveState: 'sent' } }),
      labRequest({ id: 'c0000000-0000-4000-8000-000000000002', testDisplay: 'Blood glucose' })], { crossFacilityOrders: true })
    const { link, row } = await rowOf('Pharmacy · Amoxicillin')
    expect(link.getAttribute('aria-describedby')).toBeNull()
    expect(row.querySelector('.hid-ehr-clinical-orders-row-route')).toBeNull()
    for (const name of ['Laboratory · Haemoglobin', 'Laboratory · Blood glucose']) {
      const lab = screen.getByRole('link', { name })
      expect(lab.getAttribute('aria-describedby')).toBeNull()
      expect(lab.closest('li')!.querySelector('.hid-ehr-clinical-orders-row-route')).toBeNull()
    }
    expect(screen.queryByText(/^Sent to /)).toBeNull()
  })

  it('says nothing of routes on today’s main backend, as today’s list (novu only)', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'main-v1')
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route({ effectiveState: 'declined', declineReason: 'test_not_offered' }) })], { crossFacilityOrders: true })
    const { link, row } = await rowOf('Laboratory · Haemoglobin')
    expect(within(row).queryByText('Sent to another laboratory')).toBeNull()
    expect(screen.queryByText(/^Declined by /)).toBeNull()
    expect(link.getAttribute('aria-describedby')).toBeNull()
  })

  it('says where it went for a state this website does not know, and to check with it: no stored state on the row', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route({ effectiveState: 'paused_there' }) })], { crossFacilityOrders: true })
    const { row } = await rowOf('Laboratory · Haemoglobin')
    expect(within(row).getByText(UNKNOWN_STATE).className).toBe('hid-ehr-clinical-orders-route-status hid-ehr-clinical-orders-tone-neutral')
    expect(row.textContent).not.toMatch(/paused/)
  })

  it('names the other facility in words when the EHR sent no name, for a state this website does not know', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route({ effectiveState: 'paused_there',
      receivingFacility: { id: LABORATORY_ID, name: null, available: true } }) })], { crossFacilityOrders: true })
    const { row } = await rowOf('Laboratory · Haemoglobin')
    expect(within(row).getByText('Sent to the other facility. This page can’t show what became of it: contact the other facility to check.')).toBeTruthy()
    expect(row.textContent).not.toMatch(/null|undefined|paused/)
  })

  it('says the same for a state this website does not know on the order’s page, beside Send to Lab', async () => {
    // Not a bare "Sent to Demo Laboratory.": the page also offers Send to Lab, so it must not read as still on its way there.
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route({ effectiveState: 'superseded' }) })], { crossFacilityOrders: true })
    await openOrder('laboratory', LAB)
    expect(screen.getByRole('heading', { level: 2, name: 'Sent to another laboratory' })).toBeTruthy()
    expect(screen.getByText(UNKNOWN_STATE).className).toBe('hid-ehr-clinical-orders-route-status hid-ehr-clinical-orders-tone-neutral')
    expect(screen.queryByText('Sent to Demo Laboratory.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Send to Lab' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/superseded/)
  })

  it('says the same for an earlier route in a state this website does not know, in the order’s details', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route({ effectiveState: 'declined', declineReason: 'test_not_offered' }) })], { crossFacilityOrders: true })
    const attestation = { textVersion: 'v1', attestedByName: 'Demo Clinician', attestedAt: '2026-10-20T10:00:00.000Z', receivingFacilityName: 'Demo Laboratory' }
    routes.routes.mockResolvedValue({ items: [
      { ...route({ effectiveState: 'declined', declineReason: 'test_not_offered' }), attestation, events: [], results: [] },
      { ...route({ id: 'd0000000-0000-4000-8000-000000000002', effectiveState: 'paused_there' }), attestation, events: [], results: [] },
    ] })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'Show details and results' }))
    expect(await screen.findByText(`Earlier: ${UNKNOWN_STATE}`)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/paused/)
  })

  describe('a prescription dispensed there, on the order’s page', () => {
    const done = { kind: 'prescription', effectiveState: 'completed', acceptedAt: ACCEPTED_AT, completedAt: ENDED_AT,
      receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } } as const
    const view = (...kinds: string[]) => ({ ...route(done), events: [], attestation: { textVersion: 'v1', attestedByName: 'Demo Clinician', attestedAt: ACCEPTED_AT, receivingFacilityName: 'Demo Pharmacy' },
      dispensings: kinds.map(kind => ({ dispensingId: 'd1', kind, medication: { codeSystem: null, code: null, display: null }, quantityDispensed: null, quantityUnit: null, occurredAt: ENDED_AT })) })
    const status = () => document.querySelector('.hid-ehr-clinical-orders-route-status')!
    const show = async () => {
      setLists([prescription({ status: 'active', rowVersion: 4, orderRoute: route(done) })], [], { crossFacilityOrders: true })
      await openOrder('pharmacy', RX)
    }
    it.each([
      ['dispensed', ['dispensed'], /^Dispensed by Demo Pharmacy on [^.]+\.$/, 'positive'],
      ['taken back', ['dispensed', 'reversed'], /^Demo Pharmacy took this back on .+\. The patient may not have this medicine: ask them, or contact Demo Pharmacy\.$/, 'caution'],
    ])('%s: checked at once, and read once also when the details are opened', async (_name, kinds, words, tone) => {
      const answer = deferred<{ items: unknown[] }>()
      routes.routes.mockReturnValue(answer.promise)
      await show()
      expect(status().textContent).toMatch(/^Dispensed by Demo Pharmacy on .+\. Checking if it was taken back…$/)
      await act(async () => { answer.answer({ items: [view(...kinds)] }) })
      expect(status().textContent).toMatch(words)
      expect(status().className).toBe(`hid-ehr-clinical-orders-route-status hid-ehr-clinical-orders-tone-${tone}`)
      fireEvent.click(screen.getByRole('button', { name: 'Show details and dispensing' }))
      expect(await screen.findByText(/^Dispensed by Demo Pharmacy: quantity not recorded on /)).toBeTruthy()
      expect(routes.routes).toHaveBeenCalledTimes(1)
    })
    it('opened more than a minute later: read again, so a dispensing taken back since is said', async () => {
      routes.routes.mockResolvedValueOnce({ items: [view('dispensed')] }).mockResolvedValue({ items: [view('dispensed', 'reversed')] })
      await show()
      await waitFor(() => expect(status().textContent).toMatch(/^Dispensed by Demo Pharmacy on [^.]+\.$/))
      const now = Date.now()
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
      try {
        fireEvent.click(screen.getByRole('button', { name: 'Show details and dispensing' }))
        await waitFor(() => expect(status().textContent).toMatch(/^Demo Pharmacy took this back on /))
        fireEvent.click(screen.getByRole('button', { name: 'Hide details' }))
        clock.mockReturnValue(now + 200_000)
        expect(status().textContent).toMatch(/^Demo Pharmacy took this back on /)
        expect(routes.routes).toHaveBeenCalledTimes(2)
      } finally { clock.mockRestore() }
    })
    it('not readable: says so, and opening the details reads them again', async () => {
      routes.routes.mockRejectedValueOnce(UNAVAILABLE()).mockResolvedValue({ items: [view('dispensed')] })
      await show()
      await waitFor(() => expect(status().textContent).toMatch(/^Dispensed by Demo Pharmacy on .+\. We couldn’t check if it was taken back: open the details, or contact Demo Pharmacy\.$/))
      fireEvent.click(screen.getByRole('button', { name: 'Show details and dispensing' }))
      await waitFor(() => expect(status().textContent).toMatch(/^Dispensed by Demo Pharmacy on [^.]+\.$/))
    })
  })

  it('asks nobody to send an order again that was cancelled, on its page and in its row', async () => {
    const cancelled = () => prescription({ status: 'cancelled', rowVersion: 5, orderRoute: route({ kind: 'prescription', effectiveState: 'withdrawn',
      endedKind: 'order_changed', endedAt: ENDED_AT, resendAllowed: true, receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } }) })
    setLists([cancelled()], [], { crossFacilityOrders: true })
    const { row } = await rowOf('Pharmacy · Amoxicillin')
    expect(within(row).getByText('Withdrawn because the order changed.')).toBeTruthy()
    cleanup()
    await openOrder('pharmacy', RX)
    expect(await screen.findByText('Withdrawn because the order changed.')).toBeTruthy()
  })

  it('draws the order page’s status line in the same tone as the row’s', async () => {
    setLists([], [labRequest({ status: 'active', rowVersion: 3, orderRoute: route({ effectiveState: 'declined', declineReason: 'test_not_offered', resendAllowed: true }) })], { crossFacilityOrders: true })
    await openOrder('laboratory', LAB)
    expect(screen.getByText('Declined by Demo Laboratory: This test isn’t offered. Send it elsewhere.').className)
      .toBe('hid-ehr-clinical-orders-route-status hid-ehr-clinical-orders-tone-caution')
  })
})

/** A promise the test answers itself, once the call it stands for has been made. */
function deferred<T>() {
  let answer: (value: T) => void = () => {}
  const promise = new Promise<T>(resolve => { answer = resolve })
  return { promise, answer }
}

const UNAVAILABLE = () => new HidApiError(503, 'EHR is unavailable.', { code: 'UNAVAILABLE' })

/** The lab request form filled with today's fields, and the handling chosen. */
async function labForm(handling: 'draft' | 'active' | 'route' = 'draft') {
  open(`${ENCOUNTER_ID}/orders/new/laboratory`)
  await screen.findByRole('button', { name: 'Create lab request' })
  if (handling === 'route') await waitFor(() => expect(Array.from((field('Request handling') as unknown as HTMLSelectElement).options).map(option => option.value)).toContain('route'))
  change('Test code system', 'LOINC')
  change('Test code', '718-7')
  change('Test display', 'Haemoglobin')
  if (handling !== 'draft') fireEvent.change(field('Request handling'), { target: { value: handling } })
}

/**
 * Today's page says what a create came to beside the list, whatever its re-read finds (Clinical.tsx createRecord, :1453-1505,
 * createAndSend :1637-1673). The blue create page carries it to the saved order's page: it must be said there too when
 * that page cannot read the order, or does not find it, or a clinician may create the order again.
 */
describe('blockers: what a create said is shown even when the saved order’s page cannot show the order', () => {
  async function savePrescription() {
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    const save = await screen.findByRole('button', { name: 'Save draft' })
    change('Medication', 'Amoxicillin')
    change('Dose quantity', '500')
    change('Dose unit', 'mg')
    change('Frequency', 'Twice daily')
    change('Instructions', 'After meals')
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
  }

  it('blocker: a saved prescription says it was saved when its page cannot be read, which reads the list afresh as today after a change', async () => {
    api.records.mockRejectedValue(UNAVAILABLE())
    await savePrescription()
    expect(await screen.findByText(`The change was saved, but the records could not be reloaded. ${SAID_UNAVAILABLE}`)).toBeTruthy()
    expect(await screen.findByText('Clinical record saved.')).toBeTruthy()
    expect(api.createRecord).toHaveBeenCalledTimes(1)
    expect(api.records).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: true })
    // The only cached read is the prescribe form's own, before the save (it learns whether the EHR takes the dispensing
    // details, hid-system 0125); the saved order's page reads afresh.
    const cached = api.records.mock.calls.flatMap((call, index) => call.length === 4 && call[3] === 'prescriptions' ? [api.records.mock.invocationCallOrder[index]!] : [])
    expect(cached.every(order => order < api.createRecord.mock.invocationCallOrder[0]!)).toBe(true)
  })

  it('blocker: a saved prescription says it was saved when its page does not find it', async () => {
    setLists([], [])
    await savePrescription()
    expect(await screen.findByRole('heading', { level: 1, name: 'Record not found' })).toBeTruthy()
    expect(await screen.findByText('Clinical record saved.')).toBeTruthy()
  })

  it('blocker: "Do not create it again" stays on the page when the saved active lab request is not found there', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [])
    // The server's words name the saved request; the HTTP client keeps them as `detail`, never shown.
    api.createRecord.mockRejectedValue(new HidApiError(409, `Lab request ${LAB} is saved and active in the EHR, but Lab refused it (LAB_TEST_UNKNOWN)`,
      { code: 'LAB_HANDOFF_REFUSED', detail: `Lab request ${LAB} is saved and active in the EHR, but Lab refused it (LAB_TEST_UNKNOWN)` }))
    await labForm('active')
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SEND_LAB(), 'Send lab request')
    expect(await screen.findByRole('heading', { level: 1, name: 'Record not found' })).toBeTruthy()
    expect(screen.getByText('Lab request saved and active in the EHR, but Lab refused it, so the Laboratory does not have it. '
      + 'Do not create it again: once that is resolved, use Send to Lab on the request.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('LAB_TEST_UNKNOWN')
  })

  it('blocker: an active lab request Lab did not accept says so when its page cannot be read', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    api.createRecord.mockResolvedValue({ ...labRequest({ status: 'active' }), labHandoff: { state: 'failed', status: 409, code: 'LAB_TEST_UNKNOWN' } })
    await labForm('active')
    api.records.mockRejectedValue(UNAVAILABLE())
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SEND_LAB(), 'Send lab request')
    expect(await screen.findByText('Lab request created in the EHR: its status is saved, but Lab refused it. Once that is resolved, '
      + 'use Send to Lab on the request. The list could not be reloaded; refresh it to see the request.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('LAB_TEST_UNKNOWN')
    // One read, said once: today's labWarning replaces loadRecords' own sentence (Clinical.tsx:1437, :1447-1448).
    expect(screen.queryByText(`The change was saved, but the records could not be reloaded. ${SAID_UNAVAILABLE}`)).toBeNull()
  })

  it('blocker: a lab request saved but not sent to another laboratory says so when its page cannot be read', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [labRequest()], { crossFacilityOrders: true })
    api.createRecord.mockResolvedValue(labRequest())
    routes.send.mockRejectedValue(new HidApiError(409, 'Not eligible', { code: 'ORDER_ROUTE_DESTINATION_INELIGIBLE' }))
    await labForm('route')
    change('Search for the laboratory', 'Demo')
    fireEvent.keyDown(field('Search for the laboratory'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('radio', { name: /^Demo Laboratory/ }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm that Patient One agreed/ }))
    api.records.mockRejectedValue(UNAVAILABLE())
    fireEvent.click(screen.getByRole('button', { name: 'Create and send to Demo Laboratory' }))
    await confirmPatient(`Send this lab request (Haemoglobin) for ${PATIENT_NAME} to Demo Laboratory?`, 'Send lab request')
    expect(await screen.findByText('Saved as a draft. Not sent: Demo Laboratory can’t receive this order on Health ID at the moment. Choose another laboratory. '
      + 'The list could not be reloaded; refresh it to see the lab requests.')).toBeTruthy()
    // One read, said once: today's createAndSend replaces loadRecords' own sentence (Clinical.tsx:1437, :1666-1667).
    expect(screen.queryByText(`The change was saved, but the records could not be reloaded. ${SAID_UNAVAILABLE}`)).toBeNull()
  })
})

/** The fresh reads of the lab requests list (the create page's, or the saved request's page's), counted. */
function freshLabReads() {
  return api.records.mock.calls.filter(call => call[3] === 'lab-requests' && (call[4] as { fresh?: boolean } | undefined)?.fresh === true).length
}

/** Submits the open form whose field this is (the create page's, or an order's change), whatever its button says. */
function submitWith(label: string) {
  fireEvent.submit(field(label).closest('form')!)
}

/**
 * Review of the blockers: today's page reads the list once after a create and says once what that read came to
 * (Clinical.tsx createRecord :1453-1505, labWarning :1447-1448, createAndSend :1659-1667). The saved request's page
 * reads it afresh, so the create page does not read it too when it can open the request.
 */
describe('review: after a create the list is read once, and what the read came to is said once', () => {
  async function sendElsewhere() {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [labRequest()], { crossFacilityOrders: true })
    api.createRecord.mockResolvedValue(labRequest())
    await labForm('route')
    change('Search for the laboratory', 'Demo')
    fireEvent.keyDown(field('Search for the laboratory'), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('radio', { name: /^Demo Laboratory/ }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm that Patient One agreed/ }))
  }

  const UNANSWERED = 'Saved as a draft. Health ID couldn’t confirm whether it reached Demo Laboratory. Open this request again in a minute. If it still says Draft, send it again.'

  it('blocker: a send with no answer reads the list once, on the saved request’s page', async () => {
    routes.send.mockRejectedValue(new HidApiError(503, 'Health ID is unavailable.', { code: 'UNAVAILABLE' }))
    await sendElsewhere()
    const before = freshLabReads()
    submitWith('Test code')
    await confirmPatient(`Send this lab request (Haemoglobin) for ${PATIENT_NAME} to Demo Laboratory?`, 'Send lab request')
    expect(await screen.findByText(UNANSWERED)).toBeTruthy()
    expect(freshLabReads() - before).toBe(1)
    expect(screen.queryByText(/could not be reloaded/)).toBeNull()
  })

  it('blocker: a send with no answer whose page cannot read the list says that once, not also that the list was reloaded', async () => {
    routes.send.mockRejectedValue(new HidApiError(503, 'Health ID is unavailable.', { code: 'UNAVAILABLE' }))
    await sendElsewhere()
    api.records.mockRejectedValue(UNAVAILABLE())
    submitWith('Test code')
    await confirmPatient(`Send this lab request (Haemoglobin) for ${PATIENT_NAME} to Demo Laboratory?`, 'Send lab request')
    expect(await screen.findByText(`${UNANSWERED} The list could not be reloaded; refresh it to see the lab requests.`)).toBeTruthy()
    expect(screen.queryByText(/The list was reloaded\./)).toBeNull()
    expect(screen.queryByText(`The change was saved, but the records could not be reloaded. ${SAID_UNAVAILABLE}`)).toBeNull()
  })

  it('blocker: an active request Lab did not accept is read once, by its page', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active' })])
    api.createRecord.mockResolvedValue({ ...labRequest({ status: 'active' }), labHandoff: { state: 'failed', status: 409, code: 'LAB_TEST_UNKNOWN' } })
    await labForm('active')
    const before = freshLabReads()
    submitWith('Test code')
    await confirmPatient(SEND_LAB(), 'Send lab request')
    expect(await screen.findByText('Lab request created in the EHR: its status is saved, but Lab refused it. Once that is resolved, '
      + 'use Send to Lab on the request.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('LAB_TEST_UNKNOWN')
    expect(freshLabReads() - before).toBe(1)
  })

  describe('an active create Lab did not confirm or refused, whose request the laboratory then has', () => {
    const HAS_IT = `${FACILITY_NAME} laboratory has this request.`
    const inLab = (fields: Record<string, unknown> = {}) => labRequest({ status: 'active', orderRoute: null,
      ownProgress: { status: 'received', receivedAt: '2026-10-30T09:40:00.000Z', collectedAt: null, lastResultAt: null }, ...fields })
    const createActive = async (answer: () => void, read: unknown[]) => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], read)
      answer()
      await labForm('active')
      submitWith('Test code')
      await confirmPatient(SEND_LAB(), 'Send lab request')
      expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
    }
    const detail = `Lab request ${LAB} is saved and active in the EHR, but Lab refused it (LAB_ACCESS_DENIED); send it to Lab again once that is resolved`
    const ANSWERS: readonly (readonly [string, () => void])[] = [
      ['refused (the answer names the request)', () => api.createRecord.mockRejectedValue(new HidApiError(409, detail, { code: 'LAB_HANDOFF_REFUSED', detail }))],
      ['saved, not confirmed by Lab', () => api.createRecord.mockResolvedValue({ ...labRequest({ status: 'active' }), labHandoff: { state: 'failed', status: 502, code: null } })],
    ]

    it.each(ANSWERS)('says that the laboratory has it at the version the create saved: %s', async (_how, answer) => {
      await createActive(answer, [inLab()])
      expect((await screen.findByText(HAS_IT)).closest('[role="status"]')).not.toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it.each(ANSWERS)('keeps the warning where the request has changed since, for the laboratory may hold either version: %s', async (_how, answer) => {
      await createActive(answer, [inLab({ rowVersion: 2 })])
      expect((await screen.findByRole('alert')).textContent).toMatch(/^Lab request (saved and active in the EHR, but Lab refused it\. Do not create it again|created in the EHR: its status is saved, but Lab did not confirm it): /)
      expect(document.body.textContent).not.toMatch(/has this request|have it/)
    })

    it.each([
      ['cancelled', { status: 'cancelled' }],
      ['put on hold', { status: 'on_hold' }],
      ['sent to another laboratory', { orderRoute: route() }],
    ])('leaves Send to Lab out of the warning where the request as read was %s', async (_what, fields) => {
      await createActive(ANSWERS[0]![1], [labRequest({ status: 'active', rowVersion: 2, orderRoute: null, ...fields })])
      expect((await screen.findByRole('alert')).textContent).toBe('Lab request saved and active in the EHR, but Lab refused it, so the Laboratory does not have it. Do not create it again.')
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
      expect(document.body.textContent).not.toContain('use Send to Lab')
    })

    it('keeps the warning where the answer names no request: the newest one for the same test could be an older one', async () => {
      await createActive(() => api.createRecord.mockRejectedValue(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })), [inLab()])
      expect((await screen.findByRole('alert')).textContent).toBe('Lab request saved and active in the EHR, but Lab did not confirm it. Do not create it again: to send it again, use Send to Lab on the request.')
      expect(document.body.textContent).not.toMatch(/has this request|have it/)
    })

    it('says that Lab may hold a later version where the request changed before Lab took it, never that Lab does not have it', async () => {
      const changed = detail.replace('LAB_ACCESS_DENIED', 'LAB_ORDER_NOT_CURRENT')
      await createActive(() => api.createRecord.mockRejectedValue(new HidApiError(409, changed, { code: 'LAB_HANDOFF_REFUSED', detail: changed })), [inLab({ rowVersion: 2 })])
      expect((await screen.findByRole('alert')).textContent).toBe('Lab request created in the EHR, but it changed again before Lab accepted it, and Lab may hold that later version: check the request, and if it is still needed, use Send to Lab on the request. The list was reloaded.')
    })
  })

  it('format: on a saved request’s page that does not find it, the page’s heading comes before what the create said', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [])
    // The server's words name the saved request; the HTTP client keeps them as `detail`, never shown.
    api.createRecord.mockRejectedValue(new HidApiError(409, `Lab request ${LAB} is saved and active in the EHR, but Lab refused it (LAB_TEST_UNKNOWN)`,
      { code: 'LAB_HANDOFF_REFUSED', detail: `Lab request ${LAB} is saved and active in the EHR, but Lab refused it (LAB_TEST_UNKNOWN)` }))
    await labForm('active')
    submitWith('Test code')
    await confirmPatient(SEND_LAB(), 'Send lab request')
    const heading = await screen.findByRole('heading', { level: 1, name: 'Record not found' })
    const said = screen.getByText(/^Lab request saved and active in the EHR, but Lab refused it/)
    expect(heading.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

/**
 * Review of the lock: two reads of an order can overlap (a withdrawal while a status change's read is out). Today's
 * page keeps only the latest read, and only it lifts the lock (Clinical.tsx:1417, :1426, :1435, :1440).
 */
describe('review: only the latest read of an order is kept, and only it lifts the lock', () => {
  /**
   * An active lab request sent to Demo Laboratory, put on hold (read A held), then withdrawn (read B held). Read A
   * answers it on hold and still sent (Cancel order offered); read B on hold and withdrawn, so this member, who may
   * send requests to Lab, is offered Resume and send to Lab instead.
   */
  async function holdThenWithdraw() {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send', 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route() })], { crossFacilityOrders: true })
    api.updateRecord.mockResolvedValue(labRequest({ status: 'on_hold', rowVersion: 3, orderRoute: route() }))
    routes.withdraw.mockResolvedValue({ route: route({ effectiveState: 'withdrawn' }) })
    await openOrder('laboratory', LAB)
    const readA = deferred<unknown>()
    const readB = deferred<unknown>()
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    change('Reason for change', 'Waiting for the patient')
    const reads = api.records.mock.calls.length
    api.records.mockImplementation(() => readA.promise)
    submitWith('Reason for change')
    expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
    await waitFor(() => expect(api.records.mock.calls.length).toBe(reads + 1))
    api.records.mockImplementation(() => readB.promise)
    fireEvent.change(field('Withdraw it from Demo Laboratory'), { target: { value: 'patient_request' } })
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(await screen.findByText('Withdrawn from Demo Laboratory. Patient One is told in the Health ID app.')).toBeTruthy()
    await waitFor(() => expect(api.records.mock.calls.length).toBe(reads + 2))
    const answerA = () => act(async () => { readA.answer({ items: [labRequest({ status: 'on_hold', rowVersion: 3, orderRoute: route() })], nextCursor: null, crossFacilityOrders: true }) })
    const answerB = () => act(async () => {
      readB.answer({ items: [labRequest({ status: 'on_hold', rowVersion: 4, orderRoute: route({ version: 2, effectiveState: 'withdrawn', resendAllowed: true }) })], nextCursor: null, crossFacilityOrders: true })
    })
    return { answerA, answerB }
  }

  it('gap: the first read to answer does not lift the lock while the later one is out', async () => {
    const { answerA, answerB } = await holdThenWithdraw()
    await answerA()
    const cancel = screen.getByRole('button', { name: 'Cancel order' })
    expect(cancel.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(cancel)
    expect(cancel.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText(labelled('Reason for change'))).toBeNull()
    await answerB()
    expect(await screen.findByText('Withdrawn.')).toBeTruthy()
    const resume = screen.getByRole('button', { name: 'Resume and send to Lab' })
    expect(resume.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(resume)
    expect(resume.getAttribute('aria-expanded')).toBe('true')
    expect(api.updateRecord).toHaveBeenCalledTimes(1)
  })

  it('gap: an older read that answers last does not replace the newer one', async () => {
    const { answerA, answerB } = await holdThenWithdraw()
    await answerB()
    expect(await screen.findByText('Withdrawn.')).toBeTruthy()
    await answerA()
    expect(screen.getByText('Withdrawn.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Resume and send to Lab' }).getAttribute('aria-disabled')).toBeNull()
  })
})

describe('gaps: who may add an order, and the request handling the EHR refused', () => {
  it('gap: offers no create step, and the create page refuses, without the list’s read permission (today’s tab gate, Clinical.tsx:1853)', async () => {
    staff.permissions = ['ehr.encounter.read', 'ehr.prescription.write', 'ehr.lab-request.read', 'ehr.lab-request.write']
    const first = open(ENCOUNTER_ID)
    await screen.findByRole('button', { name: 'New lab request' })
    expect(screen.queryByRole('button', { name: 'New prescription' })).toBeNull()
    first.unmount()
    staff.permissions = ['ehr.encounter.read', 'ehr.prescription.read', 'ehr.prescription.write', 'ehr.lab-request.write']
    const second = open(ENCOUNTER_ID)
    await screen.findByRole('button', { name: 'New prescription' })
    expect(screen.queryByRole('button', { name: 'New lab request' })).toBeNull()
    second.unmount()
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    expect((await screen.findByRole('alert')).textContent).toBe('Your role can’t add this order.')
    expect(screen.queryByLabelText(labelled('Test display'))).toBeNull()
  })

  it('gap: marks the request handling where it was chosen when the EHR refuses it (status), as today’s markRefused', async () => {
    api.createRecord.mockRejectedValue(new HidApiError(400, 'One or more request fields are invalid.', {
      code: 'VALIDATION_FAILED', details: [{ field: 'status', messages: ['status must be one of the following values: draft, active'] }],
    }))
    await labForm()
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SAVE_LAB(), 'Save draft')
    expect((await screen.findByRole('alert')).textContent).toBe(SAID_FIELDS_REFUSED)
    const handling = field('Request handling')
    expect(handling.getAttribute('aria-invalid')).toBe('true')
    const described = (handling.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent)
    // At the field: a plain word, never the field's internal name or the validator's words.
    expect(described).toContain('Check this detail.')
    expect(document.body.textContent).not.toMatch(/Status must be|following values|request fields are invalid/)
  })
})

describe('gap: no change starts from an order while it is read again after a change (today’s disabled={recordsLoading})', () => {
  it('gap: the other changes do nothing while the order is read again, then the new ones are offered', async () => {
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    const read = deferred<unknown>()
    api.records.mockImplementation(() => read.promise)
    fireEvent.submit(field('Reason for change').closest('form')!)
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    await waitFor(() => expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: true }))
    // The page still shows the draft (version 1): Cancel order says it can't be used yet, stays focusable, and opens nothing.
    const cancel = screen.getByRole('button', { name: 'Cancel order' }) as HTMLButtonElement
    expect(cancel.getAttribute('aria-disabled')).toBe('true')
    expect(cancel.disabled).toBe(false)
    fireEvent.click(cancel)
    expect(cancel.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText(labelled('Reason for change'))).toBeNull()
    await act(async () => { read.answer({ items: [prescription({ status: 'active', rowVersion: 2 })], nextCursor: null }) })
    const hold = await screen.findByRole('button', { name: 'Put on hold' })
    expect(hold.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(hold)
    expect(field('Reason for change')).toBeTruthy()
    expect(api.updateRecord).toHaveBeenCalledTimes(1)
  })

  it('gap: a change already open is not sent while the order is read again after a withdrawal', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route() })], { crossFacilityOrders: true })
    routes.withdraw.mockResolvedValue({ route: route({ effectiveState: 'withdrawn' }) })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    change('Reason for change', 'Waiting for the patient')
    fireEvent.change(field('Withdraw it from Demo Laboratory'), { target: { value: 'patient_request' } })
    const read = deferred<unknown>()
    api.records.mockImplementation(() => read.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(await screen.findByText('Withdrawn from Demo Laboratory. Patient One is told in the Health ID app.')).toBeTruthy()
    await waitFor(() => expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', { cursor: undefined, fresh: true }))
    const submit = statusSubmit('Put on hold') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    // The page checked access once when it opened (#98); the change sends no check of its own.
    const checks = api.lookupPatient.mock.calls.length
    await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
    expect(api.lookupPatient).toHaveBeenCalledTimes(checks)
    expect(api.updateRecord).not.toHaveBeenCalled()
    await act(async () => {
      read.answer({ items: [labRequest({ status: 'active', rowVersion: 3, orderRoute: route({ effectiveState: 'withdrawn', resendAllowed: true }) })], nextCursor: null, crossFacilityOrders: true })
    })
    expect(await screen.findByText('Withdrawn.')).toBeTruthy()
  })
})

/** A select's options, as their visible text. */
function options(label: string) {
  return Array.from((field(label) as unknown as HTMLSelectElement).options).map(option => option.textContent)
}

// The prescribing form's allergy lines are triage's and a new consultation's (AllergyLines). Before 0117 (the allergy
// list answers 404, as in beforeEach) only the patient's own text is read, labelled as theirs, never "None recorded".
const ALLERGIES = 'Allergies reported by the patient: Penicillin (entered by the patient in their Health ID portal, not clinically verified).'
const NONE_REPORTED = `${NOTHING_REPORTED} Confirm allergies with the patient.`

/** No allergy line of any kind on the page. */
function noAllergyLines() {
  expect(document.body.textContent).not.toMatch(/Recorded allergies|Allergies reported by the patient|recorded by clinicians|not entered any allergies|allergies can’t be shown|allergies could not be loaded/)
}

/**
 * Hand-off 06, as the redesign settled it: the one-option "Patient *" and "Encounter *" selects are gone. The patient is
 * the banner (and is confirmed before saving), the consultation is the one in the address ("For this consultation"), and
 * neither is a field that could be blanked or sent.
 */
describe('Hand-off 06: the open patient and this consultation carry in on New lab request and New prescription', () => {
  it.each([
    ['laboratory', 'Add lab requests', 'Test display'],
    ['pharmacy', 'Add prescriptions', 'Medication'],
  ] as const)('06: New %s names the open patient in the banner and this consultation, with no Patient or Encounter field', async (kind, title, first) => {
    open(`${ENCOUNTER_ID}/orders/new/${kind}`)
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy()
    expect(within(patientBanner()).getByText(PATIENT_NAME)).toBeTruthy()
    expect(within(patientBanner()).getByText(new RegExp(PATIENT_HID))).toBeTruthy()
    expect(screen.getByText('For this consultation')).toBeTruthy()
    expect(screen.queryByLabelText(labelled('Patient'))).toBeNull()
    expect(screen.queryByLabelText(labelled('Encounter'))).toBeNull()
    // The form starts with today's first field; the address names record ids only.
    const form = field(first).closest('form')!
    expect(form.querySelector('input, select, textarea')).toBe(field(first))
    expect(document.title).not.toContain('Patient One')
  })

  it('06: New lab request shows no allergies and reads none (only a new prescription and consultation do)', async () => {
    staff.permissions = [...READ_WRITE, 'ehr.note.read']
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    await screen.findByRole('button', { name: 'Create lab request' })
    await act(async () => {})
    noAllergyLines()
    expect(api.allergies).not.toHaveBeenCalled()
    expect(api.reportedHealthProfile).not.toHaveBeenCalled()
  })

  it('06: the lab request is raised on the encounter in the address, and no patient or encounter field is sent', async () => {
    api.createRecord.mockResolvedValue(labRequest())
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    const save = await screen.findByRole('button', { name: 'Create lab request' })
    change('Test code system', 'LOINC')
    change('Test code', '718-7')
    change('Test display', 'Haemoglobin')
    fireEvent.click(save)
    await confirmPatient(SAVE_LAB(), 'Save draft')
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
    expect(api.createRecord).toHaveBeenCalledTimes(1)
    const [facilityId, patientId, encounterId, kind, body] = api.createRecord.mock.calls[0]!
    expect([facilityId, patientId, encounterId, kind]).toEqual([FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests'])
    expect(Object.keys(body as object)).not.toContain('encounter')
    expect(Object.keys(body as object)).not.toContain('patient')
  })

  it('06: a prescription is raised on the encounter in the address (keyboard: Enter submits)', async () => {
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    await screen.findByRole('button', { name: 'Save draft' })
    change('Medication', 'Amoxicillin')
    change('Dose quantity', '500')
    change('Dose unit', 'mg')
    change('Frequency', 'Twice daily')
    change('Instructions', 'After meals')
    field('Instructions').focus()
    await act(async () => { fireEvent.submit(field('Instructions').closest('form')!) })
    await confirmPatient(SAVE_RX(), 'Save prescription')
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
    expect(api.createRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', expect.not.objectContaining({ encounter: expect.anything() }), expect.any(String))
  })

  it('06: the same values sent again after no answer are the same create (one Idempotency-Key)', async () => {
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    const save = await screen.findByRole('button', { name: 'Create lab request' })
    change('Test code system', 'LOINC')
    change('Test code', '718-7')
    change('Test display', 'Haemoglobin')
    api.createRecord.mockRejectedValueOnce(new Error('Network error'))
    fireEvent.click(save)
    await confirmPatient(SAVE_LAB(), 'Save draft')
    expect((await screen.findByRole('alert')).textContent).toBe('Record could not be saved.')
    expect(document.body.textContent).not.toContain('Network error')
    expect(screen.getByText('For this consultation')).toBeTruthy()
    api.createRecord.mockResolvedValueOnce(labRequest())
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SAVE_LAB(), 'Save draft')
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
    expect(api.createRecord.mock.calls[1]![5]).toBe(api.createRecord.mock.calls[0]![5])
  })

  it('06: after a save the page cannot name, the form starts again for this consultation', async () => {
    api.createRecord.mockResolvedValue({})
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    const save = await screen.findByRole('button', { name: 'Create lab request' })
    change('Test code system', 'LOINC')
    change('Test code', '718-7')
    change('Test display', 'Haemoglobin')
    fireEvent.click(save)
    await confirmPatient(SAVE_LAB(), 'Save draft')
    expect(await screen.findByText('Clinical record saved.')).toBeTruthy()
    expect(screen.getByText('For this consultation')).toBeTruthy()
    expect(field('Test code').value).toBe('')
  })

  it('06: New prescription says the recorded allergies above the form, and nothing while their read runs', async () => {
    staff.permissions = [...READ_WRITE, 'ehr.note.read']
    let answer: (value: unknown) => void = () => {}
    api.reportedHealthProfile.mockReturnValue(new Promise(resolve => { answer = resolve }))
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    await screen.findByRole('button', { name: 'Save draft' })
    expect(within(patientBanner()).getByText(PATIENT_NAME)).toBeTruthy()
    noAllergyLines()
    // The read starts in an effect after the form is drawn: wait for it to be asked for before answering it.
    await waitFor(() => expect(api.reportedHealthProfile).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, expect.any(AbortSignal)))
    await act(async () => { answer({ allergies: 'Penicillin', bloodGroup: null, genotype: null, currentMedications: null, chronicConditions: null, medicalNotes: null, updatedAt: null }) })
    const allergies = screen.getByText(ALLERGIES)
    // Between the patient banner and the form.
    expect(patientBanner().compareDocumentPosition(allergies) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(allergies.compareDocumentPosition(field('Medication')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it.each([
    ['an answer with no allergies', () => api.reportedHealthProfile.mockResolvedValue({ allergies: null }), NONE_REPORTED],
    ['no profile', () => api.reportedHealthProfile.mockResolvedValue(null), NONE_REPORTED],
    ['an outage (503)', () => api.reportedHealthProfile.mockRejectedValue(new HidApiError(503, 'EHR is unavailable.', { code: 'UNAVAILABLE' })), ALLERGIES_UNREAD],
  ])('06: New prescription’s allergies after %s say so, as triage does, and never "None recorded"', async (_label, arrange, sentence) => {
    staff.permissions = [...READ_WRITE, 'ehr.note.read']
    arrange()
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    expect(await screen.findByText(sentence, { exact: false })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/None recorded|recorded by clinicians/)
  })

  it.each([
    ['a refusal (403)', new HidApiError(403, 'Forbidden', { code: 'FORBIDDEN' })],
    ['a route EHR does not serve (404)', new HidApiError(404, 'Cannot GET', { code: 'NOT_FOUND' })],
  ])('06: New prescription says the allergies can’t be shown after %s, never "none"', async (_label, refusal) => {
    staff.permissions = [...READ_WRITE, 'ehr.note.read']
    api.reportedHealthProfile.mockRejectedValue(refusal)
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    await screen.findByRole('button', { name: 'Save draft' })
    await waitFor(() => expect(api.reportedHealthProfile).toHaveBeenCalled())
    expect(await screen.findByText(ALLERGIES_NOT_SHOWN)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/None recorded|: none\.|not entered any allergies/)
    expect(within(patientBanner()).getByText(PATIENT_NAME)).toBeTruthy()
  })

  it('06: New prescription reads no allergies without ehr.note.read, as today’s chart, and says they can’t be shown', async () => {
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    await screen.findByRole('button', { name: 'Save draft' })
    await act(async () => {})
    expect(api.allergies).not.toHaveBeenCalled()
    expect(api.reportedHealthProfile).not.toHaveBeenCalled()
    expect(screen.getByText(ALLERGIES_NOT_SHOWN)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/None recorded|: none\./)
  })

  it('06: no form or allergies show without the write permission, under read-only access or for an emergency patient', async () => {
    staff.permissions = ['ehr.encounter.read', 'ehr.lab-request.read']
    const refused = open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    expect((await screen.findByRole('alert')).textContent).toBe('Your role can’t add this order.')
    expect(screen.queryByLabelText(labelled('Test display'))).toBeNull()
    refused.unmount()
    staff.permissions = [...READ_WRITE, 'ehr.note.read']
    // The write check is asked once per open patient (chart.tsx): a read-only grant is a patient opened again.
    staff.activePatient = activePatient()
    api.consentStatus.mockResolvedValue({ writeAllowed: false })
    const readOnly = open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    expect(await screen.findByText(READ_ONLY)).toBeTruthy()
    expect(screen.queryByLabelText(labelled('Medication'))).toBeNull()
    noAllergyLines()
    readOnly.unmount()
    api.reportedHealthProfile.mockClear()
    staff.activePatient = activePatient('emergency')
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    expect(await screen.findByText('Emergency access is read-only: you can’t place or change orders.')).toBeTruthy()
    expect(screen.queryByLabelText(labelled('Medication'))).toBeNull()
    expect(api.reportedHealthProfile).not.toHaveBeenCalled()
  })

  it('06: says it is checking access while the grant is asked about, with no form yet', async () => {
    api.consentStatus.mockReturnValue(new Promise(() => {}))
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    expect(await screen.findByText('Checking your access…')).toBeTruthy()
    expect(screen.queryByLabelText(labelled('Test display'))).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create lab request' })).toBeNull()
  })
})

describe('Keyboard and roles', () => {
  it('uses real buttons and links, and moves focus to the first problem', async () => {
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    const save = await screen.findByRole('button', { name: 'Save draft' })
    expect(save.getAttribute('type')).toBe('submit')
    expect(screen.getByRole('button', { name: 'Back to consultation' }).getAttribute('type')).toBe('button')
    await act(async () => { fireEvent.submit(save.closest('form')!) })
    expect(document.activeElement).toBe(field('Medication'))
  })
})

describe('the warning on a prescription’s status change, since hid-system 0133', () => {
  it('says what this hospital’s pharmacy is told, what an outside pharmacy is not, and to write a new prescription', () => {
    expect(PHARMACY_NOT_TOLD).toContain('the pharmacy is told of a hold, cancellation, entry in error or resumption')
    expect(PHARMACY_NOT_TOLD).toContain('A pharmacy at another facility is not told of this change: if this prescription was sent to one, contact that pharmacy.')
    expect(PHARMACY_NOT_TOLD).toContain('A dispensing already recorded is not undone.')
    expect(PHARMACY_NOT_TOLD).toMatch(/create a new prescription and send it\.$/)
    expect(PHARMACY_NOT_TOLD).not.toMatch(/^Pharmacy is not told/)
  })

  it('says a pharmacist’s hand-off is not told, and never names a button the pharmacist’s "Send to Pharmacy" sits beside', async () => {
    // 0133 D8 withdraws only the automatic send and the prescriber's send; a pharmacist's hand-off has none to withdraw.
    expect(PHARMACY_NOT_TOLD).toContain('If it went to that pharmacy by itself when it was activated, or when its prescriber sent it, the pharmacy is told')
    expect(PHARMACY_NOT_TOLD).toContain('If a pharmacist handed it to the pharmacy instead, the pharmacy is not told: contact the pharmacy.')
    expect(PHARMACY_NOT_TOLD).not.toMatch(/send to pharmacy/i)
    // A member who may both prescribe and accept pharmacy items sees the hand-off and the warning together.
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    expect(screen.getByRole('button', { name: 'Send to Pharmacy' })).toBeTruthy()
    expect(screen.getByText(/^This hospital’s pharmacy can no longer dispense/).textContent).not.toMatch(/send to pharmacy/i)
  })
})

describe('parity: an order’s status form and its dialog say the warning', () => {
  // Since hid-system 0133 this hospital's own pharmacy is told (its send is withdrawn); an outside pharmacy is not.
  const PHARMACY_NOT_TOLD = /^This hospital’s pharmacy can no longer dispense the version it was sent once this prescription is put on hold, completed, cancelled or marked entered in error, even after it is resumed\. If it went to that pharmacy by itself when it was activated, or when its prescriber sent it, the pharmacy is told/

  it.each(['Put on hold', 'Cancel order', 'Mark entered in error'])('ties the status form’s button to Pharmacy’s warning when "%s" is chosen (Clinical.tsx:617-620)', async name => {
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name }))
    const warning = screen.getByText(PHARMACY_NOT_TOLD)
    expect(warning.id).not.toBe('')
    expect(statusSubmit(name).getAttribute('aria-describedby')).toBe(warning.id)
  })

  it('ties a routed order’s change to what it does at the other facility', async () => {
    setLists([prescription({ status: 'active', rowVersion: 3, orderRoute: route({ kind: 'prescription', effectiveState: 'accepted', acceptedAt: '2026-10-30T10:00:00.000Z', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } }) })], [], { crossFacilityOrders: true })
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    const warning = screen.getByText(/^Changing it withdraws it from Demo Pharmacy, or cancels it there if Demo Pharmacy has accepted it/)
    expect(statusSubmit('Cancel order').getAttribute('aria-describedby')).toBe(warning.id)
    expect(screen.queryByText(PHARMACY_NOT_TOLD)).toBeNull()
  })

  it('"Cancel order?" says Pharmacy’s warning', async () => {
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    change('Reason for change', 'Prescribed in error')
    fireEvent.submit(field('Reason for change').closest('form')!)
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancel order?' })
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)!.textContent).toMatch(PHARMACY_NOT_TOLD)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.updateRecord).not.toHaveBeenCalled()
  })

  it('a draft has no warning: its submit is described by nothing, and its dialog keeps the design’s sentence', async () => {
    setLists([prescription({ status: 'draft', rowVersion: 1 })], [])
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    expect(statusSubmit('Cancel order').getAttribute('aria-describedby')).toBeNull()
    change('Reason for change', 'Prescribed in error')
    fireEvent.submit(field('Reason for change').closest('form')!)
    const dialog = await screen.findByRole('alertdialog', { name: 'Cancel order?' })
    expect(within(dialog).getByText('Check the details first. This changes the saved record; the change is kept in its history.')).toBeTruthy()
  })
})

/**
 * Classic keeps an order as last read when its read after a change fails, and says the change was saved but the records
 * could not be reloaded. The order's page keeps that, with "Try again" beside the sentence, as the visit page does.
 */
describe('"Try again" beside "The change was saved, but the records could not be reloaded." on an order’s page', () => {
  const sentence = () => screen.queryAllByRole('alert').find(alert => alert.textContent?.startsWith(RELOAD_FAILED)) ?? null
  const tryAgain = () => within(sentence()!).getByRole('button', { name: 'Try again' })

  /** Activates the draft prescription while EHR answers no read of it: the page says the change was saved. */
  async function activateUnread() {
    await openOrder('pharmacy', RX)
    const read = api.records.getMockImplementation()!
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    api.records.mockRejectedValue(UNAVAILABLE())
    submitWith('Reason for change')
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    await waitFor(() => expect(sentence()).not.toBeNull())
    // EHR now holds it active; the page shows the draft it last read.
    setLists([prescription({ status: 'active', rowVersion: 2 })], [])
    return read
  }

  it('is offered once, in the alert that says the order could not be read again: never on opening', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    await openOrder('pharmacy', RX)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    // Pharmacy did not take it, and the order's read after that failed: the page says that in today's words.
    api.acceptPrescription.mockRejectedValueOnce(new HidApiError(409, 'Not eligible', { code: 'PHARMACY_PRESCRIPTION_NOT_ELIGIBLE' }))
    api.records.mockRejectedValue(UNAVAILABLE())
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    submitWith('Reason')
    expect(await screen.findByText('This prescription no longer matches what was sent (it was changed, put on hold or cancelled meanwhile), so Pharmacy '
      + 'did not accept it. The list could not be reloaded; refresh it to see the prescription.')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1)
    // A status change whose read fails: the sentence, with Try again beside it.
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    change('Reason for change', 'Waiting for results')
    submitWith('Reason for change')
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    await waitFor(() => expect(sentence()).not.toBeNull())
    expect(sentence()!.textContent).toBe(`${RELOAD_FAILED} ${SAID_UNAVAILABLE}Try again`)
    expect(screen.getAllByRole('button', { name: 'Try again' })).toEqual([tryAgain()])
  })

  it('reads the order again fresh, without an access re-check: it shows its new status, the sentence goes, and focus goes to Actions', async () => {
    const read = await activateUnread()
    expect(screen.getByText('Draft')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Activate' })).toBeTruthy()
    api.records.mockImplementation(read)
    const reads = api.records.mock.calls.length
    const checks = api.lookupPatient.mock.calls.length
    const button = tryAgain()
    button.focus()
    fireEvent.click(button)
    await waitFor(() => expect(sentence()).toBeNull())
    expect(api.records.mock.calls.slice(reads)).toEqual([[FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: true }]])
    expect(api.lookupPatient.mock.calls.length).toBe(checks)
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.queryByText('Draft')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Put on hold' }).getAttribute('aria-disabled')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    // What the change said stays said.
    expect(screen.getByText('Prescription status updated.')).toBeTruthy()
    expect(document.activeElement?.textContent).toBe('Actions')
  })

  it('keeps the sentence, said anew, and the order as last read, when Try again fails too; a later one that succeeds clears it', async () => {
    const read = await activateUnread()
    const before = sentence()!.querySelector('p')!
    const button = tryAgain()
    button.focus()
    const reads = api.records.mock.calls.length
    fireEvent.click(button)
    await waitFor(() => expect(api.records.mock.calls.length).toBe(reads + 1))
    await waitFor(() => expect(button.getAttribute('aria-busy')).toBeNull())
    expect(screen.getAllByRole('alert').filter(alert => alert.textContent?.startsWith(RELOAD_FAILED))).toHaveLength(1)
    expect(sentence()!.querySelector('p')).not.toBe(before)
    expect(sentence()!.querySelector('p')!.textContent).toBe(`${RELOAD_FAILED} ${SAID_UNAVAILABLE}`)
    expect(tryAgain()).toBe(button)
    expect(document.activeElement).toBe(button)
    expect(screen.getByText('Draft')).toBeTruthy()
    api.records.mockImplementation(read)
    fireEvent.click(button)
    await waitFor(() => expect(sentence()).toBeNull())
    expect(screen.getByText('Active')).toBeTruthy()
  })

  it('says it is busy while it reads, keeping focus, and a second press reads nothing more; no status change starts meanwhile', async () => {
    const read = await activateUnread()
    const held = deferred<void>()
    api.records.mockImplementation(async (...args: Parameters<typeof read>) => { await held.promise; return read(...args) })
    const button = tryAgain()
    button.focus()
    fireEvent.click(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(document.activeElement).toBe(button)
    await waitFor(() => expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: true }))
    const reads = api.records.mock.calls.length
    fireEvent.click(button)
    await act(async () => {})
    expect(api.records.mock.calls.length).toBe(reads)
    // The sentence stays while it reads, and no change starts from the version shown.
    expect(sentence()).not.toBeNull()
    expect(document.activeElement).toBe(button)
    expect(screen.getByRole('button', { name: 'Cancel order' }).getAttribute('aria-disabled')).toBe('true')
    await act(async () => held.answer())
    await waitFor(() => expect(sentence()).toBeNull())
    expect(document.activeElement?.textContent).toBe('Actions')
  })

  describe('beside a warning', () => {
    const LAB_RIGHTS = [...READ_WRITE, 'lab.work-item.accept', 'pharmacy.work-item.accept', 'ehr.order-route.send']
    const activeLab = (fields: Record<string, unknown> = {}) => labRequest({ status: 'active', rowVersion: 3, orderRoute: null, ...fields })
    /** What each change says when it went wrong and the order can't be read again after it; no `what`: nothing of a list. */
    const CHANGES: readonly (readonly [string, () => Promise<void>, string, string | null, string])[] = [
      ['a draft activated, which Lab did not confirm', async () => {
        setLists([], [labRequest({ rowVersion: 3 })])
        await openOrder('laboratory', LAB)
        api.updateRecord.mockResolvedValueOnce({ ...activeLab({ rowVersion: 4 }), labHandoff: { state: 'failed', status: 502, code: null } })
        fireEvent.click(screen.getByRole('button', { name: 'Activate and send to Lab' }))
        change('Reason for change', 'Needed today (fictional)')
        api.records.mockRejectedValue(UNAVAILABLE())
        submitWith('Reason for change')
      }, 'Lab request activated in the EHR: its status is saved, but Lab did not confirm it, so the Laboratory may not have it: to send it again, use Send to Lab on the request.', 'request', ''],
      ['a hand-off that Pharmacy refused', async () => {
        setLists([prescription({ status: 'active', rowVersion: 3 })], [])
        await openOrder('pharmacy', RX)
        api.acceptPrescription.mockRejectedValueOnce(new HidApiError(409, 'Not eligible', { code: 'PHARMACY_PRESCRIPTION_NOT_ELIGIBLE' }))
        fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
        change('Reason', 'Patient collecting today')
        api.records.mockRejectedValue(UNAVAILABLE())
        submitWith('Reason')
      }, 'This prescription no longer matches what was sent (it was changed, put on hold or cancelled meanwhile), so Pharmacy did not accept it.', 'prescription', ' The list was reloaded.'],
      ['a withdrawal that came too late', async () => {
        setLists([], [activeLab({ orderRoute: route() })], { crossFacilityOrders: true })
        await openOrder('laboratory', LAB)
        routes.withdraw.mockRejectedValueOnce(new HidApiError(409, 'Not pending', { code: 'ORDER_ROUTE_NOT_PENDING' }))
        fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
        fireEvent.change(field('Withdraw it from Demo Laboratory'), { target: { value: 'patient_request' } })
        api.records.mockRejectedValue(UNAVAILABLE())
        fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
      }, 'It is no longer waiting to be accepted, so it was not withdrawn.', 'lab request', ' The list was reloaded.'],
      ['a send to another laboratory with no answer', async () => {
        setLists([], [activeLab()], { crossFacilityOrders: true })
        await openOrder('laboratory', LAB)
        routes.send.mockRejectedValueOnce(new HidApiError(0, 'No answer'))
        fireEvent.click(screen.getByRole('button', { name: 'Send to another laboratory' }))
        change('Search for the laboratory', 'Demo')
        fireEvent.click(screen.getByRole('button', { name: 'Search' }))
        fireEvent.click(await screen.findByRole('radio', { name: /^Demo Laboratory/ }))
        fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm/ }))
        api.records.mockRejectedValue(UNAVAILABLE())
        fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm/ }).closest('form')!)
      }, 'Health ID did not answer, so this lab request may or may not have been sent to Demo Laboratory. Open it again in a minute to check, before you send it again.', null, ''],
      ['a create that Lab refused', async () => {
        setLists([], [])
        api.createRecord.mockResolvedValue({ ...labRequest({ status: 'active' }), labHandoff: { state: 'failed', status: 409, code: 'LAB_TEST_UNKNOWN' } })
        await labForm('active')
        api.records.mockRejectedValue(UNAVAILABLE())
        submitWith('Test code')
        await confirmPatient(SEND_LAB(), 'Send lab request')
      }, 'Lab request created in the EHR: its status is saved, but Lab refused it. Once that is resolved, use Send to Lab on the request.', 'request', ''],
    ]

    it.each(CHANGES)('keeps the warning’s own words, whether the order can be read then or not: %s', async (_what, make, words, what, reloaded) => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
      staff.permissions = [...LAB_RIGHTS]
      const read = api.records.getMockImplementation()!
      await make()
      const failed = what === null ? words : `${words} The list could not be reloaded; refresh it to see the ${what}.`
      const first = await screen.findByText(failed)
      const button = within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' })
      button.focus()
      fireEvent.click(button)
      // The second read fails too: the same words, said anew.
      await waitFor(() => expect(button.getAttribute('aria-busy')).toBeNull())
      expect(screen.getByText(failed)).not.toBe(first)
      expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' })).toBe(button)
      expect(document.body.textContent).not.toContain('The change was saved')
      // One that works: the words stay, and the page no longer says that it could not be read.
      api.records.mockImplementation(read)
      setLists([prescription({ status: 'active', rowVersion: 4 })], [activeLab({ rowVersion: 4 })], { crossFacilityOrders: true })
      fireEvent.click(button)
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull())
      expect(screen.getByRole('alert').textContent).toBe(`${words}${reloaded}`)
      expect(document.activeElement?.textContent).toBe('Actions')
    })
  })

  it('leaves focus where it was moved while Try again reads: only focus on Try again, or on nothing, goes to Actions', async () => {
    const read = await activateUnread()
    const held = deferred<void>()
    api.records.mockImplementation(async (...args: Parameters<typeof read>) => { await held.promise; return read(...args) })
    const button = tryAgain()
    button.focus()
    fireEvent.click(button)
    const back = screen.getByRole('button', { name: 'Back to consultation' })
    back.focus()
    await act(async () => held.answer())
    await waitFor(() => expect(sentence()).toBeNull())
    expect(screen.getByText('Active')).toBeTruthy()
    expect(document.activeElement).toBe(back)
  })

  it('keeps the outcome of a change made while Try again reads: a later failure of that read does not bring the sentence back', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [labRequest({ status: 'active', rowVersion: 2, orderRoute: route() })], { crossFacilityOrders: true })
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    change('Reason for change', 'Waiting for the patient')
    api.records.mockRejectedValue(UNAVAILABLE())
    submitWith('Reason for change')
    expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
    await waitFor(() => expect(sentence()).not.toBeNull())
    const held = deferred<void>()
    api.records.mockImplementation(async () => { await held.promise; throw UNAVAILABLE() })
    fireEvent.click(tryAgain())
    const WITHDRAW_REFUSED = 'Your role at this facility can’t withdraw orders sent to other facilities.'
    // Meanwhile a withdrawal is refused: the page says that change's own outcome.
    routes.withdraw.mockRejectedValue(new HidApiError(403, 'Forbidden', { code: 'FORBIDDEN' }))
    fireEvent.change(field('Withdraw it from Demo Laboratory'), { target: { value: 'patient_request' } })
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(await screen.findByText(WITHDRAW_REFUSED)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Forbidden')
    expect(sentence()).toBeNull()
    await act(async () => held.answer())
    await act(async () => {})
    expect(sentence()).toBeNull()
    expect(screen.getByText(WITHDRAW_REFUSED)).toBeTruthy()
  })

  it('after a create whose order could not be read, reads it again and shows it, the create’s outcome still said', async () => {
    const read = api.records.getMockImplementation()!
    api.records.mockRejectedValue(UNAVAILABLE())
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    const save = await screen.findByRole('button', { name: 'Save draft' })
    change('Medication', 'Amoxicillin')
    change('Dose quantity', '500')
    change('Dose unit', 'mg')
    change('Frequency', 'Twice daily')
    change('Instructions', 'After meals')
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
    await waitFor(() => expect(sentence()?.textContent).toBe(`${RELOAD_FAILED} ${SAID_UNAVAILABLE}Try again`))
    expect(screen.getAllByRole('button', { name: 'Try again' })).toEqual([tryAgain()])
    expect(screen.getByText('Clinical record saved.')).toBeTruthy()
    api.records.mockImplementation(read)
    const reads = api.records.mock.calls.length
    const checks = api.lookupPatient.mock.calls.length
    fireEvent.click(tryAgain())
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
    expect(sentence()).toBeNull()
    expect(api.records.mock.calls.slice(reads)).toEqual([[FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions', { cursor: undefined, fresh: true }]])
    expect(api.lookupPatient.mock.calls.length).toBe(checks)
    expect(screen.getByText('Draft')).toBeTruthy()
    expect(screen.getByText('Clinical record saved.')).toBeTruthy()
  })
})


/**
 * The allergy warning at prescribing (hid-system#218 at 7fbb04aa; an EHR at 76283f57 where it differs): the check's
 * answer and the 409 ALLERGY_ACKNOWLEDGEMENT_REQUIRED in the EHR's own format, word for word. Every id, token, name and
 * date is fictional.
 */
const TOKEN_A = 'a'.repeat(64)
const TOKEN_B = 'b'.repeat(64)
const TOKEN_C = 'c'.repeat(64)
const ALLERGY_1 = 'a1240000-0000-4000-8000-000000000001'
const ALLERGY_2 = 'a1240000-0000-4000-8000-000000000002'
const ALLERGY_3 = 'a1240000-0000-4000-8000-000000000003'

const SEVERE_PENICILLIN = {
  source: 'recorded', allergyId: ALLERGY_1, allergyIds: [ALLERGY_1, ALLERGY_3], substance: 'Penicillin', reaction: 'Anaphylaxis', severity: 'severe',
  matchKind: 'same_class', className: 'penicillins', recordedHere: true, recordedOn: '2026-04-20T10:00:00.000Z',
  message: 'Penicillin allergy: SEVERE (Anaphylaxis). This medicine is one of the penicillins, the same group. Recorded by clinicians (recorded at 2 facilities), most recently on 20 Apr 2026.',
}
const MILD_PENICILLIN = {
  source: 'recorded', allergyId: ALLERGY_2, allergyIds: [ALLERGY_2], substance: 'Penicillin', reaction: 'Rash', severity: 'mild',
  matchKind: 'same_class', className: 'penicillins', recordedHere: false, recordedOn: '2026-02-10T23:30:00.000Z',
  message: 'Penicillin allergy: mild (Rash). This medicine is one of the penicillins, the same group. Recorded by a clinician at another facility on 11 Feb 2026.',
}
/** A term the patient wrote in their Health ID portal (a brand of the same medicine). */
const AUGMENTIN_TERM = {
  source: 'patient_reported', substance: 'Augmentin', reaction: null, severity: null, matchKind: 'same_medicine',
  message: 'Patient-reported allergy: “Augmentin”. This medicine may be, or may contain, the same medicine. Entered by the patient in their Health ID portal, not checked by a clinician.',
}
/** A term the patient's old Health ID kept (hid-system#480), and the line as the page says it. */
const OLD_TERM = {
  source: 'patient_reported', substance: 'Penicillin', reaction: null, severity: null, matchKind: 'same_class', className: 'penicillins',
  message: 'Patient-reported allergy: “Penicillin”. This medicine is one of the penicillins, the same group. Kept from the patient\'s old Health ID, not checked by a clinician.',
}
const OLD_DATE = '2024-03-02T09:00:00.000Z'
const FROM_OLD = `From the patient’s old Health ID (last updated ${formatWhen(OLD_DATE)})`
const OLD_TERM_SAID = `${FROM_OLD}: “Penicillin”. This medicine is one of the penicillins, the same group. Not checked by a clinician.`
/** A term the patient added later. */
const AMOXIL_TERM = {
  source: 'patient_reported', substance: 'Amoxil', reaction: null, severity: null, matchKind: 'same_medicine',
  message: 'Patient-reported allergy: “Amoxil”. This medicine may be, or may contain, the same medicine. Entered by the patient in their Health ID portal, not checked by a clinician.',
}

const REQUIRED_DETAIL = 'This medicine may match an allergy on the patient\'s record. Check the allergies and give a reason to go ahead.'
const CHANGED_DETAIL = 'The allergy warning changed since it was shown. Check the allergies again and give a reason to go ahead.'
const NOT_ACCEPTED_DETAIL = 'The reason to go ahead after the allergy warning was not accepted. Check the allergies and give a reason to go ahead.'
const MISSING = 'ALLERGY_ACKNOWLEDGEMENT_MISSING'
const REASON_MISSING = 'ALLERGY_ACKNOWLEDGEMENT_REASON_MISSING'
const REASON_INVALID = 'ALLERGY_ACKNOWLEDGEMENT_REASON_INVALID'
const TOKEN_INVALID = 'ALLERGY_WARNING_TOKEN_INVALID'
const TOKEN_STALE = 'ALLERGY_WARNING_TOKEN_STALE'
/** The EHR's own sentence for each refused part (7fbb04aa): never shown, the code is read. */
const REJECTED_SENTENCES: Readonly<Record<string, string>> = {
  [MISSING]: 'Check the allergies and give a reason to go ahead.',
  [REASON_MISSING]: 'Give a reason to go ahead with this medicine.',
  [REASON_INVALID]: 'The reason must be 10 to 500 characters, with at least one word, and no control characters other than new lines.',
  [TOKEN_INVALID]: 'The allergy warning was not identified. Check the allergies again.',
  [TOKEN_STALE]: CHANGED_DETAIL,
}

/** The allergy check's answer: a token on every answer, a match or not. */
function checkAnswer(matches: readonly object[], warningToken: string) {
  return { matches, acknowledgementRequired: matches.length > 0, warningToken }
}

/**
 * The EHR's 409 at 7fbb04aa as the http client gives it: one errors entry per match, the token's, then one per refused
 * part (allergyAcknowledgement.rejected) with its code, the reason's before the token's.
 */
function rejectedRefusal(matches: readonly { message: string }[], token: string, codes: readonly string[]) {
  const detail = codes.includes(TOKEN_STALE) ? CHANGED_DETAIL : codes.length === 1 && codes[0] === MISSING ? REQUIRED_DETAIL : NOT_ACCEPTED_DETAIL
  return new HidApiError(409, detail, {
    code: 'ALLERGY_ACKNOWLEDGEMENT_REQUIRED', detail,
    details: [...matches.map(match => ({ field: 'allergyAcknowledgement', messages: [match.message] })),
      { field: 'allergyAcknowledgement.warningToken', messages: [token] },
      ...codes.map(code => ({ field: 'allergyAcknowledgement.rejected', code, messages: [REJECTED_SENTENCES[code]] }))],
  })
}

/** The first warning (none sent), or, `changed`, a token for another warning (a stale one). */
function allergyRefused(matches: readonly { message: string }[], token: string, changed = false) {
  return rejectedRefusal(matches, token, [changed ? TOKEN_STALE : MISSING])
}

/** The same 409 from an EHR at 76283f57: no refused part named (only the detail, never read, says "changed"). */
function legacyRefused(matches: readonly { message: string }[], token: string, changed = false) {
  const detail = changed ? CHANGED_DETAIL : REQUIRED_DETAIL
  return new HidApiError(409, detail, {
    code: 'ALLERGY_ACKNOWLEDGEMENT_REQUIRED', detail,
    details: [...matches.map(match => ({ field: 'allergyAcknowledgement', messages: [match.message] })),
      { field: 'allergyAcknowledgement.warningToken', messages: [token] }],
  })
}

const REASON_LABEL = 'Why is it safe to go ahead?'
const GOOD_REASON = 'Tolerated amoxicillin in 2025 with no reaction; observe for 30 minutes.'
/** A reason written again, for a warning that changed since the first was read. */
const NEW_REASON = 'Checked the new allergy with the patient; first dose under observation.'
/** The EHR's 400 when it did not accept the acknowledgement (it does not say which part). */
const ACK_400 = () => new HidApiError(400, 'One or more request fields are invalid.', {
  code: 'VALIDATION_FAILED', details: [{ field: 'allergyAcknowledgement', messages: [] }],
})

function warningPanel(name: string) {
  return screen.getByRole('region', { name })
}

function lines(panel: HTMLElement) {
  return within(panel).getAllByRole('listitem').map(item => item.textContent)
}

function tickBox() {
  return screen.getByRole('checkbox', { name: /^I have checked (this allergy|these allergies) with the patient/ }) as HTMLInputElement
}

function ackReason() {
  return screen.getByRole('textbox', { name: REASON_LABEL }) as HTMLTextAreaElement
}

function giveReason(text: string) {
  fireEvent.change(ackReason(), { target: { value: text } })
}

/** Nothing the EHR said in its own words is on the screen. */
function noServerWords() {
  expect(document.body.textContent).not.toContain('Check the allergies')
  expect(document.body.textContent).not.toContain(TOKEN_A)
  expect(document.body.textContent).not.toContain(TOKEN_B)
  for (const sentence of Object.values(REJECTED_SENTENCES)) expect(document.body.textContent).not.toContain(sentence)
}

describe('Allergies on a new prescription (hid-system 0117)', () => {
  const recordedPenicillin = { id: 'a1240000-0000-4000-8000-000000000011', substance: 'Penicillin', reaction: 'Hives',
    severity: 'severe' as const, status: 'active' as const, rowVersion: '1', createdAt: null, enteredInErrorReason: null, recordedHere: true }
  const recordedLatex = { id: 'a1240000-0000-4000-8000-000000000012', substance: 'Latex', reaction: null,
    severity: 'unknown' as const, status: 'active' as const, rowVersion: '1', createdAt: null, enteredInErrorReason: null, recordedHere: false }
  const MEDICINE = 'Amoxicillin 500 mg'
  const SAVE_WARNED = (medicine = MEDICINE) => `${SAVE_RX(medicine)} It may match an allergy. Your reason for going ahead will be saved with it.`

  beforeEach(() => {
    staff.permissions = [...READ_WRITE, 'ehr.note.read']
    api.allergies.mockResolvedValue({ recorded: [recordedPenicillin, recordedLatex], patientReported: { allergies: 'Peanuts', updatedAt: null } })
  })

  async function form() {
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    return screen.findByRole('button', { name: 'Save draft' })
  }

  function fill(medicine = MEDICINE) {
    change('Medication', medicine)
    change('Frequency', 'Three times daily')
    change('Instructions', 'After meals')
  }

  const BODY = { medicationDisplay: MEDICINE, doseQuantity: undefined, doseUnit: undefined, routeCode: undefined,
    frequency: 'Three times daily', instructions: 'After meals', status: 'draft' }

  function sentBody(call: number) {
    return api.createRecord.mock.calls[call]![4] as Record<string, unknown>
  }

  /** Save draft over a warning, the patient confirmed: refused at the form, the tick and the reason each with its own error. */
  async function saveRefused({ tick, reason, count = 1 }: { tick: boolean; reason: string | null; count?: number }) {
    const calls = api.createRecord.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(ALLERGY_GO_AHEAD_ERROR))
    if (tick) {
      expect(screen.getByText(tickError(count))).toBeTruthy()
      expect(tickBox().getAttribute('aria-invalid')).toBe('true')
    } else {
      expect(screen.queryByText(tickError(count))).toBeNull()
      expect(tickBox().getAttribute('aria-invalid')).toBeNull()
    }
    for (const said of [ACK_REASON_SHORT, ACK_REASON_NO_WORD, ACK_REASON_LONG]) {
      if (said === reason) expect(screen.getByText(said)).toBeTruthy()
      else expect(screen.queryByText(said)).toBeNull()
    }
    expect(ackReason().getAttribute('aria-invalid')).toBe(reason ? 'true' : null)
    // The first answer refused takes focus, so its own error is read: the tick, else the reason.
    if (tick) expect(document.activeElement).toBe(tickBox())
    else if (reason) expect(document.activeElement).toBe(ackReason())
    expect(api.createRecord).toHaveBeenCalledTimes(calls)
  }

  it('shows the recorded allergies (the EHR’s order, most serious first) and the patient’s apart, and that no warning is not safe', async () => {
    await form()
    expect(await screen.findByText('Allergies recorded by clinicians: Penicillin (severe: Hives); Latex (severity not known).')).toBeTruthy()
    expect(screen.getByText('Allergies reported by the patient: Peanuts (entered by the patient in their Health ID portal, not clinically verified).')).toBeTruthy()
    expect(screen.getByText(NO_WARNING_NOT_SAFE)).toBeTruthy()
    expect(screen.queryByText(/^Recorded allergies/)).toBeNull()
  })

  it('says that words their old Health ID kept are from there, with that record’s date, above the form and in the warning', async () => {
    api.allergies.mockResolvedValue({ recorded: [], patientReported: { allergies: 'Penicillin', updatedAt: OLD_DATE, fromOldHealthId: true } })
    api.allergyCheck.mockResolvedValue(checkAnswer([OLD_TERM], TOKEN_A))
    await form()
    expect(await screen.findByText(`${FROM_OLD}, not checked by a clinician: Penicillin`)).toBeTruthy()
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    const panel = await screen.findByRole('region', { name: `Allergy warning for ${MEDICINE}` })
    await waitFor(() => expect(lines(panel)).toEqual([OLD_TERM_SAID]))
    expect(document.body.textContent).not.toMatch(/patient-reported|reported by the patient|entered by the patient/i)
  })

  it('says the allergies could not be loaded when one recorded allergy can’t be read, never the rest as if they were all (L9)', async () => {
    // The real parser: Latex's entry has no version, so the whole list is unread.
    api.allergies.mockImplementationOnce(async () => parseAllergyList({
      recorded: [recordedPenicillin, { ...recordedLatex, rowVersion: undefined }], patientReported: { allergies: 'Peanuts', updatedAt: null } }))
    await form()
    expect(await screen.findByText(ALLERGIES_UNREAD)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Allergies recorded by clinicians|Penicillin \(severe|: none\./)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Allergies recorded by clinicians: Penicillin (severe: Hives); Latex (severity not known).')).toBeTruthy()
  })

  it('warns before saving, titles a severe match, and saves only with the tick and a real reason, sending { reason, warningToken }', async () => {
    api.allergyCheck.mockResolvedValue(checkAnswer([MILD_PENICILLIN, AUGMENTIN_TERM, SEVERE_PENICILLIN], TOKEN_A))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_GO_AHEAD_ERROR)
    expect(api.allergyCheck).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: MEDICINE })
    expect(api.createRecord).not.toHaveBeenCalled()
    // The EHR's sentences whole, the most serious first; a grouped line is one line; nothing is added beside them.
    const panel = warningPanel(`Severe allergy warning for ${MEDICINE}`)
    expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message, MILD_PENICILLIN.message, AUGMENTIN_TERM.message])
    expect(within(panel).queryByText('Severe')).toBeNull()
    expect(within(panel).queryByText(/Reaction:/)).toBeNull()
    expect(tickBox().checked).toBe(false)
    expect(screen.getByRole('checkbox', { name: tickLabel(MEDICINE, 3) })).toBeTruthy()
    expect(ackReason().tagName).toBe('TEXTAREA')
    expect(screen.getByText(ACK_REASON_HINT)).toBeTruthy()
    noServerWords()

    // The tick and the reason are each required, each with its own error; a reason needs 10 characters and a real word.
    await saveRefused({ tick: true, reason: ACK_REASON_SHORT, count: 3 })
    fireEvent.click(tickBox())
    await saveRefused({ tick: false, reason: ACK_REASON_SHORT, count: 3 })
    giveReason('ok')
    await saveRefused({ tick: false, reason: ACK_REASON_SHORT, count: 3 })
    giveReason('1234567890')
    await saveRefused({ tick: false, reason: ACK_REASON_NO_WORD, count: 3 })
    giveReason('ok ok ok ok ok')
    await saveRefused({ tick: false, reason: ACK_REASON_NO_WORD, count: 3 })
    giveReason(`Tolerated ${'x'.repeat(491)}`)
    await saveRefused({ tick: false, reason: ACK_REASON_LONG, count: 3 })
    fireEvent.click(tickBox())
    giveReason(`  ${GOOD_REASON}  `)
    await saveRefused({ tick: true, reason: null, count: 3 })

    fireEvent.click(tickBox())
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(sentBody(0)).toEqual({ ...BODY, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_A } })
    expect(api.allergyCheck).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
  })

  it('sends no acknowledgement when the check finds nothing, though its answer has a token', async () => {
    api.allergyCheck.mockResolvedValue(checkAnswer([], TOKEN_A))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(sentBody(0)).toEqual(BODY)
    expect('allergyAcknowledgement' in sentBody(0)).toBe(false)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
  })

  it('drops the warning, the tick, the reason and the token as soon as the medicine is edited, and checks the new one', async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_A))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    expect(await screen.findByRole('region', { name: `Severe allergy warning for ${MEDICINE}` })).toBeTruthy()
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    // Spaces round the name are the same medicine: the warning stays.
    change('Medication', `${MEDICINE} `)
    expect(tickBox().checked).toBe(true)
    // Another medicine: gone at once, before anything is saved.
    change('Medication', 'Paracetamol 500 mg')
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    expect(screen.queryByRole('textbox', { name: REASON_LABEL })).toBeNull()
    // Back to the first medicine: nothing comes back; it is checked again.
    change('Medication', MEDICINE)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    change('Medication', 'Paracetamol 500 mg')
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([], TOKEN_C))
    fireEvent.click(save)
    await confirmPatient(SAVE_RX('Paracetamol 500 mg'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(api.allergyCheck).toHaveBeenCalledTimes(2)
    expect(api.allergyCheck).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: 'Paracetamol 500 mg' })
    expect(sentBody(0)).toEqual({ ...BODY, medicationDisplay: 'Paracetamol 500 mg' })
  })

  it('never shows a late answer for a medicine since changed, and saves nothing on it', async () => {
    let answer: (value: unknown) => void = () => undefined
    api.allergyCheck.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.allergyCheck).toHaveBeenCalledTimes(1))
    // The prescriber changes the medicine while the first is still being checked; then its answer comes.
    change('Medication', 'Paracetamol 500 mg')
    await act(async () => { answer(checkAnswer([SEVERE_PENICILLIN], TOKEN_A)) })
    expect((await screen.findByRole('alert')).textContent).toBe(MEDICINE_CHANGED_ERROR)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    expect(api.createRecord).not.toHaveBeenCalled()
    // Saved again, the new medicine is checked, and saved with no acknowledgement.
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([], TOKEN_C))
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_RX('Paracetamol 500 mg'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(api.allergyCheck).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: 'Paracetamol 500 mg' })
    expect(sentBody(0)).toEqual({ ...BODY, medicationDisplay: 'Paracetamol 500 mg' })
  })

  it('on a 409 that says the warning changed since it was shown: the new warning, the box unticked, and the retry with the new token', async () => {
    api.allergyCheck
      .mockResolvedValueOnce(checkAnswer([MILD_PENICILLIN], TOKEN_A))
      .mockResolvedValueOnce(checkAnswer([MILD_PENICILLIN, SEVERE_PENICILLIN], TOKEN_B))
    api.createRecord.mockRejectedValueOnce(allergyRefused([MILD_PENICILLIN, SEVERE_PENICILLIN], TOKEN_B, true))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    expect(await screen.findByRole('region', { name: `Allergy warning for ${MEDICINE}` })).toBeTruthy()
    expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHANGED_ERROR)
    expect(sentBody(0).allergyAcknowledgement).toEqual({ reason: GOOD_REASON, warningToken: TOKEN_A })
    // The new warning (from the check run after it, for each line's severity), said to have changed; the box unticked.
    const panel = warningPanel(`Severe allergy warning for ${MEDICINE}`)
    expect(within(panel).getByText(ALLERGY_WARNING_CHANGED)).toBeTruthy()
    expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message, MILD_PENICILLIN.message])
    expect(tickBox().checked).toBe(false)
    // The reason was written for the older warning: emptied, to be written for this one (Ola, bypass #3).
    expect(ackReason().value).toBe('')
    expect(api.allergyCheck).toHaveBeenCalledTimes(2)
    noServerWords()
    expect(document.body.textContent).not.toContain(CHANGED_DETAIL)
    // Unticked and with no reason, it is refused at the form; ticked again with a reason, it goes with the new token.
    await saveRefused({ tick: true, reason: ACK_REASON_SHORT, count: 2 })
    fireEvent.click(tickBox())
    giveReason(NEW_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(2))
    expect(sentBody(1).allergyAcknowledgement).toEqual({ reason: NEW_REASON, warningToken: TOKEN_B })
    // Another body is another create (the EHR's digest covers the acknowledgement).
    expect(api.createRecord.mock.calls[1]![5]).not.toBe(api.createRecord.mock.calls[0]![5])
    expect(api.allergyCheck).toHaveBeenCalledTimes(2)
  })

  it('says when the check could not run, saving nothing; the same medicine saved again goes ahead for the EHR to check', async () => {
    const reports = listenForReports()
    api.allergyCheck.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'UPSTREAM_UNAVAILABLE' }))
    api.createRecord.mockResolvedValueOnce({})
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHECK_FAILED_ERROR)
    expect(api.createRecord).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    // A server failure (the gateway's 503) is counted by the backend and AWS: said on screen, never reported from here.
    expect(reports.tags()).toEqual([])
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect('allergyAcknowledgement' in sentBody(0)).toBe(false)
    expect(api.allergyCheck).toHaveBeenCalledTimes(2)
    reports.stop()
  })

  it('stops again for another medicine whose check could not run, and never for the 404 of an EHR with no check', async () => {
    const reports = listenForReports()
    api.allergyCheck.mockRejectedValueOnce(new TypeError('The allergy check could not be read.'))
    api.createRecord.mockResolvedValue({})
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHECK_FAILED_ERROR)
    // An answer that could not be read has no status: the code alone, and nothing of the medicine or the patient.
    expect(reports.tags()).toEqual([{ build: 'test', route: '/', code: 'ALLERGY_CHECK_FAILED' }])
    // Another medicine whose check could not run stops again (a server failure: said, not reported).
    api.allergyCheck.mockRejectedValueOnce(new HidApiError(500, 'Server error'))
    fill('Paracetamol 500 mg')
    fireEvent.click(save)
    await confirmPatient(SAVE_RX('Paracetamol 500 mg'), 'Save prescription')
    await waitFor(() => expect(api.allergyCheck).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(ALLERGY_CHECK_FAILED_ERROR))
    expect(reports.tags()).toHaveLength(1)
    expect(api.createRecord).not.toHaveBeenCalled()
    // A 404 with no code of its own is an EHR before 0117: no check, saved as before, and reported only as a check not
    // offered, so a route lost in a deploy is heard of.
    fireEvent.click(save)
    await confirmPatient(SAVE_RX('Paracetamol 500 mg'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(reports.tags()).toHaveLength(2)
    expect(reports.tags()[1]).toEqual({ build: 'test', route: '/', code: 'ALLERGY_CHECK_NOT_OFFERED', status: '404' })
    reports.stop()
  })

  it('stops again when a check that ran is followed by one that could not, though nothing was saved in between', async () => {
    const reports = listenForReports()
    api.allergyCheck
      .mockRejectedValueOnce(new HidApiError(503, 'Unavailable'))
      .mockResolvedValueOnce(checkAnswer([], TOKEN_A))
      .mockRejectedValueOnce(new HidApiError(503, 'Unavailable'))
    api.createRecord.mockRejectedValueOnce(new HidApiError(400, 'One or more request fields are invalid.'))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHECK_FAILED_ERROR)
    expect(api.createRecord).not.toHaveBeenCalled()
    // The check runs this time and finds nothing; the save itself is refused, so nothing is saved.
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).not.toBe(ALLERGY_CHECK_FAILED_ERROR))
    // The same medicine whose check fails again is stopped and told again, not left to go ahead unchecked.
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.allergyCheck).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(ALLERGY_CHECK_FAILED_ERROR))
    expect(api.createRecord).toHaveBeenCalledTimes(1)
    reports.stop()
  })

  it('takes a 404 that names a record as a check that could not run, and tells again after a save', async () => {
    const reports = listenForReports()
    api.allergyCheck.mockRejectedValue(new HidApiError(404, 'Not found', { code: 'PATIENT_NOT_FOUND' }))
    api.createRecord.mockResolvedValue({})
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHECK_FAILED_ERROR)
    expect(reports.tags()).toEqual([expect.objectContaining({ code: 'ALLERGY_CHECK_FAILED', status: '404' })])
    expect(api.createRecord).not.toHaveBeenCalled()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    // A second prescription of the same medicine in the same form, whose check fails too, is stopped and told again.
    await screen.findByText(/saved/i)
    fill()
    fireEvent.click(await screen.findByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.allergyCheck).toHaveBeenCalledTimes(3))
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHECK_FAILED_ERROR)
    expect(api.createRecord).toHaveBeenCalledTimes(1)
    reports.stop()
  })

  it('on a 409 when the check could not be read: the EHR’s own sentences, the severe title from them, and their token', async () => {
    api.allergyCheck.mockRejectedValue(new HidApiError(503, 'Unavailable'))
    api.createRecord.mockRejectedValueOnce(allergyRefused([AUGMENTIN_TERM, SEVERE_PENICILLIN], TOKEN_B))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    // The check that could not run is said first; the same medicine saved again goes to the EHR, which warns.
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHECK_FAILED_ERROR)
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(ALLERGY_GO_AHEAD_ERROR))
    expect('allergyAcknowledgement' in sentBody(0)).toBe(false)
    const panel = warningPanel(`Severe allergy warning for ${MEDICINE}`)
    // In the EHR's order (a 409 alone gives nothing to order them by); not said to have changed (none was sent).
    expect(lines(panel)).toEqual([AUGMENTIN_TERM.message, SEVERE_PENICILLIN.message])
    expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
    noServerWords()
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(2))
    expect(sentBody(1).allergyAcknowledgement).toEqual({ reason: GOOD_REASON, warningToken: TOKEN_B })
  })

  it('says on the reason when the EHR did not accept it, keeping the warning', async () => {
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_A))
    api.createRecord.mockRejectedValueOnce(new HidApiError(400, 'One or more request fields are invalid.', {
      code: 'VALIDATION_FAILED', details: [{ field: 'allergyAcknowledgement', messages: [] }],
    }))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await screen.findByRole('region', { name: `Severe allergy warning for ${MEDICINE}` })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ACK_REFUSED_ERROR)
    expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
    expect(ackReason().getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('region', { name: `Severe allergy warning for ${MEDICINE}` })).toBeTruthy()
    expect(document.body.textContent).not.toContain('request fields are invalid')
  })

  it('saves as before when the EHR has no allergy check (404, before 0117), sending no acknowledgement', async () => {
    api.allergies.mockRejectedValue(new HidApiError(404, 'Cannot GET', { code: 'NOT_FOUND' }))
    api.allergyCheck.mockRejectedValue(new HidApiError(404, 'Cannot POST', { code: 'NOT_FOUND' }))
    const save = await form()
    expect(await screen.findByText(`${NOTHING_REPORTED} Confirm allergies with the patient.`)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/None recorded|recorded by clinicians/)
    // The EHR checks nothing here, so the form does not say it does.
    expect(screen.queryByText(NO_WARNING_NOT_SAFE)).toBeNull()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(sentBody(0)).toEqual(BODY)
    expect('allergyAcknowledgement' in sentBody(0)).toBe(false)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
  })

  it('never shows a late 409 for a medicine since changed: nothing is shown or acknowledged, and the new medicine is checked', async () => {
    let refuse: (reason: unknown) => void = () => undefined
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([], TOKEN_A)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    api.createRecord.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject }))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    // The prescriber changes the medicine while the save is out; then the EHR refuses it for the first medicine.
    change('Medication', 'Paracetamol 500 mg')
    await act(async () => { refuse(allergyRefused([SEVERE_PENICILLIN], TOKEN_B)) })
    expect((await screen.findByRole('alert')).textContent).toBe(MEDICINE_CHANGED_ERROR)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    expect(document.body.textContent).not.toContain(`for ${MEDICINE}`)
    // Saved again: the new medicine is checked, and saved with no acknowledgement (no token of the old one).
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([], TOKEN_C))
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_RX('Paracetamol 500 mg'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(2))
    expect(api.allergyCheck).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: 'Paracetamol 500 mg' })
    expect(sentBody(1)).toEqual({ ...BODY, medicationDisplay: 'Paracetamol 500 mg' })
  })

  it('on a 409 with no token it can read, and no check after it: says the warning could not be loaded, drops the old one, and sends no old token', async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_A)).mockRejectedValue(new HidApiError(503, 'Unavailable'))
    // The EHR's 409 with its sentences but no allergyAcknowledgement.warningToken entry.
    api.createRecord.mockRejectedValueOnce(new HidApiError(409, REQUIRED_DETAIL, {
      code: 'ALLERGY_ACKNOWLEDGEMENT_REQUIRED', detail: REQUIRED_DETAIL,
      details: [{ field: 'allergyAcknowledgement', messages: [SEVERE_PENICILLIN.message] }],
    }))
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await screen.findByRole('region', { name: `Severe allergy warning for ${MEDICINE}` })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_WARNING_UNREAD)
    expect(sentBody(0).allergyAcknowledgement).toEqual({ reason: GOOD_REASON, warningToken: TOKEN_A })
    // The older warning, its tick, reason and token are gone: none of them can be sent again.
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    noServerWords()
    // The next save checks again (it fails) and goes with no acknowledgement, for the EHR to warn afresh.
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(2))
    expect('allergyAcknowledgement' in sentBody(1)).toBe(false)
  })

  it('a save over a warning that comes back with no id clears the form and the warning, ready for the next prescription', async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_A))
    api.createRecord.mockResolvedValueOnce({})
    const save = await form()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await screen.findByRole('region', { name: `Severe allergy warning for ${MEDICINE}` })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    expect(await screen.findByText('Clinical record saved.')).toBeTruthy()
    expect(sentBody(0).allergyAcknowledgement).toEqual({ reason: GOOD_REASON, warningToken: TOKEN_A })
    expect(field('Medication').value).toBe('')
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    expect(screen.queryByRole('textbox', { name: REASON_LABEL })).toBeNull()
    // The next prescription is checked afresh, and saved with no acknowledgement when nothing matches.
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([], TOKEN_C))
    fill('Paracetamol 500 mg')
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_RX('Paracetamol 500 mg'), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(2))
    expect(sentBody(1)).toEqual({ ...BODY, medicationDisplay: 'Paracetamol 500 mg' })
  })

  it('reads the allergies above the form again whenever a warning is shown, so they never miss one the warning names', async () => {
    api.allergies
      .mockResolvedValueOnce({ recorded: [recordedLatex], patientReported: { allergies: null, updatedAt: null } })
      .mockResolvedValueOnce({ recorded: [recordedPenicillin, recordedLatex], patientReported: { allergies: null, updatedAt: null } })
      .mockResolvedValueOnce({ recorded: [recordedPenicillin, recordedLatex], patientReported: { allergies: 'Augmentin', updatedAt: null } })
    api.allergyCheck
      .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_A))
      .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_B))
    api.createRecord.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_B, true))
    const save = await form()
    expect(await screen.findByText('Allergies recorded by clinicians: Latex (severity not known).')).toBeTruthy()
    fill()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    // The warning from the check: the allergy recorded since the form opened is in the lines too.
    await screen.findByRole('region', { name: `Severe allergy warning for ${MEDICINE}` })
    expect(await screen.findByText('Allergies recorded by clinicians: Penicillin (severe: Hives); Latex (severity not known).')).toBeTruthy()
    expect(api.allergies).toHaveBeenCalledTimes(2)
    // The warning from the EHR's 409: read again too.
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await confirmPatient(SAVE_WARNED(), 'Save prescription')
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHANGED_ERROR)
    expect(await screen.findByText('Allergies reported by the patient: Augmentin (entered by the patient in their Health ID portal, not clinically verified).')).toBeTruthy()
    expect(api.allergies).toHaveBeenCalledTimes(3)
  })

  describe('the part the EHR refused (7fbb04aa: allergyAcknowledgement.rejected, read by its code)', () => {
    /** The check's warning, ticked, with a reason, saved; the save refused with `refusal`. Answers the form's error. */
    async function saveOver(refusal: HidApiError) {
      api.createRecord.mockRejectedValueOnce(refusal)
      const save = await form()
      fill()
      fireEvent.click(save)
      await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
      await screen.findByRole('region', { name: `Severe allergy warning for ${MEDICINE}` })
      fireEvent.click(tickBox())
      giveReason(GOOD_REASON)
      fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
      await confirmPatient(SAVE_WARNED(), 'Save prescription')
      await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
      expect(sentBody(0).allergyAcknowledgement).toEqual({ reason: GOOD_REASON, warningToken: TOKEN_A })
      return (await screen.findByRole('alert')).textContent
    }

    async function saveAgain(count: number) {
      fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
      await confirmPatient(SAVE_WARNED(), 'Save prescription')
      await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(count))
    }

    it.each([
      [REASON_INVALID, ACK_NOT_ACCEPTED],
      [REASON_MISSING, ACK_REASON_SHORT],
    ])('%s: the warning did not change, so it stays ticked with its token; the reason as written is marked and takes focus', async (code, said) => {
      api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_A))
      expect(await saveOver(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_A, [code]))).toBe(ACK_REFUSED_ERROR)
      const panel = warningPanel(`Severe allergy warning for ${MEDICINE}`)
      expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message])
      // Not "changed": the reason was refused, not the warning.
      expect(within(panel).queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
      expect(tickBox().checked).toBe(true)
      expect(ackReason().value).toBe(GOOD_REASON)
      expect(screen.getByText(said)).toBeTruthy()
      expect(ackReason().getAttribute('aria-invalid')).toBe('true')
      expect(document.activeElement).toBe(ackReason())
      expect(tickBox().getAttribute('aria-invalid')).toBeNull()
      // Nothing is checked again: the warning shown is the EHR's current one.
      expect(api.allergyCheck).toHaveBeenCalledTimes(1)
      noServerWords()
      giveReason(NEW_REASON)
      await saveAgain(2)
      expect(sentBody(1).allergyAcknowledgement).toEqual({ reason: NEW_REASON, warningToken: TOKEN_A })
    })

    it(`${TOKEN_INVALID}: the warning stays, with the 409’s token, unticked; the reason stays, and the prescriber is asked to tick again`, async () => {
      api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_A)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
      expect(await saveOver(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_B, [TOKEN_INVALID]))).toBe(ALLERGY_TICK_AGAIN_ERROR)
      const panel = warningPanel(`Severe allergy warning for ${MEDICINE}`)
      expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message])
      expect(within(panel).queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
      expect(tickBox().checked).toBe(false)
      expect(ackReason().value).toBe(GOOD_REASON)
      expect(ackReason().getAttribute('aria-invalid')).toBeNull()
      noServerWords()
      fireEvent.click(tickBox())
      await saveAgain(2)
      expect(sentBody(1).allergyAcknowledgement).toEqual({ reason: GOOD_REASON, warningToken: TOKEN_B })
    })

    it(`${TOKEN_INVALID} for the very warning ticked (the same token again): the box is unticked all the same`, async () => {
      // The page sends only a token it was given, so a refusal for it names the same warning: nothing but the refusal
      // itself unticks the box here.
      api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_A))
      expect(await saveOver(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_A, [TOKEN_INVALID]))).toBe(ALLERGY_TICK_AGAIN_ERROR)
      expect(lines(warningPanel(`Severe allergy warning for ${MEDICINE}`))).toEqual([SEVERE_PENICILLIN.message])
      expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
      expect(tickBox().checked).toBe(false)
      expect(ackReason().value).toBe(GOOD_REASON)
      fireEvent.click(tickBox())
      await saveAgain(2)
      expect(sentBody(1).allergyAcknowledgement).toEqual({ reason: GOOD_REASON, warningToken: TOKEN_A })
    })

    it('a reason and a token refused together: unticked, the reason kept and marked, and both said', async () => {
      api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_A)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
      expect(await saveOver(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_B, [REASON_INVALID, TOKEN_INVALID]))).toBe(ALLERGY_TICK_AND_REASON_ERROR)
      expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
      expect(tickBox().checked).toBe(false)
      expect(ackReason().value).toBe(GOOD_REASON)
      expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
      expect(document.activeElement).toBe(ackReason())
      noServerWords()
      fireEvent.click(tickBox())
      giveReason(NEW_REASON)
      await saveAgain(2)
      expect(sentBody(1).allergyAcknowledgement).toEqual({ reason: NEW_REASON, warningToken: TOKEN_B })
    })

    it(`${TOKEN_STALE} wins over a reason refused with it: the new warning, said to have changed, unticked, and the reason emptied`, async () => {
      api.allergyCheck
        .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_A))
        .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_B))
      expect(await saveOver(rejectedRefusal([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_B, [REASON_INVALID, TOKEN_STALE]))).toBe(ALLERGY_CHANGED_ERROR)
      const panel = warningPanel(`Severe allergy warning for ${MEDICINE}`)
      expect(within(panel).getByText(ALLERGY_WARNING_CHANGED)).toBeTruthy()
      expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message, AUGMENTIN_TERM.message])
      expect(tickBox().checked).toBe(false)
      expect(ackReason().value).toBe('')
      expect(screen.queryByText(ACK_NOT_ACCEPTED)).toBeNull()
      noServerWords()
      fireEvent.click(tickBox())
      giveReason(NEW_REASON)
      await saveAgain(2)
      expect(sentBody(1).allergyAcknowledgement).toEqual({ reason: NEW_REASON, warningToken: TOKEN_B })
    })

    it('from an EHR at 76283f57 (no refused part named): a refused save that carried a reason reads as changed, as before', async () => {
      api.allergyCheck
        .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_A))
        .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_B))
      expect(await saveOver(legacyRefused([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_B, true))).toBe(ALLERGY_CHANGED_ERROR)
      expect(within(warningPanel(`Severe allergy warning for ${MEDICINE}`)).getByText(ALLERGY_WARNING_CHANGED)).toBeTruthy()
      expect(tickBox().checked).toBe(false)
      expect(ackReason().value).toBe('')
      fireEvent.click(tickBox())
      giveReason(NEW_REASON)
      await saveAgain(2)
      expect(sentBody(1).allergyAcknowledgement).toEqual({ reason: NEW_REASON, warningToken: TOKEN_B })
    })
  })
})

describe('Allergies on Activate and Resume (hid-system 0117)', () => {
  const CHANGE = { expectedRowVersion: 1, changeReason: 'Treatment starts today', status: 'active' }

  function submitStatus() {
    fireEvent.submit(field('Reason for change').closest('form')!)
  }

  function patched(call: number) {
    return api.updateRecord.mock.calls[call]![5] as Record<string, unknown>
  }

  it('Activate: sent first with no acknowledgement; on the EHR’s 409 the warning, then the same change with the tick, a reason and its token', async () => {
    api.updateRecord.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B))
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    submitStatus()
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_GO_AHEAD_ERROR)
    // Not checked first: the EHR knows the reasons already given for this prescription; the check does not.
    expect(patched(0)).toEqual(CHANGE)
    expect(api.updateRecord.mock.invocationCallOrder[0]!).toBeLessThan(api.allergyCheck.mock.invocationCallOrder[0]!)
    // The check is run for the medicine the prescription holds, for the title and the order of the lines.
    expect(api.allergyCheck).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: 'Amoxicillin' })
    const panel = warningPanel('Severe allergy warning for Amoxicillin')
    expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message])
    expect(document.activeElement).toBe(within(panel).getByRole('heading', { level: 3 }))
    // The reason for the change and the reason to go ahead are apart.
    expect(field('Reason for change').value).toBe('Treatment starts today')
    expect(ackReason().value).toBe('')
    noServerWords()

    // Without the tick and a reason, nothing is sent; the tick takes focus, then the reason, each read with its error.
    submitStatus()
    await waitFor(() => expect(screen.getByText(tickError(1))).toBeTruthy())
    expect(screen.getByText(ACK_REASON_SHORT)).toBeTruthy()
    expect(document.activeElement).toBe(tickBox())
    expect(api.updateRecord).toHaveBeenCalledTimes(1)
    giveReason('1234567890')
    fireEvent.click(tickBox())
    submitStatus()
    await waitFor(() => expect(screen.getByText(ACK_REASON_NO_WORD)).toBeTruthy())
    expect(screen.queryByText(tickError(1))).toBeNull()
    expect(document.activeElement).toBe(ackReason())
    expect(api.updateRecord).toHaveBeenCalledTimes(1)

    giveReason(GOOD_REASON)
    setLists([prescription({ status: 'active', rowVersion: 2 })], [])
    submitStatus()
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(patched(1)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
    expect(await screen.findByRole('button', { name: 'Put on hold' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
  })

  it('Activate after the patient added a term to their own text: warned for it, and warned again, unticked, when it changed before the retry', async () => {
    // The recorded allergy was acknowledged when the draft was saved; the patient wrote "Augmentin" since, then "Amoxil".
    api.updateRecord
      .mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_B))
      .mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN, AUGMENTIN_TERM, AMOXIL_TERM], TOKEN_C, true))
    api.allergyCheck
      .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_B))
      .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN, AUGMENTIN_TERM, AMOXIL_TERM], TOKEN_C))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    submitStatus()
    const panel = await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message, AUGMENTIN_TERM.message])
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    submitStatus()
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHANGED_ERROR)
    expect(patched(1)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
    const changed = warningPanel('Severe allergy warning for Amoxicillin')
    expect(within(changed).getByText(ALLERGY_WARNING_CHANGED)).toBeTruthy()
    expect(lines(changed)).toEqual([SEVERE_PENICILLIN.message, AUGMENTIN_TERM.message, AMOXIL_TERM.message])
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe('')
    expect(field('Reason for change').value).toBe('Treatment starts today')
    expect(document.body.textContent).not.toContain(CHANGED_DETAIL)
    fireEvent.click(tickBox())
    giveReason(NEW_REASON)
    setLists([prescription({ status: 'active', rowVersion: 2 })], [])
    submitStatus()
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(patched(2)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: NEW_REASON, warningToken: TOKEN_C } })
  })

  it('Resume (on hold): the warning from the 409 alone when the check fails, Pharmacy’s notice kept, then resumed with the reason', async () => {
    setLists([prescription({ status: 'on_hold', rowVersion: 4 })], [])
    api.updateRecord.mockRejectedValueOnce(allergyRefused([AUGMENTIN_TERM], TOKEN_B))
    api.allergyCheck.mockRejectedValue(new HidApiError(503, 'Unavailable'))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(screen.getByText(PHARMACY_NOT_TOLD)).toBeTruthy()
    change('Reason for change', 'Results are back')
    submitStatus()
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_GO_AHEAD_ERROR)
    expect(patched(0)).toEqual({ expectedRowVersion: 4, changeReason: 'Results are back', status: 'active' })
    // A patient-reported line is never "severe".
    expect(lines(warningPanel('Allergy warning for Amoxicillin'))).toEqual([AUGMENTIN_TERM.message])
    expect(screen.getByText(PHARMACY_NOT_TOLD)).toBeTruthy()
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    setLists([prescription({ status: 'active', rowVersion: 5 })], [])
    submitStatus()
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(patched(1)).toEqual({ expectedRowVersion: 4, changeReason: 'Results are back', status: 'active',
      allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
  })

  it('closing the form after the warning leaves the order as it was, and the form opened again has no warning', async () => {
    api.updateRecord.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B))
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await openOrder('pharmacy', RX)
    const activate = screen.getByRole('button', { name: 'Activate' })
    fireEvent.click(activate)
    change('Reason for change', 'Treatment starts today')
    submitStatus()
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(activate)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    expect(api.updateRecord).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Draft')).toBeTruthy()
    // Opened again: no warning, and the change is sent first with no acknowledgement.
    fireEvent.click(activate)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    change('Reason for change', 'Treatment starts today')
    submitStatus()
    await waitFor(() => expect(api.updateRecord).toHaveBeenCalledTimes(2))
    expect(patched(1)).toEqual(CHANGE)
  })

  it('says on the reason when the EHR did not accept it (400), keeping the warning, the tick and both reasons', async () => {
    api.updateRecord.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B)).mockRejectedValueOnce(ACK_400())
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    submitStatus()
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    submitStatus()
    expect((await screen.findByRole('alert')).textContent).toBe(ACK_REFUSED_ERROR)
    expect(patched(1)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
    // The reason is marked, with its own words, and takes focus; the tick has no error.
    expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
    expect(ackReason().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(ackReason())
    expect(tickBox().getAttribute('aria-invalid')).toBeNull()
    expect(tickBox().checked).toBe(true)
    expect(screen.getByRole('region', { name: 'Severe allergy warning for Amoxicillin' })).toBeTruthy()
    expect(field('Reason for change').value).toBe('Treatment starts today')
    expect(screen.getByText('Draft')).toBeTruthy()
    expect(document.body.textContent).not.toContain('request fields are invalid')
    expect(document.body.textContent).not.toContain('Status could not be changed')
    noServerWords()
  })

  it('checks the medicine the prescription holds with its code, and sends again with that check’s token', async () => {
    setLists([prescription({ medicationCode: '723' })], [])
    api.updateRecord.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_A))
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    submitStatus()
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    // The EHR's token covers the medicine's text and code: a check without the code would give another token.
    expect(api.allergyCheck).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: 'Amoxicillin', medicationCode: '723' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    setLists([prescription({ status: 'active', rowVersion: 2, medicationCode: '723' })], [])
    submitStatus()
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(patched(1)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
  })

  it('sends no acknowledgement with any other change, and checks nothing', async () => {
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    change('Reason for change', 'Waiting for results')
    submitStatus()
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(patched(0)).toEqual({ expectedRowVersion: 3, changeReason: 'Waiting for results', status: 'on_hold' })
    expect(api.allergyCheck).not.toHaveBeenCalled()
  })

  /** Activate refused with the first warning (`first`), then sent again ticked with a reason and refused with `second`. */
  async function activateAgain(second: HidApiError, said: string, first = allergyRefused([SEVERE_PENICILLIN], TOKEN_B)) {
    api.updateRecord.mockRejectedValueOnce(first).mockRejectedValueOnce(second)
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    submitStatus()
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    submitStatus()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(said))
    expect(patched(1)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
  }

  it(`Activate refused for its reason alone (${REASON_INVALID}): the warning, the tick and both reasons stay, the reason is marked, and nothing is checked again`, async () => {
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await activateAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_B, [REASON_INVALID]), ACK_REFUSED_ERROR)
    expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
    expect(ackReason().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(ackReason())
    expect(tickBox().checked).toBe(true)
    expect(ackReason().value).toBe(GOOD_REASON)
    expect(field('Reason for change').value).toBe('Treatment starts today')
    expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
    expect(api.allergyCheck).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Draft')).toBeTruthy()
    noServerWords()
    giveReason(NEW_REASON)
    setLists([prescription({ status: 'active', rowVersion: 2 })], [])
    submitStatus()
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(patched(2)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: NEW_REASON, warningToken: TOKEN_B } })
  })

  it(`Activate refused for its token (${TOKEN_INVALID}): the warning stays with the 409’s token, unticked, the reason kept; ticked again it goes`, async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_C))
    await activateAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_C, [TOKEN_INVALID]), ALLERGY_TICK_AGAIN_ERROR)
    expect(lines(warningPanel('Severe allergy warning for Amoxicillin'))).toEqual([SEVERE_PENICILLIN.message])
    expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe(GOOD_REASON)
    expect(ackReason().getAttribute('aria-invalid')).toBeNull()
    noServerWords()
    fireEvent.click(tickBox())
    setLists([prescription({ status: 'active', rowVersion: 2 })], [])
    submitStatus()
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(patched(2)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_C } })
  })

  it(`Activate refused for its token (${TOKEN_INVALID}) with the same token as the warning ticked: unticked all the same`, async () => {
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await activateAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_B, [TOKEN_INVALID]), ALLERGY_TICK_AGAIN_ERROR)
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe(GOOD_REASON)
    fireEvent.click(tickBox())
    setLists([prescription({ status: 'active', rowVersion: 2 })], [])
    submitStatus()
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(patched(2)).toEqual({ ...CHANGE, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
  })

  it(`Activate refused for its reason and its token (${REASON_MISSING} and ${TOKEN_INVALID}): unticked, the reason kept and marked, both said`, async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_C))
    await activateAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_C, [REASON_MISSING, TOKEN_INVALID]), ALLERGY_TICK_AND_REASON_ERROR)
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe(GOOD_REASON)
    expect(screen.getByText(ACK_REASON_SHORT)).toBeTruthy()
    expect(document.activeElement).toBe(ackReason())
    expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
    noServerWords()
  })

  it('Activate on an EHR at 76283f57 (no refused part named): refused with a reason, it reads as changed, as before', async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_C))
    await activateAgain(legacyRefused([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_C, true), ALLERGY_CHANGED_ERROR, legacyRefused([SEVERE_PENICILLIN], TOKEN_B))
    expect(within(warningPanel('Severe allergy warning for Amoxicillin')).getByText(ALLERGY_WARNING_CHANGED)).toBeTruthy()
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe('')
  })
})

describe('Allergies on sending a prescription, a draft or an active one, to another pharmacy (hid-system 0117)', () => {
  const SENT = { expectedRowVersion: 1, receivingFacilityId: PHARMACY_ID, attestationTextVersion: 'order-route-prescription-attestation-v1' }

  beforeEach(() => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([prescription({ orderRoute: null })], [], { crossFacilityOrders: true })
  })

  async function sendForm() {
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to a pharmacy' }))
    change('Search for the pharmacy', 'Demo Pharmacy')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('radio', { name: /^Demo Pharmacy/ }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm that Patient One agreed/ }))
  }

  function sent(call: number) {
    return routes.send.mock.calls[call]![5] as Record<string, unknown>
  }

  it('on the EHR’s 409 for a term the patient added after the draft: the warning in the send form, then the same send, same key, with the reason', async () => {
    routes.send.mockRejectedValueOnce(allergyRefused([AUGMENTIN_TERM], TOKEN_B)).mockResolvedValueOnce({})
    api.allergyCheck.mockResolvedValue(checkAnswer([AUGMENTIN_TERM], TOKEN_B))
    await sendForm()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_GO_AHEAD_ERROR)
    // Sent first with no acknowledgement; the check comes after, for the medicine the prescription holds.
    expect(sent(0)).toEqual(SENT)
    expect(routes.send.mock.invocationCallOrder[0]!).toBeLessThan(api.allergyCheck.mock.invocationCallOrder[0]!)
    expect(api.allergyCheck).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: 'Amoxicillin' })
    const panel = warningPanel('Allergy warning for Amoxicillin')
    expect(lines(panel)).toEqual([AUGMENTIN_TERM.message])
    // The send form stays open; the order is not read again, and nothing says it was not sent "as it is".
    expect(screen.getByRole('button', { name: 'Send to Demo Pharmacy' })).toBeTruthy()
    expect(screen.queryByText(/could not be sent/)).toBeNull()
    noServerWords()

    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await waitFor(() => expect(screen.getByText(tickError(1))).toBeTruthy())
    expect(screen.getByText(ACK_REASON_SHORT)).toBeTruthy()
    expect(routes.send).toHaveBeenCalledTimes(1)

    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    setLists([prescription({ status: 'active', rowVersion: 2, orderRoute: route({ kind: 'prescription', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } }) })], [], { crossFacilityOrders: true })
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    expect(await screen.findByText('Prescription sent to Demo Pharmacy. It waits there until Demo Pharmacy accepts it, and Patient One is told in the Health ID app.')).toBeTruthy()
    expect(sent(1)).toEqual({ ...SENT, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
    // Nothing was written on the 409, and the send's digest leaves the acknowledgement out: the same send.
    expect(routes.send.mock.calls[1]![6]).toBe(routes.send.mock.calls[0]![6])
  })

  it.each([
    ['with that record’s date, read for it', () => api.allergies.mockResolvedValue({ recorded: [], patientReported: { allergies: 'Penicillin', updatedAt: OLD_DATE, fromOldHealthId: true } }), OLD_TERM_SAID],
    ['without the date where it can’t be read', () => api.allergies.mockRejectedValue(new HidApiError(403, 'Forbidden', { code: 'CONSENT_REQUIRED' })),
      OLD_TERM_SAID.replace(FROM_OLD, 'From the patient’s old Health ID')],
  ])('says in the send’s warning that words their old Health ID kept are from there, %s', async (_label, arrange, said) => {
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send', 'ehr.note.read']
    arrange()
    routes.send.mockRejectedValueOnce(allergyRefused([OLD_TERM], TOKEN_B))
    api.allergyCheck.mockResolvedValue(checkAnswer([OLD_TERM], TOKEN_B))
    await sendForm()
    expect(api.allergies).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    const panel = await screen.findByRole('region', { name: 'Allergy warning for Amoxicillin' })
    await waitFor(() => expect(api.allergies).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(lines(panel)).toEqual([said]))
    expect(document.body.textContent).not.toMatch(/patient-reported|reported by the patient|entered by the patient/i)
  })

  it('a send whose warning changed since it was shown: the new warning, unticked, and the newest token', async () => {
    routes.send
      .mockRejectedValueOnce(allergyRefused([MILD_PENICILLIN], TOKEN_A))
      .mockRejectedValueOnce(allergyRefused([MILD_PENICILLIN, SEVERE_PENICILLIN], TOKEN_B, true))
      .mockResolvedValueOnce({})
    api.allergyCheck
      .mockResolvedValueOnce(checkAnswer([MILD_PENICILLIN], TOKEN_A))
      .mockResolvedValueOnce(checkAnswer([MILD_PENICILLIN, SEVERE_PENICILLIN], TOKEN_B))
    await sendForm()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await screen.findByRole('region', { name: 'Allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_CHANGED_ERROR)
    expect(sent(1)).toEqual({ ...SENT, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_A } })
    const panel = warningPanel('Severe allergy warning for Amoxicillin')
    expect(within(panel).getByText(ALLERGY_WARNING_CHANGED)).toBeTruthy()
    expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message, MILD_PENICILLIN.message])
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe('')
    fireEvent.click(tickBox())
    giveReason(NEW_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await waitFor(() => expect(routes.send).toHaveBeenCalledTimes(3))
    expect(sent(2)).toEqual({ ...SENT, allergyAcknowledgement: { reason: NEW_REASON, warningToken: TOKEN_B } })
    expect(new Set(routes.send.mock.calls.map(call => call[6])).size).toBe(1)
  })

  it('says on the reason when the EHR did not accept it (400): the send form, its warning and its key stay, and nothing is read again', async () => {
    routes.send.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B)).mockRejectedValueOnce(ACK_400())
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await sendForm()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    const reads = api.records.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    expect((await screen.findByRole('alert')).textContent).toBe(ACK_REFUSED_ERROR)
    expect(sent(1)).toEqual({ ...SENT, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
    expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
    expect(ackReason().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(ackReason())
    // Still open, as it was: the form, the warning, the tick and the reason; the order is not read again.
    expect(screen.getByRole('button', { name: 'Send to Demo Pharmacy' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Severe allergy warning for Amoxicillin' })).toBeTruthy()
    expect(tickBox().checked).toBe(true)
    expect(ackReason().value).toBe(GOOD_REASON)
    expect(api.records.mock.calls.length).toBe(reads)
    expect(screen.queryByText(/could not be sent/)).toBeNull()
    expect(document.body.textContent).not.toContain('request fields are invalid')
    expect(routes.send.mock.calls[1]![6]).toBe(routes.send.mock.calls[0]![6])
  })

  it('an active prescription’s send is checked too (#218): the same warning in the send form, then the same send, same key, with the reason', async () => {
    setLists([prescription({ status: 'active', rowVersion: 4, orderRoute: null })], [], { crossFacilityOrders: true })
    routes.send.mockRejectedValueOnce(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_B, [MISSING])).mockResolvedValueOnce({})
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await sendForm()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_GO_AHEAD_ERROR)
    expect(sent(0)).toEqual({ ...SENT, expectedRowVersion: 4 })
    expect(api.allergyCheck).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: 'Amoxicillin' })
    expect(lines(warningPanel('Severe allergy warning for Amoxicillin'))).toEqual([SEVERE_PENICILLIN.message])
    expect(screen.queryByText(/could not be sent/)).toBeNull()
    noServerWords()
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    setLists([prescription({ status: 'active', rowVersion: 5, orderRoute: route({ kind: 'prescription', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } }) })], [], { crossFacilityOrders: true })
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    expect(await screen.findByText('Prescription sent to Demo Pharmacy. It waits there until Demo Pharmacy accepts it, and Patient One is told in the Health ID app.')).toBeTruthy()
    expect(sent(1)).toEqual({ ...SENT, expectedRowVersion: 4, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
    expect(routes.send.mock.calls[1]![6]).toBe(routes.send.mock.calls[0]![6])
  })

  it(`an active prescription’s send refused for its reason alone (${REASON_INVALID}): the reason is marked, as for a draft`, async () => {
    setLists([prescription({ status: 'active', rowVersion: 4, orderRoute: null })], [], { crossFacilityOrders: true })
    routes.send.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B))
      .mockRejectedValueOnce(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_B, [REASON_INVALID]))
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await sendForm()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(ACK_REFUSED_ERROR))
    expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
    expect(document.activeElement).toBe(ackReason())
    expect(tickBox().checked).toBe(true)
    expect(api.allergyCheck).toHaveBeenCalledTimes(1)
    noServerWords()
  })

  it('Cancel after the warning leaves the order as it was; the send opened again has no warning', async () => {
    routes.send.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B))
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await sendForm()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    expect(routes.send).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Draft')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Send to a pharmacy' }))
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
  })
  /** The send refused with the first warning, then sent again ticked with a reason and refused with `second`. */
  async function sendAgain(second: HidApiError, said: string) {
    routes.send.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B)).mockRejectedValueOnce(second).mockResolvedValueOnce({})
    await sendForm()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(said))
    expect(sent(1)).toEqual({ ...SENT, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_B } })
  }

  it(`a send refused for its reason alone (${REASON_INVALID}): the form, its warning, the tick and the key stay; the reason is marked`, async () => {
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await sendAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_B, [REASON_INVALID]), ACK_REFUSED_ERROR)
    expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
    expect(ackReason().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(ackReason())
    expect(tickBox().checked).toBe(true)
    expect(ackReason().value).toBe(GOOD_REASON)
    expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
    expect(screen.getByRole('button', { name: 'Send to Demo Pharmacy' })).toBeTruthy()
    expect(api.allergyCheck).toHaveBeenCalledTimes(1)
    noServerWords()
    giveReason(NEW_REASON)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await waitFor(() => expect(routes.send).toHaveBeenCalledTimes(3))
    expect(sent(2)).toEqual({ ...SENT, allergyAcknowledgement: { reason: NEW_REASON, warningToken: TOKEN_B } })
    expect(new Set(routes.send.mock.calls.map(call => call[6])).size).toBe(1)
  })

  it(`a send refused for its token (${TOKEN_INVALID}): the warning stays with the 409’s token, unticked, the reason kept; ticked again, the same send goes`, async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_C))
    await sendAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_C, [TOKEN_INVALID]), ALLERGY_TICK_AGAIN_ERROR)
    expect(lines(warningPanel('Severe allergy warning for Amoxicillin'))).toEqual([SEVERE_PENICILLIN.message])
    expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe(GOOD_REASON)
    noServerWords()
    fireEvent.click(tickBox())
    fireEvent.click(screen.getByRole('button', { name: 'Send to Demo Pharmacy' }))
    await waitFor(() => expect(routes.send).toHaveBeenCalledTimes(3))
    expect(sent(2)).toEqual({ ...SENT, allergyAcknowledgement: { reason: GOOD_REASON, warningToken: TOKEN_C } })
    expect(new Set(routes.send.mock.calls.map(call => call[6])).size).toBe(1)
  })
})

describe('Allergies on Send to Pharmacy, the hand-off to this facility’s Pharmacy (hid-system#218)', () => {
  const WHY = 'Patient collecting today'
  const ACCEPTED = { id: 'pw-1', sourceEhrPrescriptionVersion: 3, status: 'accepted', acceptedAt: '2026-11-12T08:00:00.000Z', dispensing: null }

  beforeEach(() => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
  })

  // An answer queued for a hand-off a test did not send is never left for the next test.
  afterEach(() => {
    api.acceptPrescription.mockReset()
  })

  async function handoffForm() {
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', WHY)
  }

  function submit() {
    fireEvent.submit(field('Reason').closest('form')!)
  }

  /** The arguments of a call to staffApi.acceptPrescription, as sent. */
  function handedOff(call: number) {
    return api.acceptPrescription.mock.calls[call]!
  }

  it('sent first with no acknowledgement; on the EHR’s 409 the warning, then the same hand-off, same key, with the tick and a reason', async () => {
    api.acceptPrescription.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B)).mockResolvedValueOnce(ACCEPTED)
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await handoffForm()
    submit()
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_GO_AHEAD_ERROR)
    // Sent first with no acknowledgement (never one without a warning shown): no eighth argument at all.
    expect(handedOff(0)).toEqual([FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, RX, 3, WHY, expect.any(String)])
    // The check comes after, for the medicine the prescription holds.
    expect(api.acceptPrescription.mock.invocationCallOrder[0]!).toBeLessThan(api.allergyCheck.mock.invocationCallOrder[0]!)
    expect(api.allergyCheck).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, { medicationDisplay: 'Amoxicillin' })
    const panel = warningPanel('Severe allergy warning for Amoxicillin')
    expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message])
    expect(tickBox().checked).toBe(false)
    // The form stays as it was, its reason for the hand-off apart from the reason to go ahead; the order is not read again.
    expect(field('Reason').value).toBe(WHY)
    expect(ackReason().value).toBe('')
    expect(screen.queryByText(/could not be completed|did not accept|The list was reloaded/)).toBeNull()
    noServerWords()

    // Nothing is sent without the tick and a reason, each with its own error.
    submit()
    await waitFor(() => expect(screen.getByText(tickError(1))).toBeTruthy())
    expect(screen.getByText(ACK_REASON_SHORT)).toBeTruthy()
    expect(document.activeElement).toBe(tickBox())
    expect(api.acceptPrescription).toHaveBeenCalledTimes(1)

    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    submit()
    expect(await screen.findByText('Pharmacy accepted this exact prescription version.')).toBeTruthy()
    // The same hand-off: the same version and reason, under the same key, now with the acknowledgement.
    expect(handedOff(1)).toEqual([FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, RX, 3, WHY, handedOff(0)[6],
      { reason: GOOD_REASON, warningToken: TOKEN_B }])
    expect(screen.queryByRole('button', { name: 'Send to Pharmacy' })).toBeNull()
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
  })

  it('a hand-off with no match sends no acknowledgement, and checks nothing', async () => {
    api.acceptPrescription.mockResolvedValueOnce(ACCEPTED)
    await handoffForm()
    submit()
    expect(await screen.findByText('Pharmacy accepted this exact prescription version.')).toBeTruthy()
    expect(handedOff(0)).toHaveLength(7)
    expect(api.allergyCheck).not.toHaveBeenCalled()
  })

  /** Refused with the first warning, then sent again ticked with a reason and refused with `second`. */
  async function handoffAgain(second: HidApiError, said: string) {
    api.acceptPrescription.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B)).mockRejectedValueOnce(second).mockResolvedValueOnce(ACCEPTED)
    await handoffForm()
    submit()
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    submit()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(said))
    expect(handedOff(1)).toEqual([FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, RX, 3, WHY, handedOff(0)[6], { reason: GOOD_REASON, warningToken: TOKEN_B }])
  }

  it(`refused for its reason alone (${REASON_INVALID}): the warning, the tick and both reasons stay, the reason is marked; corrected, the same hand-off goes`, async () => {
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await handoffAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_B, [REASON_INVALID]), ACK_REFUSED_ERROR)
    expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
    expect(ackReason().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(ackReason())
    expect(tickBox().checked).toBe(true)
    expect(ackReason().value).toBe(GOOD_REASON)
    expect(field('Reason').value).toBe(WHY)
    expect(screen.queryByText(ALLERGY_WARNING_CHANGED)).toBeNull()
    expect(api.allergyCheck).toHaveBeenCalledTimes(1)
    noServerWords()
    giveReason(NEW_REASON)
    submit()
    expect(await screen.findByText('Pharmacy accepted this exact prescription version.')).toBeTruthy()
    expect(handedOff(2)).toEqual([FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, RX, 3, WHY, handedOff(0)[6], { reason: NEW_REASON, warningToken: TOKEN_B }])
  })

  it(`refused for its token (${TOKEN_INVALID}): the warning stays with the newest token, unticked, the reason kept; ticked again it goes`, async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_C))
    await handoffAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_C, [TOKEN_INVALID]), ALLERGY_TICK_AGAIN_ERROR)
    expect(lines(warningPanel('Severe allergy warning for Amoxicillin'))).toEqual([SEVERE_PENICILLIN.message])
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe(GOOD_REASON)
    noServerWords()
    fireEvent.click(tickBox())
    submit()
    await waitFor(() => expect(api.acceptPrescription).toHaveBeenCalledTimes(3))
    expect(handedOff(2)).toEqual([FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, RX, 3, WHY, handedOff(0)[6], { reason: GOOD_REASON, warningToken: TOKEN_C }])
  })

  it(`refused because the warning changed since it was shown (${TOKEN_STALE}): the new warning, unticked, the reason emptied`, async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
      .mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_C))
    await handoffAgain(rejectedRefusal([SEVERE_PENICILLIN, AUGMENTIN_TERM], TOKEN_C, [TOKEN_STALE]), ALLERGY_CHANGED_ERROR)
    const panel = warningPanel('Severe allergy warning for Amoxicillin')
    expect(within(panel).getByText(ALLERGY_WARNING_CHANGED)).toBeTruthy()
    expect(lines(panel)).toEqual([SEVERE_PENICILLIN.message, AUGMENTIN_TERM.message])
    expect(tickBox().checked).toBe(false)
    expect(ackReason().value).toBe('')
    noServerWords()
    fireEvent.click(tickBox())
    giveReason(NEW_REASON)
    submit()
    await waitFor(() => expect(api.acceptPrescription).toHaveBeenCalledTimes(3))
    expect(handedOff(2)[7]).toEqual({ reason: NEW_REASON, warningToken: TOKEN_C })
    expect(handedOff(2)[6]).toBe(handedOff(0)[6])
  })

  it(`refused for its reason and its token (${REASON_MISSING} and ${TOKEN_INVALID}): unticked, the reason kept and marked, both said`, async () => {
    api.allergyCheck.mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_B)).mockResolvedValueOnce(checkAnswer([SEVERE_PENICILLIN], TOKEN_C))
    await handoffAgain(rejectedRefusal([SEVERE_PENICILLIN], TOKEN_C, [REASON_MISSING, TOKEN_INVALID]), ALLERGY_TICK_AND_REASON_ERROR)
    expect(tickBox().checked).toBe(false)
    expect(screen.getByText(ACK_REASON_SHORT)).toBeTruthy()
    expect(ackReason().getAttribute('aria-invalid')).toBe('true')
    noServerWords()
  })

  it('says on the reason when the EHR did not accept it (400): the form, its warning, the tick and the key stay; nothing is read again', async () => {
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    const reads = () => api.records.mock.calls.length
    await openOrder('pharmacy', RX)
    const before = reads()
    api.acceptPrescription.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B)).mockRejectedValueOnce(ACK_400())
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', WHY)
    submit()
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    submit()
    expect((await screen.findByRole('alert')).textContent).toBe(ACK_REFUSED_ERROR)
    expect(screen.getByText(ACK_NOT_ACCEPTED)).toBeTruthy()
    expect(document.activeElement).toBe(ackReason())
    expect(tickBox().checked).toBe(true)
    expect(handedOff(1)[6]).toBe(handedOff(0)[6])
    expect(reads()).toBe(before)
    expect(document.body.textContent).not.toContain('request fields are invalid')
    expect(document.body.textContent).not.toContain('Send to Pharmacy could not be completed')
  })

  it('closing the form after the warning leaves the order as it was; opened again it has no warning and sends none', async () => {
    api.acceptPrescription.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B)).mockResolvedValueOnce(ACCEPTED)
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await handoffForm()
    submit()
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    const send = screen.getByRole('button', { name: 'Send to Pharmacy', expanded: true })
    fireEvent.click(send)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    expect(api.acceptPrescription).toHaveBeenCalledTimes(1)
    fireEvent.click(send)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    change('Reason', WHY)
    submit()
    expect(await screen.findByText('Pharmacy accepted this exact prescription version.')).toBeTruthy()
    expect(handedOff(1)).toHaveLength(7)
  })

  it('a 409 whose warning can’t be read (no token, and the check failed) says so, and sends nothing more', async () => {
    api.acceptPrescription.mockRejectedValueOnce(new HidApiError(409, 'Conflict', { code: 'ALLERGY_ACKNOWLEDGEMENT_REQUIRED',
      details: [{ field: 'allergyAcknowledgement', messages: [SEVERE_PENICILLIN.message] }] }))
    api.allergyCheck.mockRejectedValue(new HidApiError(503, 'EHR is unavailable.', { code: 'UNAVAILABLE' }))
    await handoffForm()
    submit()
    expect((await screen.findByRole('alert')).textContent).toBe(ALLERGY_WARNING_UNREAD)
    expect(screen.queryByRole('region', { name: /allergy warning/i })).toBeNull()
    expect(api.acceptPrescription).toHaveBeenCalledTimes(1)
  })
})

describe('Reasons given to go ahead over an allergy warning, on a prescription’s page (hid-system#218 at 7fbb04aa)', () => {
  const PENICILLIN_ID = 'a1240000-0000-4000-8000-000000000021'
  const LATEX_ID = 'a1240000-0000-4000-8000-000000000022'
  /** A recorded allergy no longer on the patient's list (marked entered in error since, most likely). */
  const GONE_ID = 'a1240000-0000-4000-8000-000000000029'
  const PENICILLIN = { id: PENICILLIN_ID, substance: 'Penicillin', reaction: 'Anaphylaxis', severity: 'severe' as const, status: 'active' as const,
    rowVersion: '1', createdAt: null, enteredInErrorReason: null, recordedHere: false }
  const LATEX = { id: LATEX_ID, substance: 'Latex', reaction: null, severity: 'unknown' as const, status: 'active' as const,
    rowVersion: '1', createdAt: null, enteredInErrorReason: null, recordedHere: true }
  /**
   * Who gave a reason, as the EHR stores it: the account id (createdBy) and the membership at this facility
   * (createdByMembershipId). The signed-in member is the harness's actor: its session id ('staff-1') is the sign-in's
   * subject, not an account id, and its membership here is 'member-1'. "You" is said from the membership alone.
   */
  const SESSION_ID = 'staff-1'
  const MY_ACCOUNT = 'e0000000-0000-4000-8000-0000000000a1'
  const MY_MEMBERSHIP = 'member-1'
  const COLLEAGUE = 'e0000000-0000-4000-8000-0000000000c2'
  const COLLEAGUE_MEMBERSHIP = 'e0000000-0000-4000-8000-0000000000f2'
  const WHEN = '2026-11-10T09:00:00.000Z'

  function override(overrides: Record<string, unknown> = {}) {
    return {
      id: 'e1240000-0000-4000-8000-000000000001', stage: 'create', reason: 'Has taken amoxicillin since 2024 with no reaction',
      createdBy: MY_ACCOUNT, createdByMembershipId: MY_MEMBERSHIP, createdAt: WHEN, matchedRecordedAllergyIds: [PENICILLIN_ID],
      patientReportedMatched: false, patientReportedTerms: [], ...overrides,
    }
  }

  /** Each override's lines, in order. */
  function entries(panel: HTMLElement) {
    return within(panel).getAllByRole('listitem').map(item => [...item.querySelectorAll('p')].map(line => line.textContent))
  }

  beforeEach(() => {
    staff.permissions = [...READ_WRITE, 'ehr.note.read']
    api.allergies.mockResolvedValue({ recorded: [PENICILLIN, LATEX], patientReported: { allergies: 'Penicillin, Augmentin', updatedAt: null } })
  })

  it('shows one above the actions: by you, when, at which step, the reason as written, the allergy it covered by name, and the patient’s own words', async () => {
    setLists([prescription({ status: 'active', rowVersion: 3,
      allergyAcknowledgements: [override({ patientReportedMatched: true, patientReportedTerms: ['penicillin'] })] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    expect(within(panel).getByRole('heading', { level: 3, name: 'Allergy warning overridden' })).toBeTruthy()
    await waitFor(() => expect(entries(panel)).toEqual([[
      `By you on ${formatWhen(WHEN)}, when it was prescribed.`,
      'Reason given: “Has taken amoxicillin since 2024 with no reaction”.',
      'Recorded allergy it covered: Penicillin (severe: Anaphylaxis).',
      'The patient’s own words it covered, from their Health ID portal: “penicillin”.',
    ]]))
    // In the Actions card, above its buttons, whatever the status.
    expect(panel.compareDocumentPosition(screen.getByRole('button', { name: 'Put on hold' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(api.allergies).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, expect.any(AbortSignal))
    // Ids are never shown.
    for (const id of [MY_ACCOUNT, MY_MEMBERSHIP, PENICILLIN_ID, 'e1240000-0000-4000-8000-000000000001']) expect(document.body.textContent).not.toContain(id)
  })

  it('shows several oldest first, as served, each with who and its step, and says plainly of an allergy no longer on the patient’s list', async () => {
    setLists([prescription({ status: 'active', rowVersion: 5, allergyAcknowledgements: [
      override({ id: 'e1240000-0000-4000-8000-000000000011', createdBy: COLLEAGUE, createdByMembershipId: COLLEAGUE_MEMBERSHIP, createdAt: '2026-11-08T08:00:00.000Z',
        matchedRecordedAllergyIds: [PENICILLIN_ID, GONE_ID] }),
      override({ id: 'e1240000-0000-4000-8000-000000000012', stage: 'activate', createdAt: '2026-11-09T10:30:00.000Z',
        reason: 'Checked the latex allergy with the patient; no latex in this medicine', matchedRecordedAllergyIds: [LATEX_ID] }),
      override({ id: 'e1240000-0000-4000-8000-000000000013', stage: 'resume', createdBy: COLLEAGUE, createdByMembershipId: COLLEAGUE_MEMBERSHIP, createdAt: '2026-11-10T07:15:00.000Z',
        reason: 'Patient took Augmentin last month with no reaction', matchedRecordedAllergyIds: [], patientReportedMatched: true,
        patientReportedTerms: ['augmentin', 'amoxil'] }),
    ] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warnings overridden' })
    await waitFor(() => expect(entries(panel)).toEqual([
      [`By a clinician at this facility on ${formatWhen('2026-11-08T08:00:00.000Z')}, when it was prescribed.`,
        'Reason given: “Has taken amoxicillin since 2024 with no reaction”.',
        'Recorded allergies it covered: Penicillin (severe: Anaphylaxis); 1 more recorded allergy no longer on the patient’s list (it may have been marked entered in error).'],
      [`By you on ${formatWhen('2026-11-09T10:30:00.000Z')}, when it was activated.`,
        'Reason given: “Checked the latex allergy with the patient; no latex in this medicine”.',
        'Recorded allergy it covered: Latex (severity not known).'],
      [`By a clinician at this facility on ${formatWhen('2026-11-10T07:15:00.000Z')}, when it was resumed.`,
        'Reason given: “Patient took Augmentin last month with no reaction”.',
        'The patient’s own words it covered, from their Health ID portal: “augmentin”, “amoxil”.'],
    ]))
    // One read of the allergies names them all.
    expect(api.allergies).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain(COLLEAGUE)
  })

  it('says “you” only for the signed-in member’s membership at this facility, never from the account or session id', async () => {
    setLists([prescription({ status: 'active', rowVersion: 4, allergyAcknowledgements: [
      // Given with this membership: you, whatever the account id.
      override({ id: 'e1240000-0000-4000-8000-000000000021', matchedRecordedAllergyIds: [], patientReportedMatched: true, patientReportedTerms: ['penicillin'] }),
      // An account id that happens to equal the session's id, with another membership: someone else.
      override({ id: 'e1240000-0000-4000-8000-000000000022', createdBy: SESSION_ID, createdByMembershipId: COLLEAGUE_MEMBERSHIP,
        matchedRecordedAllergyIds: [], patientReportedMatched: true, patientReportedTerms: ['penicillin'] }),
      // No membership said: never "you".
      override({ id: 'e1240000-0000-4000-8000-000000000023', createdByMembershipId: undefined,
        matchedRecordedAllergyIds: [], patientReportedMatched: true, patientReportedTerms: ['penicillin'] }),
    ] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warnings overridden' })
    expect(entries(panel).map(lines => lines[0])).toEqual([
      `By you on ${formatWhen(WHEN)}, when it was prescribed.`,
      `By a clinician at this facility on ${formatWhen(WHEN)}, when it was prescribed.`,
      `By a clinician at this facility on ${formatWhen(WHEN)}, when it was prescribed.`,
    ])
    for (const id of [MY_ACCOUNT, MY_MEMBERSHIP, COLLEAGUE_MEMBERSHIP]) expect(document.body.textContent).not.toContain(id)
  })

  it.each([
    ['create', 'when it was prescribed'],
    ['activate', 'when it was activated'],
    ['resume', 'when it was resumed'],
    ['send', 'when it was sent to a pharmacy'],
    ['handoff', 'when it was sent to this facility’s Pharmacy'],
  ])('says the step %s in plain words', async (stage, words) => {
    setLists([prescription({ status: 'active', rowVersion: 2, allergyAcknowledgements: [override({ stage, matchedRecordedAllergyIds: [GONE_ID] })] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    await waitFor(() => expect(entries(panel)[0]).toEqual([`By you on ${formatWhen(WHEN)}, ${words}.`,
      'Reason given: “Has taken amoxicillin since 2024 with no reaction”.',
      'Recorded allergy it covered: one no longer on the patient’s list (it may have been marked entered in error).']))
  })

  it.each([
    [[{ id: 'e1240000-0000-4000-8000-000000000031' }], 'Allergy warning overridden', 'An allergy warning override on this prescription can’t be shown here.'],
    [['x', { reason: 'Has taken amoxicillin since 2024 with no reaction' }], 'Allergy warnings overridden', '2 allergy warning overrides on this prescription can’t be shown here.'],
  ])('when no stored reason can be read, says one exists and can’t be shown, never “more”', async (stored, title, said) => {
    setLists([prescription({ status: 'active', rowVersion: 2, allergyAcknowledgements: stored })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: title })
    expect(within(panel).queryAllByRole('listitem')).toEqual([])
    expect([...panel.querySelectorAll('p')].map(line => line.textContent)).toEqual([said])
    expect(document.body.textContent).not.toMatch(/\bmore allergy warning/)
    expect(api.allergies).not.toHaveBeenCalled()
  })

  it('after the reasons it can show, counts those it can’t as “more”', async () => {
    setLists([prescription({ status: 'active', rowVersion: 2, allergyAcknowledgements: [
      override({ matchedRecordedAllergyIds: [], patientReportedMatched: true, patientReportedTerms: ['penicillin'] }), { id: 'e1240000-0000-4000-8000-000000000032' },
    ] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warnings overridden' })
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1)
    expect(within(panel).getByText('1 more allergy warning override can’t be shown here.')).toBeTruthy()
  })

  it('shows the reason as text, never as markup, with its own line breaks', async () => {
    const reason = 'Tolerated <b>amoxicillin</b> & penicillin V in 2024.\nFirst dose under observation.'
    setLists([prescription({ status: 'active', rowVersion: 2, allergyAcknowledgements: [override({ reason, matchedRecordedAllergyIds: [], patientReportedMatched: true, patientReportedTerms: ['penicillin'] })] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    expect(panel.querySelector('b')).toBeNull()
    const line = [...panel.querySelectorAll('p')].find(item => item.textContent?.startsWith('Reason given'))!
    expect(line.textContent).toBe(`Reason given: “${reason}”.`)
    expect(line.className).toContain('hid-ehr-clinical-allergy-override-reason')
  })

  it('says the allergies it covered can’t be named without ehr.note.read, and reads none', async () => {
    staff.permissions = [...READ_WRITE]
    setLists([prescription({ status: 'active', rowVersion: 2, allergyAcknowledgements: [override({ matchedRecordedAllergyIds: [PENICILLIN_ID, LATEX_ID] })] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    expect(entries(panel)[0]![2]).toBe('Recorded allergies it covered: 2 (their names can’t be shown here).')
    expect(api.allergies).not.toHaveBeenCalled()
  })

  it('says the allergies it covered could not be loaded when one on the list can’t be read, never naming the rest (L9)', async () => {
    api.allergies.mockImplementationOnce(async () => parseAllergyList({
      recorded: [PENICILLIN, { ...LATEX, substance: '' }], patientReported: { allergies: null, updatedAt: null } }))
    setLists([prescription({ status: 'active', rowVersion: 2, allergyAcknowledgements: [override({ matchedRecordedAllergyIds: [PENICILLIN_ID, LATEX_ID] })] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    await waitFor(() => expect(entries(panel)[0]![2]).toBe('Recorded allergies it covered: 2 (their names could not be loaded).'))
    expect(panel.textContent).not.toContain('Penicillin (severe')
    fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(entries(panel)[0]![2]).toBe('Recorded allergies it covered: Penicillin (severe: Anaphylaxis); Latex (severity not known).'))
  })

  it('says when the allergies it covered could not be loaded, and names them after Try again', async () => {
    api.allergies.mockRejectedValueOnce(new HidApiError(503, 'EHR is unavailable.', { code: 'UNAVAILABLE' }))
    setLists([prescription({ status: 'active', rowVersion: 2, allergyAcknowledgements: [override()] })], [])
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    await waitFor(() => expect(entries(panel)[0]![2]).toBe('Recorded allergy it covered: 1 (their names could not be loaded).'))
    fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(entries(panel)[0]![2]).toBe('Recorded allergy it covered: Penicillin (severe: Anaphylaxis).'))
    expect(api.allergies).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a draft', { status: 'draft' }, 'Activate'],
    ['an active one', { status: 'active', rowVersion: 2 }, 'Put on hold'],
  ])('says nothing about overrides on %s from an EHR without the allergy check (no allergyAcknowledgements)', async (_label, fields, action) => {
    // The website goes live before hid-system#218: no warning can have been overridden there, so no line on every page.
    setLists([prescription(fields)], [])
    await openOrder('pharmacy', RX)
    await act(async () => {})
    expect(screen.getByRole('button', { name: action })).toBeTruthy()
    expect(screen.queryByText(OVERRIDES_NOT_SHOWN)).toBeNull()
    expect(screen.queryByRole('region', { name: /overridden/i })).toBeNull()
    expect(document.body.textContent).not.toMatch(/overrid/i)
    expect(api.allergies).not.toHaveBeenCalled()
  })

  it.each([
    ['a draft', { status: 'draft', allergyAcknowledgements: { items: [] } }, 'Activate'],
    ['an active one', { status: 'active', rowVersion: 2, allergyAcknowledgements: 'stored' }, 'Put on hold'],
  ])('says plainly on %s whose allergyAcknowledgements can’t be read that overrides can’t be shown, never that there are none', async (_label, fields, action) => {
    setLists([prescription(fields)], [])
    await openOrder('pharmacy', RX)
    await act(async () => {})
    const note = screen.getByText(OVERRIDES_NOT_SHOWN)
    // Above the actions, where the reasons would be.
    expect(note.compareDocumentPosition(screen.getByRole('button', { name: action })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('region', { name: /overridden/i })).toBeNull()
    expect(document.body.textContent).not.toMatch(/no reason|none given|no allergy warning|not overridden|no override/i)
    expect(api.allergies).not.toHaveBeenCalled()
  })

  it('does not say it on a prescription that says none were given ([])', async () => {
    setLists([prescription({ allergyAcknowledgements: [] })], [])
    await openOrder('pharmacy', RX)
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'Activate' })).toBeTruthy()
    expect(screen.queryByText(OVERRIDES_NOT_SHOWN)).toBeNull()
    expect(document.body.textContent).not.toMatch(/overrid/i)
  })

  it('does not say it on a lab test, which has no allergy warning', async () => {
    setLists([], [labRequest()])
    await openOrder('laboratory', LAB)
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'Cancel order' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/overrid/i)
  })

  it.each([
    ['a draft, above Activate', { status: 'draft' }, 'Activate', {}],
    ['one on hold, above Resume', { status: 'on_hold' }, 'Resume', {}],
    ['a draft, above its send to another pharmacy', { status: 'draft', orderRoute: null }, 'Send to a pharmacy', { crossFacilityOrders: true }],
  ])('shows no allergy lines on %s any more (the interim lines are gone) when no reason was given ([]), and reads no allergies', async (_label, fields, action, extra) => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.note.read', 'ehr.order-route.send']
    setLists([prescription({ ...fields, allergyAcknowledgements: [] })], [], extra)
    await openOrder('pharmacy', RX)
    await act(async () => {})
    expect(screen.getByRole('button', { name: action })).toBeTruthy()
    expect(screen.queryByRole('region', { name: /overridden/i })).toBeNull()
    expect(screen.queryByText(/^Allergies (recorded by clinicians|reported by the patient)/)).toBeNull()
    expect(screen.queryByText(NO_WARNING_NOT_SAFE)).toBeNull()
    expect(document.body.textContent).not.toMatch(/overrid/i)
    expect(api.allergies).not.toHaveBeenCalled()
  })

  it.each([
    ['a draft, above Activate', { status: 'draft' }, 'Activate', {}],
    ['one on hold, above Resume', { status: 'on_hold' }, 'Resume', {}],
    ['a draft, above its send to another pharmacy', { status: 'draft', orderRoute: null }, 'Send to a pharmacy', { crossFacilityOrders: true }],
  ])('shows a reason already given on %s, with the reason and the allergy it covered, before the button is pressed', async (_label, fields, action, extra) => {
    // The EHR may let the step go ahead with no new warning when this reason covers the allergies: whoever presses sees it first.
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.note.read', 'ehr.order-route.send']
    setLists([prescription({ ...fields, allergyAcknowledgements: [override()] })], [], extra)
    await openOrder('pharmacy', RX)
    const panel = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    await waitFor(() => expect(entries(panel)).toEqual([[`By you on ${formatWhen(WHEN)}, when it was prescribed.`,
      'Reason given: “Has taken amoxicillin since 2024 with no reaction”.', 'Recorded allergy it covered: Penicillin (severe: Anaphylaxis).']]))
    expect(panel.compareDocumentPosition(screen.getByRole('button', { name: action })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('Activate that the EHR lets go ahead with no new warning (a reason given already covers it): the reason stays shown above the actions', async () => {
    setLists([prescription({ allergyAcknowledgements: [override()] })], [])
    await openOrder('pharmacy', RX)
    const before = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    expect(before.compareDocumentPosition(screen.getByRole('button', { name: 'Activate' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    setLists([prescription({ status: 'active', rowVersion: 2, allergyAcknowledgements: [override()] })], [])
    fireEvent.submit(field('Reason for change').closest('form')!)
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    // No 409, so no warning, no check, and nothing acknowledged: the EHR's stored reason covered it.
    expect(screen.queryByRole('region', { name: /allergy warning for/i })).toBeNull()
    expect(api.allergyCheck).not.toHaveBeenCalled()
    expect(api.updateRecord).toHaveBeenCalledTimes(1)
    expect(api.updateRecord.mock.calls[0]![5]).toEqual({ expectedRowVersion: 1, changeReason: 'Treatment starts today', status: 'active' })
    const after = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    await waitFor(() => expect(entries(after)).toEqual([[`By you on ${formatWhen(WHEN)}, when it was prescribed.`,
      'Reason given: “Has taken amoxicillin since 2024 with no reaction”.', 'Recorded allergy it covered: Penicillin (severe: Anaphylaxis).']]))
    expect(after.compareDocumentPosition(screen.getByRole('button', { name: 'Put on hold' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('after Activate with a reason, the prescription read again shows it, by you, when it was activated', async () => {
    setLists([prescription({ allergyAcknowledgements: [] })], [])
    api.updateRecord.mockRejectedValueOnce(allergyRefused([SEVERE_PENICILLIN], TOKEN_B))
    api.allergyCheck.mockResolvedValue(checkAnswer([SEVERE_PENICILLIN], TOKEN_B))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
    change('Reason for change', 'Treatment starts today')
    fireEvent.submit(field('Reason for change').closest('form')!)
    await screen.findByRole('region', { name: 'Severe allergy warning for Amoxicillin' })
    expect(screen.queryByRole('region', { name: /overridden/i })).toBeNull()
    fireEvent.click(tickBox())
    giveReason(GOOD_REASON)
    setLists([prescription({ status: 'active', rowVersion: 2,
      allergyAcknowledgements: [override({ stage: 'activate', reason: GOOD_REASON })] })], [])
    fireEvent.submit(field('Reason for change').closest('form')!)
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    const panel = await screen.findByRole('region', { name: 'Allergy warning overridden' })
    await waitFor(() => expect(entries(panel)).toEqual([[`By you on ${formatWhen(WHEN)}, when it was activated.`,
      `Reason given: “${GOOD_REASON}”.`, 'Recorded allergy it covered: Penicillin (severe: Anaphylaxis).']]))
  })
})

describe('Visit rehearsal (11 Nov): a dose is shown as it was entered', () => {
  /** The value beside a label on the order's "Saved record". */
  function saved(label: string) {
    const term = Array.from(document.querySelectorAll('dt')).find(item => item.textContent === label)
    return term?.nextElementSibling?.textContent ?? null
  }

  // The EHR keeps a dose to four decimal places and answers it as text, as the rehearsal's prescriptions came back.
  it.each([
    ['4.0000', 'tablet(s)', '4tablet(s)'],
    ['1000.0000', 'mg', '1000mg'],
    ['0.5000', 'mL', '0.5mL'],
    ['2.5000', 'mg', '2.5mg'],
    ['.25', 'mg', '0.25mg'],
    [250, 'mg', '250mg'],
  ])('shows %s %s on the prescription’s page with no trailing zeros', async (doseQuantity, doseUnit, shown) => {
    setLists([prescription({ doseQuantity, doseUnit })], [])
    await openOrder('pharmacy', RX)
    expect(saved('Dose')).toBe(shown)
    expect(document.body.textContent).not.toMatch(/\d\.\d*0(?!\d)\s*(tablet|mg|mL)/)
  })

  it('prints the dose as entered on the prescription paper', async () => {
    setLists([prescription({ status: 'active', rowVersion: 3, medicationDisplay: 'Paracetamol', doseQuantity: '1000.0000', doseUnit: 'mg' })], [])
    let printed = ''
    vi.spyOn(window, 'print').mockImplementation(() => { printed = document.querySelector('[data-clinical-print="prescription"]')?.textContent ?? '' })
    await openOrder('pharmacy', RX)
    await pressPrint(screen.getByRole('button', { name: 'Print prescription' }))
    expect(printed).toContain('Paracetamol 1000 mg')
    expect(printed).not.toContain('1000.0000')
    act(() => { window.dispatchEvent(new Event('afterprint')) })
  })
})

describe('Visit rehearsal (11 Nov): after a send, the order shows it was sent and offers no second send', () => {
  const ACCEPTED_AT = '2026-11-11T12:40:00.000Z'
  // In the app's own format, in the machine's time zone, as the page writes it.
  // Each names where it went, this hospital's own pharmacy or laboratory, by name (QA of 1 Dec, item 5).
  const SENT_TO_PHARMACY = `Sent to ${FACILITY_NAME} pharmacy. Accepted by the pharmacy on ${formatWhen(ACCEPTED_AT)}.`
  const SENT_TO_LAB = `Sent to ${FACILITY_NAME} laboratory. Accepted by the laboratory on ${formatWhen(ACCEPTED_AT)}.`
  const HELD_BY_PHARMACY = `Sent to ${FACILITY_NAME} pharmacy at version 3. Accepted by the pharmacy on ${formatWhen(ACCEPTED_AT)}. Later changes are not passed on.`

  function sendButtons(name: string) {
    return screen.queryAllByRole('button', { name })
  }

  async function changeStatus(action: string, reason: string, done: string) {
    fireEvent.click(screen.getByRole('button', { name: action }))
    change('Reason for change', reason)
    fireEvent.submit(field('Reason for change').closest('form')!)
    expect(await screen.findByText(done)).toBeTruthy()
  }

  it('Send to Pharmacy: says when the pharmacy accepted it, and offers no second send, at that version or a later one', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    // Pharmacy's work item, as the EHR passes it on (pharmacy-api projectWorkItem).
    api.acceptPrescription.mockResolvedValue({ id: 'pw-1', sourceEhrPrescriptionVersion: 3, status: 'accepted', acceptedAt: ACCEPTED_AT, dispensing: null })
    await openOrder('pharmacy', RX)
    expect(screen.queryByText(SENT_TO_PHARMACY)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    fireEvent.submit(field('Reason').closest('form')!)
    expect(await screen.findByText('Pharmacy accepted this exact prescription version.')).toBeTruthy()
    expect(screen.getByText(SENT_TO_PHARMACY)).toBeTruthy()
    expect(sendButtons('Send to Pharmacy')).toHaveLength(0)

    // Held, then resumed: a new version. Pharmacy holds one work item per prescription, ever, and refuses any other
    // version (pharmacy-api acceptPrescription: IDEMPOTENCY_CONFLICT), so the send is not offered again, and the line
    // names the version it holds.
    setLists([prescription({ status: 'on_hold', rowVersion: 4 })], [])
    await changeStatus('Put on hold', 'Waiting for results', 'Prescription status updated.')
    expect(await screen.findByText(HELD_BY_PHARMACY)).toBeTruthy()
    setLists([prescription({ status: 'active', rowVersion: 5 })], [])
    await changeStatus('Resume', 'Results back', 'Prescription status updated.')
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Put on hold' })).toHaveLength(1))
    expect(screen.getByText(HELD_BY_PHARMACY)).toBeTruthy()
    expect(sendButtons('Send to Pharmacy')).toHaveLength(0)
  })

  it('Send to Pharmacy: a send that failed shows nothing sent and keeps the send', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    api.acceptPrescription.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'IDEMPOTENCY_CONFLICT' }))
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    fireEvent.submit(field('Reason').closest('form')!)
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Pharmacy already holds work for this prescription/)
    expect(screen.queryByText(/^Sent to .*pharmacy/i)).toBeNull()
    expect(sendButtons('Send to Pharmacy').length).toBeGreaterThan(0)
  })

  it('Send to Lab: says when the lab accepted it and offers no second send; a failed send keeps it', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active', rowVersion: 3 })])
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
    api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' }))
    fireEvent.click(sendButtons('Send to Lab')[1]!)
    expect((await screen.findByRole('alert')).textContent).toBe('Lab did not confirm that it accepted this request, so the Laboratory may not have it: send again.')
    expect(screen.queryByText(/^Sent to .*(lab|laboratory)\b/i)).toBeNull()
    expect(sendButtons('Send to Lab')).toHaveLength(2)
    // Lab's work item (lab-api project).
    api.sendLabRequestToLab.mockResolvedValueOnce({ id: 'lw-1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, status: 'accepted', acceptedAt: ACCEPTED_AT })
    fireEvent.click(sendButtons('Send to Lab')[1]!)
    expect(await screen.findByText('Lab accepted this lab request at its current version.')).toBeTruthy()
    expect(screen.getByText(SENT_TO_LAB)).toBeTruthy()
    expect(sendButtons('Send to Lab')).toHaveLength(0)
  })

  it('Create active request and send to Lab: the saved request’s page shows it sent, with no Send to Lab', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active', rowVersion: 1 })])
    api.createRecord.mockResolvedValue({ ...labRequest({ status: 'active', rowVersion: 1 }), labHandoff: { state: 'accepted' },
      labWorkItem: { id: 'lw-1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 1, status: 'accepted', acceptedAt: ACCEPTED_AT } })
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    const create = await screen.findByRole('button', { name: 'Create lab request' })
    change('Test code system', 'LOINC')
    change('Test code', '718-7')
    change('Test display', 'Haemoglobin')
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    fireEvent.click(create)
    await confirmPatient(SEND_LAB(), 'Send lab request')
    expect(await screen.findByText(`Lab request created and sent to ${FACILITY_NAME} laboratory.`)).toBeTruthy()
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
    expect(screen.getByText(SENT_TO_LAB)).toBeTruthy()
    expect(sendButtons('Send to Lab')).toHaveLength(0)
  })

  it('Activate and send to Lab: once Lab accepted the activated version, it shows it sent, with no Send to Lab', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    api.updateRecord.mockResolvedValue({ ...labRequest({ status: 'active', rowVersion: 2 }), labHandoff: { state: 'accepted' },
      labWorkItem: { id: 'lw-1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 2, status: 'accepted', acceptedAt: ACCEPTED_AT } })
    await openOrder('laboratory', LAB)
    setLists([], [labRequest({ status: 'active', rowVersion: 2 })])
    await changeStatus('Activate and send to Lab', 'Results needed today', `Lab request activated and sent to ${FACILITY_NAME} laboratory.`)
    expect(await screen.findByText(SENT_TO_LAB)).toBeTruthy()
    expect(sendButtons('Send to Lab')).toHaveLength(0)
  })
})

describe('Live, View released results: a released result as classic’s RevisionList says it (staff/labRevisions.tsx)', () => {
  const revision = (abnormalFlag: string, overrides: Record<string, unknown> = {}) => ({
    version: 1, resultType: 'text', numericValue: null, textValue: 'Plasmodium falciparum seen (++)', unit: null, referenceRange: null, abnormalFlag,
    entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-11-11T12:31:20.000Z',
    releasedAt: '2026-11-11T12:45:05.000Z', correctionReason: null, ...overrides,
  })
  const released = (...revisions: ReturnType<typeof revision>[]) => ({
    workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID, acceptedAt: '2026-11-11T12:20:00.000Z',
    test: { codeSystem: 'LOINC', code: '32700-7', name: 'Malaria parasites, blood film' },
    results: revisions.map((item, index) => ({ id: `r${index}`, executionId: `x${index}`, status: 'released', verificationStatus: 'verified',
      currentVersion: 1, currentReleasedVersion: 1, revisions: [item] })),
  })

  async function view(answer: ReturnType<typeof released>) {
    staff.permissions = [...READ_WRITE, 'lab.result.released.read']
    setLists([], [labRequest({ status: 'active', rowVersion: 3, testDisplay: 'Malaria parasites, blood film' })])
    api.labReleasedResultsForOrder.mockResolvedValue(answer)
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
    return screen.findByRole('heading', { name: 'Released results' }).then(() => waitFor(() => expect(screen.getAllByText(/^Result \d$/).length).toBeGreaterThan(0)))
  }

  it('says when it was entered, released and accepted in the one date format, in Lagos time (Q181 A, Q182 A)', async () => {
    await view(released(revision('abnormal')))
    const text = document.body.textContent ?? ''
    expect(text).toContain(`Entered ${formatDateTime('2026-11-11T12:31:20.000Z')} · verified`)
    expect(text).toContain(`Released ${formatDateTime('2026-11-11T12:45:05.000Z')}`)
    expect(text).toContain(`accepted by Lab ${formatDateTime('2026-11-11T12:20:00.000Z')}`)
    expect(text).toContain('Entered 11 Nov 2026, 13:31 · verified')
  })

  it.each([['abnormal', 'abnormal'], ['high', 'high'], ['low', 'low'], ['critical_candidate', 'critical candidate'], ['normal', 'normal'], ['unknown', 'unknown']])(
    'writes the %s flag after the value in Lab’s words, as classic’s line (labRevisions.tsx:47)', async (flag, words) => {
      await view(released(revision(flag)))
      const value = screen.getByText(`Plasmodium falciparum seen (++) · ${words}`)
      expect(value.querySelector('svg')).toBeNull()
    })

  it('says a revision was checked by the same scientist who entered it, with their reason where Lab sends one (owner decision 33.3)', async () => {
    await view(released(
      revision('normal', { textValue: 'No parasites seen', checkedBySamePerson: true, selfCheckReason: 'Only scientist on the night shift' }),
      revision('normal', { textValue: 'Film clear', checkedBySamePerson: true }),
      revision('normal', { textValue: 'Second film clear' }),
    ))
    expect(screen.getByText('Checked by the same scientist who entered it. Their reason: Only scientist on the night shift')).toBeTruthy()
    const results = screen.getAllByText(/^Result \d$/).map(result => result.closest('.hid-ehr-clinical-orders-result') as HTMLElement)
    expect(within(results[1]!).getByText('Checked by the same scientist who entered it')).toBeTruthy()
    expect(within(results[2]!).queryByText(/Checked by the same scientist/)).toBeNull()
  })
})

describe('an order from a visit marked entered in error', () => {
  const IN_ERROR = 'This visit was marked entered in error, so nothing more can be sent from it.'
  const refusal = () => new HidApiError(409, 'This visit was marked as entered in error. Nothing new can be added to it or started on it.', { code: 'VISIT_ENTERED_IN_ERROR' })
  const uncopied = () => labRequest({ status: 'active', rowVersion: 3, orderRoute: null, ownProgress: { status: 'not_received', receivedAt: null, collectedAt: null, lastResultAt: null } })
  const sendAway = async (button: string, where: string, search: string) => {
    fireEvent.click(screen.getByRole('button', { name: button }))
    change(search, 'Demo')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('radio', { name: new RegExp(`^${where}`) }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm/ }))
    fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm/ }).closest('form')!)
  }
  const startIt = async (kind: 'pharmacy' | 'laboratory', id: string, button: string) => {
    api.updateRecord.mockRejectedValue(refusal())
    await openOrder(kind, id)
    fireEvent.click(screen.getByRole('button', { name: button }))
    change('Reason for change', 'Needed today (fictional)')
    submitWith('Reason for change')
  }

  it.each([
    ['Send to Lab', async () => {
      setLists([], [uncopied()], { crossFacilityOrders: true })
      api.sendLabRequestToLab.mockRejectedValue(refusal())
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
    }],
    ['a lab request sent to another laboratory', async () => {
      setLists([], [uncopied()], { crossFacilityOrders: true })
      routes.send.mockRejectedValue(refusal())
      await openOrder('laboratory', LAB)
      await sendAway('Send to another laboratory', 'Demo Laboratory', 'Search for the laboratory')
    }],
    ['a prescription sent to another pharmacy', async () => {
      setLists([prescription({ orderRoute: null })], [], { crossFacilityOrders: true })
      routes.send.mockRejectedValue(refusal())
      await openOrder('pharmacy', RX)
      await sendAway('Send to a pharmacy', 'Demo Pharmacy', 'Search for the pharmacy')
    }],
    ['a prescription handed to this hospital’s pharmacy', async () => {
      setLists([prescription({ status: 'active', rowVersion: 3 })], [])
      api.acceptPrescription.mockRejectedValue(refusal())
      await openOrder('pharmacy', RX)
      fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
      change('Reason', 'Patient collecting today')
      submitWith('Reason')
    }],
    ['a draft lab request activated', () => startIt('laboratory', LAB, 'Activate and send to Lab')],
    ['a draft prescription activated', () => startIt('pharmacy', RX, 'Activate')],
    ['a lab request created and sent', async () => {
      api.createRecord.mockRejectedValue(refusal())
      await labForm('active')
      submitWith('Test code')
      await confirmPatient(SEND_LAB(), 'Send lab request')
    }],
  ])('says so in the same words for each send: %s', async (_what, send) => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'pharmacy.work-item.accept', 'ehr.order-route.send']
    await send()
    const alert = await screen.findByRole('alert')
    await waitFor(() => expect(alert.textContent).toBe(IN_ERROR))
    await act(async () => {})
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    // Nothing on the page asks for the send that can't be made, or offers it, or says that it may have gone.
    expect(document.body.textContent).not.toMatch(/Press Send to Lab|may have been saved|Nothing new can be added/)
    expect(screen.queryAllByRole('button', { name: /^(Send to|Activate|Resume)/ })).toEqual([])
  })

  it('says it in place of what an earlier send left open, and no longer asks to send again', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [uncopied()])
    api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })).mockRejectedValueOnce(refusal())
    await openOrder('laboratory', LAB)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
    api.records.mockRejectedValue(UNAVAILABLE())
    for (let press = 0; press < 2; press += 1) await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
    expect((await screen.findByRole('alert')).textContent).toBe(IN_ERROR)
    expect(document.body.textContent).not.toMatch(/send again|send it again|use Send to Lab/i)
    expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
  })

  it('says so of a prescription completed there, and no longer offers Complete', async () => {
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    await openOrder('pharmacy', RX)
    api.updateRecord.mockRejectedValueOnce(refusal())
    fireEvent.click(screen.getByRole('button', { name: 'Complete' }))
    change('Reason for change', 'Course finished (fictional)')
    submitWith('Reason for change')
    expect((await screen.findByRole('alert')).textContent).toBe(IN_ERROR)
    expect(screen.queryByLabelText(labelled('Reason for change'))).toBeNull()
    expect(screen.queryByRole('button', { name: 'Complete' })).toBeNull()
    // The EHR still takes these on such a visit.
    for (const name of ['Put on hold', 'Cancel order', 'Mark entered in error']) expect(screen.getByRole('button', { name })).toBeTruthy()
  })

  it('still says why nothing can be sent once something else has changed there', async () => {
    staff.permissions = [...READ_WRITE, 'pharmacy.work-item.accept']
    setLists([prescription({ status: 'active', rowVersion: 3 })], [])
    api.acceptPrescription.mockRejectedValue(refusal())
    await openOrder('pharmacy', RX)
    fireEvent.click(screen.getByRole('button', { name: 'Send to Pharmacy' }))
    change('Reason', 'Patient collecting today')
    submitWith('Reason')
    expect((await screen.findByRole('alert')).textContent).toBe(IN_ERROR)
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }))
    change('Reason for change', 'Waiting for the ward (fictional)')
    api.updateRecord.mockImplementationOnce(async () => {
      setLists([prescription({ status: 'on_hold', rowVersion: 4 })], [])
      return prescription({ status: 'on_hold', rowVersion: 4 })
    })
    submitWith('Reason for change')
    expect(await screen.findByText('Prescription status updated.')).toBeTruthy()
    expect(screen.getAllByText(IN_ERROR)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Cancel order' })).toBeTruthy()
  })
})

describe('a send to another facility that had no answer, from the order’s own page', () => {
  /** Lane D's words (28 Dec 2026): a paper copy of a prescription that went as well could be dispensed twice. */
  const MAY_HAVE_GONE = {
    laboratory: 'Health ID did not answer, so this lab request may or may not have been sent to Demo Laboratory. Open it again in a minute to check, before you send it again.',
    pharmacy: 'Health ID did not answer, so this prescription may or may not have been sent to Demo Pharmacy. Open it again in a minute to check, before you send or print it.',
  }
  const ended = route({ effectiveState: 'declined', endedKind: 'declined', endedAt: '2026-10-30T10:00:00.000Z', resendAllowed: true })
  /** Sends the active request or prescription, as read with `before`, to another facility, with no answer; `after` is read next. */
  const sendAway = async (kind: 'laboratory' | 'pharmacy', before: unknown, after: unknown, atSend = () => {}) => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    const lab = kind === 'laboratory'
    const lists = (orderRoute: unknown) => lab ? setLists([], [labRequest({ status: 'active', rowVersion: 3, orderRoute })], { crossFacilityOrders: true })
      : setLists([prescription({ status: 'active', rowVersion: 3, orderRoute })], [], { crossFacilityOrders: true })
    lists(before)
    await openOrder(kind, lab ? LAB : RX)
    fireEvent.click(screen.getByRole('button', { name: lab ? 'Send to another laboratory' : 'Send to a pharmacy' }))
    change(lab ? 'Search for the laboratory' : 'Search for the pharmacy', 'Demo')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('radio', { name: lab ? /^Demo Laboratory/ : /^Demo Pharmacy/ }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm/ }))
    routes.send.mockImplementationOnce(async () => { lists(after); throw new HidApiError(504, 'Gateway timeout') })
    atSend()
    await act(async () => { fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm/ }).closest('form')!) })
  }

  it.each([
    ['a lab request', 'laboratory', null, route(), 'Lab request sent to Demo Laboratory.'],
    ['a lab request that laboratory had declined before', 'laboratory', ended, route({ id: 'route-2' }), 'Lab request sent to Demo Laboratory.'],
    ['a prescription', 'pharmacy', null, route({ kind: 'prescription', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } }), 'Prescription sent to Demo Pharmacy.'],
  ] as const)('says that %s was sent, where the order read again shows it there', async (_what, kind, before, after, words) => {
    await sendAway(kind, before, after)
    expect((await screen.findByText(words)).closest('[role="status"]')).not.toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).not.toContain('may or may not')
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeTruthy()
    expect(document.activeElement?.id).toBe('order-route-title')
  })

  it.each([
    ['a lab request', 'nothing there', 'laboratory', null, null],
    ['a lab request', 'only an earlier send that is over', 'laboratory', ended, ended],
    ['a lab request', 'another facility', 'laboratory', null, route({ receivingFacility: { id: 'facility-other', name: 'Another Laboratory', available: true } })],
    ['a prescription', 'nothing there', 'pharmacy', null, null],
  ] as const)('says that %s may have been sent, where to, and to open it again before anything else, where it shows %s when it is read again', async (_what, _shows, kind, before, after) => {
    await sendAway(kind, before, after)
    // The page has no list, so it asks nobody to check one.
    expect((await screen.findByRole('alert')).textContent).toBe(MAY_HAVE_GONE[kind])
    expect(document.body.textContent).not.toMatch(/(Lab request|Prescription) sent to|the list/)
    await waitFor(() => expect(document.activeElement?.id).toBe('order-title'))
  })

  it.each(['laboratory', 'pharmacy'] as const)('says nothing more than that where the order can’t be read after it either, but to try again: %s', async kind => {
    await sendAway(kind, null, null, () => { api.records.mockRejectedValue(new HidApiError(503, 'Unavailable')) })
    expect((await screen.findByRole('alert')).textContent).toBe(`${MAY_HAVE_GONE[kind]}Try again`)
    expect(document.body.textContent).not.toMatch(/the list/i)
  })

  it.each([
    ['had no answer', new HidApiError(0, 'No answer'), 'We couldn’t reach Health ID. Check your connection and try again.'],
    ['failed', new HidApiError(503, 'Unavailable'), 'Health ID isn’t available right now. Please try again in a few minutes.'],
  ])('never says that it may have been sent where the check of the patient’s access before the send %s: nothing went', async (_how, failure, words) => {
    await sendAway('laboratory', null, null, () => { routes.send.mockReset(); api.lookupPatient.mockRejectedValueOnce(failure) })
    expect(routes.send).not.toHaveBeenCalled()
    expect((await screen.findByRole('alert')).textContent).toBe(words)
    // The form is as it was: the same facility, still confirmed.
    expect((screen.getByRole('checkbox', { name: /^I confirm/ }) as HTMLInputElement).checked).toBe(true)
  })
})

describe('ORD-3: where each order is in this facility’s own pharmacy or laboratory', () => {
  /** 10:40, 11:05 and 09:30 in Lagos on 30 Oct 2026 (UTC+1): an earlier day, so each time carries its date. */
  const AT_1040 = '2026-10-30T09:40:00.000Z'
  const AT_1105 = '2026-10-30T10:05:00.000Z'
  const AT_0930 = '2026-10-30T08:30:00.000Z'
  const rxProgress = (status: string, times: Record<string, unknown> = {}) => ({ status, receivedAt: null, dispensedAt: null, reversedAt: null, ...times })
  const labProgress = (status: string, times: Record<string, unknown> = {}) => ({ status, receivedAt: null, collectedAt: null, lastResultAt: null, ...times })

  async function rows() {
    open(ENCOUNTER_ID)
    const list = await screen.findByRole('list', { name: 'Orders from this consultation' })
    return (name: string) => {
      const link = within(list).getByRole('link', { name })
      return { link, row: link.closest('li')! }
    }
  }

  it('says each order’s progress on its row, and the row’s link is described by it', async () => {
    setLists([prescription({ status: 'active', ownProgress: rxProgress('dispensed', { receivedAt: AT_1040, dispensedAt: AT_1105 }) })],
      [labRequest({ status: 'active', ownProgress: labProgress('sample_collected', { receivedAt: AT_0930, collectedAt: AT_0930 }) })])
    const rowOf = await rows()
    const rx = rowOf('Pharmacy · Amoxicillin')
    const line = within(rx.row).getByText('Dispensed 30 Oct 2026, 11:05')
    expect(rx.link.getAttribute('aria-describedby')).toBe(line.id)
    expect(within(rowOf('Laboratory · Haemoglobin').row).getByText('Sample taken 30 Oct 2026, 09:30')).toBeTruthy()
    // The order's own status stays beside it.
    expect(within(rx.row).getByText('Active')).toBeTruthy()
  })

  it.each([
    ['received', rxProgress('received', { receivedAt: AT_1040 }), 'Received 30 Oct 2026, 10:40'],
    ['dispensing reversed', rxProgress('dispensing_reversed', { receivedAt: AT_1040, dispensedAt: AT_1040, reversedAt: AT_1105 }), 'Dispensing reversed 30 Oct 2026, 11:05'],
    ['withdrawn', rxProgress('withdrawn', { receivedAt: AT_1040 }), 'Changed or stopped by the prescribing team'],
    ['sent elsewhere', rxProgress('sent_elsewhere', { receivedAt: AT_1040 }), 'Sent to another pharmacy by the prescribing team'],
    ['unknown', rxProgress('unknown'), 'Progress not available right now'],
  ])('says a prescription %s on its row', async (_name, ownProgress, words) => {
    setLists([prescription({ status: 'active', ownProgress })], [])
    const rowOf = await rows()
    expect(within(rowOf('Pharmacy · Amoxicillin').row).getByText(words)).toBeTruthy()
  })

  it.each([
    ['received', labProgress('received', { receivedAt: AT_1040 }), `Sent to ${FACILITY_NAME} laboratory at 30 Oct 2026, 10:40`],
    ['results ready', labProgress('results_ready', { collectedAt: AT_0930, lastResultAt: AT_1105 }), 'Results ready 30 Oct 2026, 11:05'],
    ['some results ready', labProgress('some_results_ready', { collectedAt: AT_0930, lastResultAt: AT_1105 }), 'Some results ready 30 Oct 2026, 11:05'],
    ['unknown', labProgress('unknown'), 'Progress not available right now'],
  ])('says a lab request %s on its row', async (_name, ownProgress, words) => {
    setLists([], [labRequest({ status: 'active', ownProgress })])
    const rowOf = await rows()
    expect(within(rowOf('Laboratory · Haemoglobin').row).getByText(words)).toBeTruthy()
  })

  it('says nothing for a draft not received, nor for a backend that sends no progress, and a malformed value never fails the list', async () => {
    setLists([
      prescription({ status: 'draft', ownProgress: rxProgress('not_received') }),
      prescription({ id: 'b0000000-0000-4000-8000-000000000002', medicationDisplay: 'Paracetamol', status: 'active' }),
      prescription({ id: 'b0000000-0000-4000-8000-000000000003', medicationDisplay: 'Ibuprofen', status: 'active', ownProgress: 'dispensed' }),
    ], [labRequest({ status: 'draft', ownProgress: labProgress('not_received') })])
    const rowOf = await rows()
    for (const name of ['Pharmacy · Amoxicillin', 'Pharmacy · Paracetamol', 'Laboratory · Haemoglobin']) {
      const { link, row } = rowOf(name)
      expect(row.querySelector('.hid-ehr-clinical-orders-row-progress')).toBeNull()
      expect(link.getAttribute('aria-describedby')).toBeNull()
    }
    expect(within(rowOf('Pharmacy · Ibuprofen').row).getByText('Progress not available right now')).toBeTruthy()
  })

  it('names the pharmacy a prescription went to instead, from the route its row already carries', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    setLists([prescription({ status: 'active', ownProgress: rxProgress('sent_elsewhere', { receivedAt: AT_1040 }),
      orderRoute: route({ kind: 'prescription', receivingFacility: { id: PHARMACY_ID, name: 'Demo Pharmacy', available: true } }) })], [], { crossFacilityOrders: true })
    const rowOf = await rows()
    const { row } = rowOf('Pharmacy · Amoxicillin')
    expect(within(row).getByText('Sent to Demo Pharmacy by the prescribing team')).toBeTruthy()
    expect(within(row).getByText('Sent to a pharmacy')).toBeTruthy()
  })

  it('says a prescription’s progress on its own page', async () => {
    setLists([prescription({ status: 'active', ownProgress: rxProgress('dispensed', { receivedAt: AT_1040, dispensedAt: AT_1105 }) })], [])
    await openOrder('pharmacy', RX)
    expect(savedValue('Pharmacy progress').lead).toBe('Dispensed 30 Oct 2026, 11:05')
  })

  it('says a lab request’s progress on its own page, unknown in the contract’s words', async () => {
    setLists([], [labRequest({ status: 'active', ownProgress: labProgress('unknown') })])
    await openOrder('laboratory', LAB)
    expect(savedValue('Laboratory progress').lead).toBe('Progress not available right now')
  })

  it('adds no progress line to an order’s page when the backend sends none', async () => {
    setLists([prescription({ status: 'active' })], [])
    await openOrder('pharmacy', RX)
    expect(screen.queryByText('Pharmacy progress')).toBeNull()
  })

  describe('an active lab request whose sample this hospital’s laboratory rejected', () => {
    const NEW_REQUEST = 'The laboratory rejected the sample, so no result will come from this request. If the test is still needed, it takes a new lab request.'
    const WORKING = /^Lab may already be working on this request/
    const rejected = (fields: Record<string, unknown> = {}) => labRequest({ status: 'active', rowVersion: 3, orderRoute: null,
      ownProgress: labProgress('received', { receivedAt: AT_1040, sampleRejected: true, sampleRejectedAt: AT_1105 }), ...fields })

    it('says so in the list, in the caution tone, and on its page what to do, with nothing to send again', async () => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], [rejected()])
      const { row } = (await rows())('Laboratory · Haemoglobin')
      expect(within(row).getByText('Sample rejected 30 Oct 2026, 11:05').className).toContain('hid-ehr-clinical-caution-line')
      cleanup()
      await openOrder('laboratory', LAB)
      expect(savedValue('Laboratory progress').lead).toBe('Sample rejected 30 Oct 2026, 11:05')
      expect(screen.getByText(NEW_REQUEST).closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
      expect(screen.queryByText(WORKING)).toBeNull()
      expect(screen.queryByText(/ask someone who may send requests to Lab/)).toBeNull()
    })

    it('offers a new lab request', async () => {
      setLists([], [rejected()])
      await openOrder('laboratory', LAB)
      expect(screen.getByRole('button', { name: 'New lab request' })).toBeTruthy()
    })

    it('says first that a result was withdrawn, where one was before, and can still be cancelled', async () => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], [rejected({ ownProgress: labProgress('received', { receivedAt: AT_1040, sampleRejected: true, sampleRejectedAt: AT_1105, withdrawn: true }) })])
      await openOrder('laboratory', LAB)
      expect(document.body.textContent).toContain('The lab withdrew a result on this request.')
      expect(screen.queryByText(NEW_REQUEST)).toBeNull()
      expect(savedValue('Laboratory progress').lead).toMatch(/^Sample rejected 30 Oct 2026, 11:05\. /)
      expect(screen.getByRole('button', { name: 'Cancel request' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
    })

    it('offers no other laboratory, which the EHR refuses, and no results, which never come', async () => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'ehr.order-route.send', 'lab.result.released.read']
      const offered = () => ['Send to another laboratory', 'View released results'].map(name => screen.queryByRole('button', { name }) !== null)
      setLists([], [rejected()], { crossFacilityOrders: true })
      await openOrder('laboratory', LAB)
      expect(screen.getByText(NEW_REQUEST)).toBeTruthy()
      expect(offered()).toEqual([false, false])
      cleanup()
      setLists([], [rejected({ ownProgress: labProgress('received', { receivedAt: AT_1040, sampleRejected: false }) })], { crossFacilityOrders: true })
      await openOrder('laboratory', LAB)
      expect(offered()).toEqual([true, true])
    })

    describe('Cancel request', () => {
      const ENOUGH = 'The laboratory is no longer working on this request, so cancelling it here is enough.'
      const gone = () => rejected({ status: 'cancelled', rowVersion: 4 })
      /** Opens the request and asks to cancel it; `since` is what has changed since it was opened. */
      const cancel = async (since: () => void = () => {}) => {
        setLists([], [rejected()])
        await openOrder('laboratory', LAB)
        expect(screen.getByText(ENOUGH)).toBeTruthy()
        since()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
        change('Reason for change', 'Sample clotted (fictional)')
        await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
        const dialog = await screen.findByRole('alertdialog', { name: 'Cancel request?' })
        expect(within(dialog).getByText(ENOUGH)).toBeTruthy()
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' })) })
      }

      it('cancels it at the version shown, and tells nobody to contact the laboratory afterwards', async () => {
        api.updateRecord.mockImplementationOnce(async () => { setLists([], [gone()]); return gone() })
        await cancel()
        expect(api.updateRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', LAB,
          { expectedRowVersion: 3, changeReason: 'Sample clotted (fictional)', status: 'cancelled' })
        expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
        expect(screen.getByText('Cancelled')).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull()
        expect(document.body.textContent).not.toMatch(/contact the laboratory|takes a new lab request|is enough/i)
        // The test may still be needed: it is asked for again from here.
        expect(screen.getByRole('button', { name: 'New lab request' })).toBeTruthy()
      })

      it.each([
        ['the laboratory is working on it after all', () => rejected({ ownProgress: labProgress('received', { receivedAt: AT_1040, sampleRejected: false }) }),
          `${FACILITY_NAME} laboratory has this request now, so it was not cancelled here. Contact the laboratory if the test should not be done.`],
        ['a colleague changed it', () => rejected({ rowVersion: 4 }), 'This lab request changed since it was loaded, so it was not cancelled. Check the request.'],
        ['a colleague cancelled it', gone, 'This lab request is already cancelled.'],
      ])('reads the request again first, and says why it is not cancelled where %s', async (_when, now, words) => {
        await cancel(() => setLists([], [now()]))
        expect(api.updateRecord).not.toHaveBeenCalled()
        expect((await screen.findByRole('alert')).textContent).toBe(words)
      })

      it.each([
        ['the check', () => api.records, 'This page couldn’t check whether the laboratory has this request now, so it was not cancelled. Try again.'],
        ['the cancellation', () => api.updateRecord, 'Health ID didn’t confirm the cancellation. This request still stands. Cancel it again if the test should not be done.'],
      ])('keeps the reason where %s has no answer, and says that it can be cancelled again', async (_what, call, words) => {
        await cancel(() => call().mockRejectedValueOnce(new HidApiError(0, 'No answer')))
        expect((await screen.findByRole('alert')).textContent).toBe(words)
        expect(field('Reason for change').value).toBe('Sample clotted (fictional)')
      })

      it('is not offered to someone who can’t change the request, nor is a new one', async () => {
        api.consentStatus.mockResolvedValue({ writeAllowed: false })
        setLists([], [rejected()])
        await openOrder('laboratory', LAB)
        expect(await screen.findByText(NEW_REQUEST)).toBeTruthy()
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull())
        expect(screen.queryByRole('button', { name: 'New lab request' })).toBeNull()
        expect(document.body.textContent).not.toContain(ENOUGH)
      })
    })

    it.each([
      ['the answer says no sample was rejected', { sampleRejected: false, sampleRejectedAt: null }],
      ['the answer doesn’t say (an EHR before the mark)', {}],
    ])('stays as it was where %s', async (_what, marks) => {
      setLists([], [rejected({ ownProgress: labProgress('received', { receivedAt: AT_1040, ...marks }) })])
      await openOrder('laboratory', LAB)
      expect(screen.getByText(WORKING)).toBeTruthy()
      expect(screen.queryByText(NEW_REQUEST)).toBeNull()
      expect(document.body.textContent).not.toMatch(/reject/i)
    })
  })

  describe('an active lab request whose result the laboratory withdrew', () => {
    /** Once the released results have been read: until then the page doesn't say that the test is optional, as it may have been critical. */
    const WORDS = 'The lab withdrew this result. Ask for the test again if it is still needed.'
    const GONE = 'The lab withdrew this result.'
    const PHONE = 'It may have been critical: phone the lab.'
    const UNREAD = `${GONE} We couldn’t read why. ${PHONE}`
    const UNSHOWN = `${GONE} This page can’t show why. ${PHONE}`
    const CLOSE_ONLY = 'Cancel this request only after the doctor looking after this patient knows.'
    const withdrawn = (fields: Record<string, unknown> = {}) => labRequest({ status: 'active', rowVersion: 3, orderRoute: null,
      ownProgress: labProgress('result_withdrawn', { receivedAt: AT_1040 }), ...fields })

    it('says so above both cards, once, and asks nothing of the laboratory', async () => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], [withdrawn()])
      await openOrder('laboratory', LAB)
      expect(screen.getByText(UNSHOWN).closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
      expect(document.body.textContent!.split(GONE)).toHaveLength(2)
      expect(document.body.textContent).not.toMatch(/still needed|Open the request/)
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
      expect(document.body.textContent).not.toMatch(/Lab may already be working|Progress not available|Not received by|contact the laboratory/i)
      expect(document.body.textContent).not.toMatch(/doctor (was|has been) told/)
    })

    it.each([
      ['its only result', withdrawn()],
      ['one of its results', withdrawn({ ownProgress: labProgress('some_results_ready', { lastResultAt: AT_1105, withdrawn: true }) })],
    ])('offers no other laboratory where %s was withdrawn, as the EHR sends none that this one has', async (_which, order) => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'ehr.order-route.send']
      setLists([], [order], { crossFacilityOrders: true })
      await openOrder('laboratory', LAB)
      expect(screen.getByRole('button', { name: 'New lab request' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Send to another laboratory' })).toBeNull()
    })

    it('shows by itself what the laboratory withdrew, and can still hide it', async () => {
      staff.permissions = [...READ_WRITE, 'lab.result.released.read']
      api.labReleasedResultsForOrder.mockResolvedValue({ workItemId: 'work-item-1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID,
        acceptedAt: AT_1040, test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, results: [{ id: 'r1', executionId: 'x1', status: 'entered_in_error',
          verificationStatus: 'entered_in_error', currentVersion: 1, currentReleasedVersion: null, revisions: [], withdrawal: { at: AT_1040, reason: 'other_person', releasedAt: AT_1040 } }] })
      setLists([], [withdrawn()])
      await openOrder('laboratory', LAB)
      expect(await screen.findByText(/this was not this patient’s result\. It could be seen from .* Look again at anything decided because of it\./)).toBeTruthy()
      expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(1)
      fireEvent.click(screen.getByRole('button', { name: 'Hide released results' }))
      expect(screen.queryByText(/this was not this patient’s result/)).toBeNull()
      expect(screen.getByRole('button', { name: 'View released results' })).toBeTruthy()
    })

    const labAnswer = (result: Record<string, unknown>) => ({ workItemId: 'work-item-1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID,
      acceptedAt: AT_1040, test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, results: [{ id: 'r1', executionId: 'x1', currentVersion: 1, ...result }] })
    const RELEASED = labAnswer({ status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1, revisions: [{ version: 1, resultType: 'numeric', numericValue: 7.1,
      textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'critical_candidate', entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released',
      enteredAt: AT_1040, releasedAt: AT_1040, correctionReason: null }] })
    const TAKEN_BACK = labAnswer({ status: 'entered_in_error', verificationStatus: 'entered_in_error', currentReleasedVersion: null, revisions: [],
      withdrawal: { at: AT_1040, reason: 'other_person', releasedAt: AT_1040, wasCritical: true } })
    const CRITICAL_GONE = 'A critical result was withdrawn: it was not this patient’s. Look again at anything done because of it.'
    const VALUE = /7\.1|g\/dL|critical candidate/
    const BELOW = 'Read when and why below, under “Released results”.'
    /** The notice above both cards, which a phone shows first: its lines, or null. */
    const notice = () => {
      const box = screen.queryByRole('note', { name: 'Withdrawn by the lab' })
      if (box) expect(box.compareDocumentPosition(screen.getByText('Saved record')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      return box && [...box.querySelectorAll('p')].map(line => line.textContent)
    }
    const inCard = (words: string) => screen.getAllByText(words).some(line => !line.closest('[role="note"]'))

    describe('says first, above everything else on the page', () => {
      const reads = async (value: unknown, order = withdrawn()) => {
        staff.permissions = [...READ_WRITE, 'lab.result.released.read']
        api.labReleasedResultsForOrder.mockResolvedValue(value)
        setLists([], [order])
        await openOrder('laboratory', LAB)
        await screen.findByText(/accepted by Lab/)
      }
      const without = (reason: string | null) => labAnswer({ status: 'entered_in_error', verificationStatus: 'entered_in_error', currentReleasedVersion: null, revisions: [],
        withdrawal: { at: AT_1040, reason, releasedAt: AT_1040 } })

      it('that a critical one was withdrawn and whose it was not, before to ask for the test again', async () => {
        await reads(TAKEN_BACK)
        expect(notice()).toEqual([CRITICAL_GONE, WORDS, BELOW])
      })

      it.each([
        ['other_person', 'A result was withdrawn: it was not this patient’s. Look again at anything decided because of it.'],
        ['sample_mix_up', 'A result was withdrawn: the sample may not be this patient’s. Look again at anything decided because of it.'],
        ['result_not_reliable', 'A result was withdrawn: the test or the machine went wrong. Look again at anything decided because of it.'],
        [null, 'A result was withdrawn. Look again at anything decided because of it.'],
      ])('why, and to look again: %s', async (reason, words) => {
        await reads(without(reason))
        expect(notice()).toEqual([words, WORDS, BELOW])
      })

      it.each([
        ['sample_mix_up', 'A critical result was withdrawn: the sample may not be this patient’s. It may still be true. See the patient, and repeat the test now.'],
        ['sample_unusable', 'A critical result was withdrawn: the sample was not good enough. It may still be true. See the patient, and repeat the test now.'],
        ['result_not_reliable', 'A critical result was withdrawn: the test or the machine went wrong. It may still be true. See the patient, and repeat the test now.'],
        [null, 'A critical result was withdrawn. It may still be true. See the patient, and repeat the test now.'],
      ])('that a critical one may still be true, and to repeat the test now, never only if it is still needed: %s', async (reason, words) => {
        await reads(labAnswer({ ...without(reason).results[0]!, withdrawal: { at: AT_1040, reason, releasedAt: AT_1040, wasCritical: true } }))
        expect(notice()).toEqual([words, BELOW])
      })

      it('that a critical one was the wrong test, or entered twice', async () => {
        await reads(labAnswer({ ...without(null).results[0]!, withdrawal: { at: AT_1040, reason: 'wrong_test_or_double', releasedAt: AT_1040, wasCritical: true } }))
        expect(notice()).toEqual(['A critical result was withdrawn: wrong test, or entered twice. Look at the results that stand, and phone the lab if you are unsure.', WORDS, BELOW])
      })

      it('both to repeat a critical one now, and to ask for the other test again if it is still needed', async () => {
        const critical = { ...without(null).results[0]!, id: 'r2', withdrawal: { at: AT_1040, reason: 'sample_unusable', releasedAt: AT_1040, wasCritical: true } }
        await reads({ ...TAKEN_BACK, results: [...without('result_not_reliable').results, critical] })
        expect(notice()).toEqual(['A critical result was withdrawn: the sample was not good enough. It may still be true. See the patient, and repeat the test now.',
          'A result was withdrawn: the test or the machine went wrong. Look again at anything decided because of it.', WORDS, BELOW])
      })

      it('each of two once, the critical one first', async () => {
        await reads({ ...TAKEN_BACK, results: [...without('sample_mix_up').results, ...TAKEN_BACK.results, ...without('sample_mix_up').results] })
        expect(notice()).toEqual([CRITICAL_GONE, 'A result was withdrawn: the sample may not be this patient’s. Look again at anything decided because of it.', WORDS, BELOW])
      })

      it('that there is more below while the results are read, and not once they are hidden', async () => {
        staff.permissions = [...READ_WRITE, 'lab.result.released.read']
        api.labReleasedResultsForOrder.mockReturnValue(new Promise(() => {}))
        setLists([], [withdrawn()])
        await openOrder('laboratory', LAB)
        expect(notice()).toEqual([GONE, BELOW])
        fireEvent.click(screen.getByRole('button', { name: 'Hide released results' }))
        expect(notice()).toEqual([`${GONE} Press “View released results” to see why.`])
      })

      it('where they can’t be read, that it may have been critical and to phone the lab, until they are read', async () => {
        staff.permissions = [...READ_WRITE, 'lab.result.released.read']
        api.labReleasedResultsForOrder.mockRejectedValueOnce(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
        setLists([], [withdrawn()])
        await openOrder('laboratory', LAB)
        await waitFor(() => expect(notice()).toEqual([UNREAD]))
        expect(document.body.textContent).not.toMatch(/still needed/)
        fireEvent.click(screen.getByRole('button', { name: 'Hide released results' }))
        expect(notice()).toEqual([UNREAD])
        api.labReleasedResultsForOrder.mockResolvedValue(TAKEN_BACK)
        fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
        await waitFor(() => expect(notice()).toEqual([CRITICAL_GONE, WORDS, BELOW]))
      })

      it('what was read before stays where reading it again fails, and nothing points to an error', async () => {
        await reads(TAKEN_BACK)
        api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' })) })
        await waitFor(() => expect(notice()).toEqual([CRITICAL_GONE, WORDS]))
      })

      it('of a request that is with another facility since, that this page can’t show why', async () => {
        staff.permissions = [...READ_WRITE, 'lab.result.released.read']
        setLists([], [withdrawn({ orderRoute: route() })], { crossFacilityOrders: true })
        await openOrder('laboratory', LAB)
        expect(savedValue('Laboratory progress').lead).toBe(UNSHOWN)
        expect(document.body.textContent).not.toMatch(/still needed|Open the request/)
      })

      it('it still once the request is closed', async () => {
        await reads(TAKEN_BACK, withdrawn({ status: 'completed', rowVersion: 4 }))
        expect(notice()).toEqual([CRITICAL_GONE, WORDS, BELOW])
        expect(screen.queryByText('Laboratory progress')).toBeNull()
      })

      it('nothing where no result was withdrawn', async () => {
        await openReady()
        expect(notice()).toBeNull()
      })
    })

    describe('one that was never released', () => {
      // The laboratory phones an urgent value before it releases it, so somebody may know it.
      const NEVER = 'The result the lab withdrew was never released here. If the lab phoned it to you, do not use it.'
      const UNSEEN = 'That result was never released here. If the lab phoned it to you, do not use it.'
      const flagged = () => withdrawn({ ownProgress: labProgress('results_ready', { receivedAt: AT_1040, lastResultAt: AT_1105, withdrawn: true }) })
      const reader = () => { staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'lab.result.released.read'] }

      it('says so, and never to wait for it', async () => {
        reader()
        api.labReleasedResultsForOrder.mockResolvedValue({ ...RELEASED, results: [] })
        setLists([], [withdrawn()])
        await openOrder('laboratory', LAB)
        expect(await screen.findByText(NEVER)).toBeTruthy()
        expect(notice()).toEqual([WORDS, UNSEEN])
        expect(document.body.textContent).not.toMatch(/No result released yet|below stand|nobody outside the lab/)
      })

      it('says that the result it does show stands', async () => {
        reader()
        api.labReleasedResultsForOrder.mockResolvedValue(RELEASED)
        setLists([], [flagged()])
        await openOrder('laboratory', LAB)
        expect(await screen.findByText(NEVER)).toBeTruthy()
        expect(screen.getByText('The result below stands.')).toBeTruthy()
        expect(screen.getByText(/7\.1/)).toBeTruthy()
        expect(notice()).toEqual(['The lab withdrew a result on this request. Ask for that test again if it is still needed.', UNSEEN])
      })

      it('says it of several', async () => {
        reader()
        api.labReleasedResultsForOrder.mockResolvedValue({ ...RELEASED, results: [RELEASED.results[0]!, { ...RELEASED.results[0]!, id: 'r2', executionId: 'x2' }] })
        setLists([], [flagged()])
        await openOrder('laboratory', LAB)
        expect(await screen.findByText('The results below stand.')).toBeTruthy()
      })

      it('is not said of one that was: by the withdrawal itself, or by a version of it an older backend still lists', async () => {
        reader()
        const [stands] = RELEASED.results as unknown as { revisions: object[] }[]
        api.labReleasedResultsForOrder.mockResolvedValue({ ...RELEASED, results: [{ ...stands, currentVersion: 2, currentReleasedVersion: 2,
          revisions: [{ ...stands!.revisions[0], verificationStatus: 'entered_in_error' }, { ...stands!.revisions[0], version: 2, numericValue: 9.8 }] }] })
        setLists([], [flagged()])
        await openOrder('laboratory', LAB)
        expect(await screen.findByText(/9\.8/)).toBeTruthy()
        expect(document.body.textContent).not.toMatch(/never released/)
      })

      it('is not said by results read before the withdrawal, while they can’t be read again', async () => {
        await openReady()
        api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
        await orderReadAgain()
        expect(document.body.textContent).not.toMatch(/never released/)
        expect(notice()).toEqual([UNREAD])
      })

      it('is not said without the lab’s word that it withdrew one', async () => {
        reader()
        api.labReleasedResultsForOrder.mockResolvedValue({ ...RELEASED, results: [] })
        setLists([], [withdrawn({ ownProgress: labProgress('sample_collected', { receivedAt: AT_1040 }) })])
        await openOrder('laboratory', LAB)
        fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
        expect(await screen.findByText('No result released yet.')).toBeTruthy()
        expect(document.body.textContent).not.toMatch(/never released/)
      })
    })
    /** The page open on a request whose result is ready, then withdrawn by the laboratory and the order read again. */
    async function openReady() {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'lab.result.released.read']
      api.labReleasedResultsForOrder.mockResolvedValue(RELEASED)
      setLists([], [withdrawn({ ownProgress: labProgress('results_ready', { receivedAt: AT_1040, lastResultAt: AT_1040 }) })])
      await openOrder('laboratory', LAB)
      expect(api.labReleasedResultsForOrder).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'View released results' }))
      expect(await screen.findByText(/7\.1/)).toBeTruthy()
    }
    async function orderReadAgain(next = withdrawn(), words: string | RegExp = /^The lab withdrew this result\./) {
      setLists([], [next])
      if (!screen.queryByRole('button', { name: 'Send to Lab' })) {
        // One with a withdrawn result isn't sent: resumed, it is read again.
        api.updateRecord.mockResolvedValueOnce(next)
        fireEvent.click(screen.getByRole('button', { name: 'Resume and send to Lab' }))
        change('Reason for change', 'Goes on (fictional)')
        await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
        expect(await screen.findByText(words)).toBeTruthy()
        return
      }
      api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      expect(await screen.findByText(words)).toBeTruthy()
    }

    it('takes the value away at once where the results were open before, and reads them again', async () => {
      await openReady()
      api.labReleasedResultsForOrder.mockResolvedValue(TAKEN_BACK)
      await orderReadAgain()
      await waitFor(() => expect(inCard(CRITICAL_GONE)).toBe(true))
      expect(screen.getByText(/this was not this patient’s result/)).toBeTruthy()
      expect(document.body.textContent).not.toMatch(VALUE)
      expect(screen.queryByRole('button', { name: 'Print result' })).toBeNull()
      expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
    })

    it('takes it away also where that read fails', async () => {
      await openReady()
      api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
      await orderReadAgain()
      expect(document.body.textContent).not.toMatch(VALUE)
      expect(screen.queryByRole('button', { name: 'Print result' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Hide released results' })).toBeTruthy()
    })

    it('opens them again where they had been hidden before', async () => {
      await openReady()
      fireEvent.click(screen.getByRole('button', { name: 'Hide released results' }))
      api.labReleasedResultsForOrder.mockResolvedValue(TAKEN_BACK)
      await orderReadAgain()
      await waitFor(() => expect(inCard(CRITICAL_GONE)).toBe(true))
    })

    it.each(['result_withdrawn', 'unknown'])('keeps the critical line after the request is cancelled here (%s)', async status => {
      staff.permissions = [...READ_WRITE, 'lab.result.released.read']
      api.labReleasedResultsForOrder.mockResolvedValue(TAKEN_BACK)
      api.updateRecord.mockImplementationOnce(async () => {
        const now = withdrawn({ status: 'cancelled', rowVersion: 4, ownProgress: labProgress(status, { receivedAt: AT_1040 }) }); setLists([], [now]); return now })
      setLists([], [withdrawn()])
      await openOrder('laboratory', LAB)
      await waitFor(() => expect(inCard(CRITICAL_GONE)).toBe(true))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
      change('Reason for change', 'Repeat requested (fictional)')
      await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
      const dialog = await screen.findByRole('alertdialog', { name: 'Cancel request?' })
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' })) })
      expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
      expect(inCard(CRITICAL_GONE)).toBe(true)
      expect(screen.getByText(/this was not this patient’s result/)).toBeTruthy()
      expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(1)
    })

    it.each(['cancelled', 'completed', 'entered_in_error'])('shows it by itself to whoever opens the request later (%s)', async status => {
      staff.permissions = [...READ_WRITE, 'lab.result.released.read']
      api.labReleasedResultsForOrder.mockResolvedValue(TAKEN_BACK)
      setLists([], [withdrawn({ status, rowVersion: 4 })])
      await openOrder('laboratory', LAB)
      await waitFor(() => expect(inCard(CRITICAL_GONE)).toBe(true))
      await act(async () => {})
      expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(1)
    })

    describe('while another result of the request stands', () => {
      const ONE_GONE = 'The lab withdrew a result on this request. Ask for that test again if it is still needed.'
      const ONE = 'The lab withdrew a result on this request.'
      const ONE_UNSHOWN = `${ONE} This page can’t show why. ${PHONE}`
      const PROGRESS = 'Some results ready 30 Oct 2026, 11:05. A result was withdrawn.'
      const flagged = (status = 'some_results_ready', fields: Record<string, unknown> = {}) => withdrawn({
        ownProgress: labProgress(status, { receivedAt: AT_1040, lastResultAt: AT_1105, withdrawn: true }), ...fields })
      const other = { ...RELEASED.results[0]!, id: 'r2', executionId: 'x2', revisions: [{ ...(RELEASED.results[0] as unknown as { revisions: object[] }).revisions[0], numericValue: 9.8, abnormalFlag: 'normal' }] }
      const both = (first: typeof RELEASED) => ({ ...first, results: [...first.results, other] })
      const reader = () => { staff.permissions = [...READ_WRITE, 'lab.result.released.read'] }

      it.each([['some_results_ready', PROGRESS], ['results_ready', 'Results ready 30 Oct 2026, 11:05. A result was withdrawn.']])(
        'opens the released results by itself and says so (%s)', async (status, words) => {
          reader()
          api.labReleasedResultsForOrder.mockResolvedValue(both(TAKEN_BACK))
          setLists([], [flagged(status)])
          await openOrder('laboratory', LAB)
          await waitFor(() => expect(inCard(CRITICAL_GONE)).toBe(true))
          expect(screen.getByText(/9\.8/)).toBeTruthy()
          expect(document.body.textContent).not.toMatch(/7\.1/)
          expect(notice()).toEqual([CRITICAL_GONE, ONE_GONE, BELOW])
          expect(screen.getByText(words)).toBeTruthy()
          await act(async () => {})
          expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(1)
          expect(api.records.mock.calls.length).toBeGreaterThan(0)
          const reads = api.records.mock.calls.length
          fireEvent.click(screen.getByRole('button', { name: 'Hide released results' }))
          // The page still says it, above both cards.
          expect(inCard(CRITICAL_GONE)).toBe(false)
          expect(notice()).toEqual([CRITICAL_GONE, ONE_GONE])
          expect(screen.getByText(ONE_GONE)).toBeTruthy()
          expect(api.records.mock.calls).toHaveLength(reads)
        })

      it('says so to someone who can’t read the results, and opens nothing without the flag', async () => {
        staff.permissions = READ_WRITE
        setLists([], [flagged()])
        await openOrder('laboratory', LAB)
        expect(notice()).toEqual([ONE_UNSHOWN])
        expect(api.labReleasedResultsForOrder).not.toHaveBeenCalled()
        cleanup()
        reader()
        setLists([], [withdrawn({ ownProgress: labProgress('some_results_ready', { lastResultAt: AT_1105 }) })])
        await openOrder('laboratory', LAB)
        expect(screen.getByText('Some results ready 30 Oct 2026, 11:05')).toBeTruthy()
        expect(notice()).toBeNull()
        expect(api.labReleasedResultsForOrder).not.toHaveBeenCalled()
      })

      describe('asks for it again on a new request, never with Send to Lab, which repeats nothing', () => {
        const actions = () => ['New lab request', 'Send to Lab'].filter(name => screen.queryByRole('button', { name }))
        const BAD_SAMPLE = labAnswer({ status: 'entered_in_error', verificationStatus: 'entered_in_error', currentReleasedVersion: null, revisions: [],
          withdrawal: { at: AT_1040, reason: 'sample_unusable', releasedAt: AT_1040, wasCritical: true } })
        const sender = () => { staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'lab.result.released.read'] }

        it('beside “repeat the test now”', async () => {
          sender()
          api.labReleasedResultsForOrder.mockResolvedValue(both(BAD_SAMPLE))
          setLists([], [flagged()])
          await openOrder('laboratory', LAB)
          await waitFor(() => expect(notice()).toEqual([
            'A critical result was withdrawn: the sample was not good enough. It may still be true. See the patient, and repeat the test now.', BELOW]))
          expect(screen.getByText(/9\.8/)).toBeTruthy()
          expect(actions()).toEqual(['New lab request'])
          fireEvent.click(screen.getByRole('button', { name: 'New lab request' }))
          expect(await screen.findByRole('heading', { level: 1, name: 'Add lab requests' })).toBeTruthy()
        })

        it('also where only the released results say so, as with an older backend', async () => {
          await openReady()
          expect(actions()).toEqual(['Send to Lab'])
          api.labReleasedResultsForOrder.mockResolvedValue(both(BAD_SAMPLE))
          setLists([], [withdrawn({ ownProgress: labProgress('some_results_ready', { lastResultAt: AT_1105 }) })])
          await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' })) })
          await waitFor(() => expect(actions()).toEqual(['New lab request']))
        })

        it.each(['completed', 'cancelled'])('also once the request is closed (%s)', async status => {
          sender()
          api.labReleasedResultsForOrder.mockResolvedValue(both(BAD_SAMPLE))
          setLists([], [flagged('some_results_ready', { status })])
          await openOrder('laboratory', LAB)
          await waitFor(() => expect(actions()).toEqual(['New lab request']))
        })

        it('and doesn’t say to ask a colleague to send it', async () => {
          staff.permissions = [...READ_WRITE, 'lab.result.released.read']
          api.labReleasedResultsForOrder.mockResolvedValue(both(BAD_SAMPLE))
          setLists([], [flagged()])
          await openOrder('laboratory', LAB)
          expect(actions()).toEqual(['New lab request'])
          expect(document.body.textContent).not.toMatch(/use Send to Lab/)
        })

        it('not to someone who can’t change the record', async () => {
          sender()
          api.consentStatus.mockResolvedValue({ writeAllowed: false })
          api.labReleasedResultsForOrder.mockResolvedValue(both(BAD_SAMPLE))
          setLists([], [flagged()])
          await openOrder('laboratory', LAB)
          await waitFor(() => expect(notice()).toHaveLength(2))
          expect(actions()).toEqual([])
        })
      })

      it('says that it may have been critical where the results can’t be read', async () => {
        reader()
        api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
        setLists([], [flagged()])
        await openOrder('laboratory', LAB)
        await waitFor(() => expect(notice()).toEqual([`${ONE} We couldn’t read why. ${PHONE}`]))
      })

      it('says it on the request’s row too, as a caution', async () => {
        setLists([], [flagged()])
        const rowOf = await rows()
        expect(within(rowOf('Laboratory · Haemoglobin').row).getByText(PROGRESS).className).toContain('hid-ehr-clinical-caution-line')
      })

      it('a cancelled request with a withdrawal never released settles: its reads do not go round', async () => {
        reader()
        api.labReleasedResultsForOrder.mockResolvedValue({ ...RELEASED, results: [other] })
        setLists([], [flagged('some_results_ready', { status: 'cancelled', rowVersion: 4 })])
        await openOrder('laboratory', LAB)
        expect(await screen.findByText(/9\.8/)).toBeTruthy()
        for (let turn = 0; turn < 5; turn += 1) await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
        expect(api.labReleasedResultsForOrder.mock.calls.length).toBeLessThanOrEqual(2)
      })

      describe('found with "Refresh released results"', () => {
        const refresh = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' })) })

        it('reads the order again, so that it no longer says that the results are ready', async () => {
          await openReady()
          expect(screen.getByText('Results ready 30 Oct 2026, 10:40')).toBeTruthy()
          api.labReleasedResultsForOrder.mockResolvedValue(TAKEN_BACK)
          setLists([], [withdrawn()])
          await refresh()
          expect(await screen.findByText(WORDS)).toBeTruthy()
          expect(inCard(CRITICAL_GONE)).toBe(true)
          expect(document.body.textContent).not.toMatch(/Results ready/)
          await act(async () => {})
          // The card has just been read: not once more for it.
          expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
        })

        it('does not say so either while the order can’t be read again', async () => {
          await openReady()
          api.labReleasedResultsForOrder.mockResolvedValue(TAKEN_BACK)
          api.records.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
          await refresh()
          await waitFor(() => expect(inCard(CRITICAL_GONE)).toBe(true))
          expect(screen.getByText(ONE_GONE)).toBeTruthy()
          expect(document.body.textContent).not.toMatch(/Results ready/)
        })

        it('says what stands beside it where another result is still released', async () => {
          await openReady()
          api.labReleasedResultsForOrder.mockResolvedValue(both(TAKEN_BACK))
          setLists([], [flagged()])
          await refresh()
          expect(await screen.findByText(PROGRESS)).toBeTruthy()
          expect(screen.getByText(ONE_GONE)).toBeTruthy()
          expect(screen.getByText(/9\.8/)).toBeTruthy()
          await act(async () => {})
          expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
        })

        it('with an older backend, which sends no flag, still says so, and reads the order once', async () => {
          await openReady()
          api.labReleasedResultsForOrder.mockResolvedValue(both(TAKEN_BACK))
          setLists([], [withdrawn({ ownProgress: labProgress('some_results_ready', { lastResultAt: AT_1105 }) })])
          const reads = api.records.mock.calls.length
          await refresh()
          expect(await screen.findByText(ONE_GONE)).toBeTruthy()
          await act(async () => {})
          expect(api.records.mock.calls).toHaveLength(reads + 1)
          expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
        })
      })

      it('takes a second result’s value away where a third one stands', async () => {
        staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'lab.result.released.read']
        api.labReleasedResultsForOrder.mockResolvedValue(both(TAKEN_BACK))
        setLists([], [flagged('some_results_ready', { status: 'on_hold' })])
        await openOrder('laboratory', LAB)
        expect(await screen.findByText(/9\.8/)).toBeTruthy()
        api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
        await orderReadAgain(flagged('some_results_ready', { ownProgress: labProgress('some_results_ready', { receivedAt: AT_1040, lastResultAt: AT_1040, withdrawn: true }) }),
          'Some results ready 30 Oct 2026, 10:40. A result was withdrawn.')
        expect(document.body.textContent).not.toMatch(/9\.8/)
      })

      it('takes a second result’s value away once the order says that nothing is left', async () => {
        staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'lab.result.released.read']
        api.labReleasedResultsForOrder.mockResolvedValue(both(TAKEN_BACK))
        setLists([], [flagged('some_results_ready', { status: 'on_hold' })])
        await openOrder('laboratory', LAB)
        expect(await screen.findByText(/9\.8/)).toBeTruthy()
        api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'DEPENDENCY_UNAVAILABLE' }))
        await orderReadAgain()
        expect(document.body.textContent).not.toMatch(/9\.8/)
      })
    })

    it('opens a new lab request for the same consultation', async () => {
      setLists([], [withdrawn()])
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: 'New lab request' }))
      expect(await screen.findByRole('heading', { level: 1, name: 'Add lab requests' })).toBeTruthy()
    })

    it('can be closed, once the doctor knows', async () => {
      api.updateRecord.mockImplementationOnce(async () => { const now = withdrawn({ status: 'cancelled', rowVersion: 4 }); setLists([], [now]); return now })
      setLists([], [withdrawn()])
      await openOrder('laboratory', LAB)
      expect(screen.getByText(CLOSE_ONLY)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
      change('Reason for change', 'Repeat requested (fictional)')
      await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
      const dialog = await screen.findByRole('alertdialog', { name: 'Cancel request?' })
      expect(within(dialog).getByText(CLOSE_ONLY)).toBeTruthy()
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' })) })
      expect(api.updateRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', LAB,
        { expectedRowVersion: 3, changeReason: 'Repeat requested (fictional)', status: 'cancelled' })
      expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
      // A cancelled request asks no one to stop a test: there is none.
      expect(document.body.textContent).not.toMatch(/isn’t told that it was cancelled|Contact the laboratory/)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('is not closed where the laboratory has a new result by then', async () => {
      setLists([], [withdrawn()])
      await openOrder('laboratory', LAB)
      setLists([], [withdrawn({ ownProgress: labProgress('received', { receivedAt: AT_1040 }) })])
      fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
      change('Reason for change', 'Repeat requested (fictional)')
      await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
      const dialog = await screen.findByRole('alertdialog', { name: 'Cancel request?' })
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' })) })
      expect(api.updateRecord).not.toHaveBeenCalled()
      expect((await screen.findByRole('alert')).textContent).toMatch(/so it was not cancelled here/)
    })

    it('offers someone who can only read it neither, and still says it', async () => {
      api.consentStatus.mockResolvedValue({ writeAllowed: false })
      setLists([], [withdrawn()])
      await openOrder('laboratory', LAB)
      expect(screen.getByText(UNSHOWN)).toBeTruthy()
      for (const name of ['Cancel request', 'New lab request']) expect(screen.queryByRole('button', { name })).toBeNull()
    })
  })

  describe('an active lab request this hospital’s laboratory has no copy of', () => {
    const notReceived = `Not received by ${FACILITY_NAME} laboratory yet`
    const WORKING = /^Lab may already be working on this request/
    const ENOUGH = 'The laboratory doesn’t have this request, so cancelling it here is enough.'
    const uncopied = (fields: Record<string, unknown> = {}) => labRequest({ status: 'active', rowVersion: 3, orderRoute: null, ownProgress: labProgress('not_received'), ...fields })

    it('says so with Send to Lab where that is offered, and nothing beside it that contradicts it', async () => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], [uncopied()])
      await openOrder('laboratory', LAB)
      const line = screen.getByText(`${notReceived}. Press Send to Lab, or contact the laboratory.`)
      expect(line.closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
      expect(screen.getByRole('button', { name: 'Send to Lab' })).toBeTruthy()
      expect(screen.queryByText(WORKING)).toBeNull()
      expect(screen.getByRole('button', { name: 'Cancel request' })).toBeTruthy()
      expect(screen.getByText(ENOUGH)).toBeTruthy()
      // Said once on the page, with what to do.
      expect(screen.getAllByText(/Not received by/)).toHaveLength(1)
    })

    it('says to contact the laboratory where Send to Lab is not offered, with who may send under it', async () => {
      setLists([], [uncopied()])
      await openOrder('laboratory', LAB)
      const line = screen.getByText(`${notReceived}. Contact the laboratory.`)
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
      const others = screen.getByText(/^If the Laboratory may not have this request, ask someone who may send requests to Lab/)
      expect(line.compareDocumentPosition(others) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    const ended = (fields: Record<string, unknown>) => ({ orderRoute: route({ endedAt: '2026-10-30T10:00:00.000Z', resendAllowed: true, ...fields }) })

    it.each([
      ['another laboratory declined it', ended({ effectiveState: 'declined', endedKind: 'declined' }), 'Press Send to Lab, or contact the laboratory.'],
      ['another laboratory did not accept it in time', ended({ effectiveState: 'expired', endedKind: 'expired' }), 'Press Send to Lab, or contact the laboratory.'],
      ['it was withdrawn from another laboratory', ended({ effectiveState: 'withdrawn', endedKind: 'clinician' }), 'Press Send to Lab, or contact the laboratory.'],
      // The patient said no to that laboratory: whether they want the test here is theirs to say.
      ['the patient stopped it going to another laboratory', ended({ effectiveState: 'withdrawn', endedKind: 'patient' }), 'Ask the patient before you send it.'],
    ])('says so where %s, with what to do', async (_what, fields, next) => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'ehr.order-route.send']
      setLists([], [uncopied(fields)], { crossFacilityOrders: true })
      await openOrder('laboratory', LAB)
      expect(screen.getByText(`${notReceived}. ${next}`)).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Send to Lab' })).toBeTruthy()
      expect(screen.queryByText(WORKING)).toBeNull()
    })

    it.each([
      ['may change requests but not send them', [...READ_WRITE], true],
      ['may only read requests', ['ehr.encounter.read', 'ehr.lab-request.read'], true],
      ['may send, where the patient approved reading only', [...READ_WRITE, 'lab.work-item.accept'], false],
    ])('says to ask the patient who stopped it, and who can send it then, to someone who %s', async (_who, permissions, writeAllowed) => {
      staff.permissions = permissions
      api.consentStatus.mockResolvedValue({ writeAllowed })
      setLists([], [uncopied(ended({ effectiveState: 'withdrawn', endedKind: 'patient' }))])
      await openOrder('laboratory', LAB)
      expect(await screen.findByText(`${notReceived}. Ask the patient if they still want the test here. If they do, someone who may send requests to Lab can send it.`)).toBeTruthy()
      // Nothing beside it asks for the send whatever the patient says.
      expect(document.body.textContent).not.toMatch(/before you send it|Press Send to Lab|ask someone who may send requests to Lab/)
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
    })

    it.each([
      ['waits at another laboratory', route()],
      ['was accepted by another laboratory, which then could not complete it', route({ effectiveState: 'cancelled', acceptedAt: AT_0930, endedAt: AT_1040, endedKind: 'receiving_unable' })],
    ])('does not say so where the request %s', async (_what, orderRoute) => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], [uncopied({ orderRoute })])
      await openOrder('laboratory', LAB)
      expect(document.body.textContent).not.toContain('Not received by')
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
    })

    it('stops saying so once Lab has accepted it, before it is read again, and reads the consultation’s list afresh', async () => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], [uncopied()])
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
      api.sendLabRequestToLab.mockResolvedValueOnce({ sourceEhrOrderVersion: 3, acceptedAt: AT_1040 })
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
      expect(await screen.findByText('Lab accepted this lab request at its current version.')).toBeTruthy()
      expect(screen.queryByText(/Not received by/)).toBeNull()
      expect(screen.getByText(WORKING)).toBeTruthy()
      setLists([], [labRequest({ status: 'active', rowVersion: 3, orderRoute: null, ownProgress: labProgress('received', { receivedAt: AT_1040 }) })])
      fireEvent.click(screen.getByRole('button', { name: 'Back to consultation' }))
      await screen.findByRole('list', { name: 'Orders from this consultation' })
      expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', { cursor: undefined, fresh: true })
      expect(document.body.textContent).not.toContain('Not received by')
    })

    // Sent again, a request the laboratory holds as it is now would change nothing there.
    it.each([
      ['has it, and every result is ready', labProgress('results_ready', { receivedAt: AT_1040, collectedAt: AT_1040, lastResultAt: AT_1105 }), AT_0930, false],
      ['has it, and has done nothing yet', labProgress('received', { receivedAt: AT_1040 }), AT_0930, false],
      ['has it from before a change', labProgress('results_ready', { receivedAt: AT_0930, collectedAt: AT_0930, lastResultAt: AT_1105 }), AT_1040, true],
      ['could not be asked', labProgress('unknown'), AT_0930, true],
      ['has no copy', labProgress('not_received'), AT_0930, true],
    ])('offers Send to Lab only where it can do something: the laboratory %s', async (_what, ownProgress, updatedAt, offered) => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'lab.result.released.read']
      setLists([], [uncopied({ ownProgress, updatedAt })])
      await openOrder('laboratory', LAB)
      expect(screen.queryAllByRole('button', { name: 'Send to Lab' })).toHaveLength(offered ? 1 : 0)
      expect(screen.getByRole('button', { name: 'View released results' })).toBeTruthy()
    })

    const UNCLEAR = 'Lab did not confirm that it accepted this request, so the Laboratory may not have it: send again.'
    const HELD = 'Lab already holds an earlier version of this request, so this version was not sent and its changes are not in Lab. Contact the laboratory.'
    /** Opens the request, and its Send to Lab form. */
    const openToSend = async (fields: Record<string, unknown> = {}) => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'ehr.order-route.send']
      setLists([], [uncopied(fields)], { crossFacilityOrders: true })
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
    }
    /** Sends it there: Lab gives `refusal`, and `meanwhile` changes what is read next. */
    const sendUnclear = async (meanwhile: () => void, refusal = new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' }), fields: Record<string, unknown> = {}) => {
      await openToSend(fields)
      const reads = api.records.mock.calls.length
      api.sendLabRequestToLab.mockImplementationOnce(async () => { meanwhile(); throw refusal })
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
      await waitFor(() => expect(api.records.mock.calls.length).toBeGreaterThan(reads))
      await act(async () => {})
    }
    const unread = () => { api.records.mockRejectedValue(new HidApiError(503, 'Unavailable')) }
    const received = (fields: Record<string, unknown> = {}) => uncopied({ ownProgress: labProgress('received', { receivedAt: AT_1040 }), ...fields })
    const closeForm = () => fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[0]!)

    it('keeps on the page what a send with no clear answer said, once its form is closed and the request can’t be read', async () => {
      await sendUnclear(unread)
      expect(screen.getByRole('alert').textContent).toBe(UNCLEAR)
      expect(screen.getAllByText(UNCLEAR)).toHaveLength(1)
      closeForm()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByText(UNCLEAR).closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
      expect(screen.queryByText(/^Not received by/)).toBeNull()
      // Sent again from there, and accepted: over.
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
      expect(screen.queryByText(UNCLEAR)).toBeNull()
      api.sendLabRequestToLab.mockResolvedValueOnce({ sourceEhrOrderVersion: 3, acceptedAt: AT_1040 })
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
      expect(await screen.findByText('Lab accepted this lab request at its current version.')).toBeTruthy()
      expect(screen.queryByText(UNCLEAR)).toBeNull()
      expect(screen.queryByText(/^Not received by/)).toBeNull()
    })

    it('says that the laboratory received it, and closes the form, where the request read again shows that', async () => {
      await sendUnclear(() => setLists([], [received()], { crossFacilityOrders: true }))
      expect(screen.getByText(`${FACILITY_NAME} laboratory has this request.`).closest('[role="status"]')).not.toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(savedValue('Laboratory progress').lead).toMatch(/^Sent to .* at /)
      expect(screen.getAllByRole('button', { name: 'Send to Lab' })).toHaveLength(1)
      expect(document.body.textContent).not.toContain('may not have it')
      expect(screen.queryByText(/^Not received by/)).toBeNull()
      await waitFor(() => expect(document.activeElement?.textContent).toBe('Actions'))
    })

    // The laboratory's progress doesn't say which version it holds: only a request it had no copy of just before can't be an earlier one.
    it.each([
      ['had a copy before the press', { ownProgress: labProgress('received', { receivedAt: AT_1040 }) }],
      ['could not be asked before the press', { ownProgress: { status: 'unknown', receivedAt: null, collectedAt: null, lastResultAt: null } }],
    ])('keeps what the send said, also once its form is closed, where the laboratory %s: only what its progress answers is left out', async (_when, before) => {
      await sendUnclear(() => setLists([], [received()], { crossFacilityOrders: true }), undefined, before)
      if (screen.queryByRole('alert')) closeForm()
      expect(screen.getByText('Lab did not confirm that it accepted this request: send again.').closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
      expect(screen.getAllByRole('button', { name: 'Send to Lab' })).toHaveLength(1)
      expect(savedValue('Laboratory progress').lead).toMatch(/^Sent to .* at /)
      expect(document.body.textContent).not.toMatch(/has this request|may not have it/)
    })

    it('says that the laboratory has it where it couldn’t be asked before the press, and received the request as it is now', async () => {
      const unknown = { ownProgress: labProgress('unknown'), updatedAt: AT_0930 }
      await sendUnclear(() => setLists([], [received({ updatedAt: AT_0930 })], { crossFacilityOrders: true }), undefined, unknown)
      expect(screen.getByText(`${FACILITY_NAME} laboratory has this request.`)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
      expect(document.body.textContent).not.toMatch(/send (it )?again/i)
    })

    it.each([
      ['had a copy before the press', { ownProgress: labProgress('received', { receivedAt: AT_1040 }) }],
      ['could not be asked before the press', { ownProgress: { status: 'unknown', receivedAt: null, collectedAt: null, lastResultAt: null } }],
    ])('says only that the laboratory couldn’t be reached, never that the request may not have been sent, where the laboratory %s and has one now', async (_when, before) => {
      await sendUnclear(() => setLists([], [received()], { crossFacilityOrders: true }), new HidApiError(0, 'No answer'), before)
      if (screen.queryByRole('alert')) {
        expect(screen.getByRole('alert').textContent).toBe('We couldn’t reach the laboratory. Send it again.')
        closeForm()
      }
      expect(screen.getByText('We couldn’t reach the laboratory. Send it again.').closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
      expect(savedValue('Laboratory progress').lead).toMatch(/^Sent to .* at /)
      expect(document.body.textContent).not.toContain('may not have been sent')
    })

    /** Activates or resumes `before`: the EHR answers it active at version 4 with `labHandoff`, and what is read next is `after`. */
    const startAndRead = async (before: ReturnType<typeof labRequest>, button: string, after: () => void, labHandoff: unknown = { state: 'failed', status: 502, code: null }) => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], [before])
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: button }))
      change('Reason for change', 'Needed today (fictional)')
      api.updateRecord.mockImplementationOnce(async () => {
        after()
        return { ...labRequest({ status: 'active', rowVersion: 4 }), labHandoff }
      })
      await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
    }
    const draft = () => labRequest({ rowVersion: 3 })
    const ACTIVATE = 'Activate and send to Lab'

    it.each([
      ['did not confirm', { state: 'failed', status: 502, code: null }],
      ['refused', { state: 'failed', status: 409, code: 'LAB_TEST_UNKNOWN' }],
    ])('says that the laboratory has a draft just activated, where the request read since shows it, though Lab %s it at first', async (_what, handoff) => {
      await startAndRead(draft(), ACTIVATE, () => setLists([], [received({ rowVersion: 4 })]), handoff)
      expect((await screen.findByText(`${FACILITY_NAME} laboratory has this request.`)).closest('[role="status"]')).not.toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(document.body.textContent).not.toMatch(/have it|send it again|Not received by/)
    })

    // The laboratory may hold the version from before the hold, or one from before a later change.
    it.each([
      ['resumed', labRequest({ status: 'on_hold', rowVersion: 3 }), 'Resume and send to Lab', 4],
      ['activated, but changed again since', labRequest({ rowVersion: 3 }), ACTIVATE, 5],
    ])('keeps the warning after a request is %s, and says nothing there that its progress contradicts', async (what, before, button, rowVersion) => {
      await startAndRead(before, button, () => setLists([], [received({ rowVersion })]))
      expect((await screen.findByRole('alert')).textContent).toBe(`Lab request ${what.split(',')[0]} in the EHR: its status is saved, but Lab did not confirm it: to send it again, use Send to Lab on the request.`)
      expect(savedValue('Laboratory progress').lead).toMatch(/^Sent to .* at /)
      expect(document.body.textContent).not.toContain('has this request')
    })

    it('asks for no send after a resume where the laboratory has rejected the sample', async () => {
      await startAndRead(labRequest({ status: 'on_hold', rowVersion: 3 }), 'Resume and send to Lab', () => setLists([], [received({ rowVersion: 4,
        ownProgress: labProgress('received', { receivedAt: AT_1040, sampleRejected: true, sampleRejectedAt: AT_1105 }) })]))
      expect((await screen.findByRole('alert')).textContent).toBe('Lab request resumed in the EHR: its status is saved, but Lab did not confirm it.')
      expect(screen.getByText(/^The laboratory rejected the sample, so no result will come from this request/)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
    })

    it('keeps every word of the warning after an activation where the request, read since, does not show a copy', async () => {
      await startAndRead(draft(), ACTIVATE, () => setLists([], [uncopied({ rowVersion: 4 })]))
      expect((await screen.findByRole('alert')).textContent).toBe('Lab request activated in the EHR: its status is saved, but Lab did not confirm it, so the Laboratory may not have it: to send it again, use Send to Lab on the request.')
    })

    // Whoever is told to use Send to Lab finds it there: a request that can't be sent any more isn't asked for.
    const SAVED_BUT = 'Lab request activated in the EHR: its status is saved, but'
    it.each([
      ['Lab did not confirm it', { state: 'failed', status: 502, code: null }, { status: 'cancelled' }, `${SAVED_BUT} Lab did not confirm it, so the Laboratory may not have it.`],
      ['Lab refused it', { state: 'failed', status: 409, code: 'LAB_TEST_UNKNOWN' }, { status: 'on_hold' }, `${SAVED_BUT} Lab refused it.`],
      ['Lab found it changed', { state: 'failed', status: 409, code: 'LAB_ORDER_NOT_CURRENT' }, { orderRoute: route() },
        'Lab request activated in the EHR, but it changed again before Lab accepted it, and Lab may hold that later version: check the request. The list was reloaded.'],
    ])('leaves Send to Lab out of the warning after an activation where the request as read can’t be sent: %s', async (_what, handoff, fields, words) => {
      await startAndRead(draft(), ACTIVATE, () => setLists([], [uncopied({ rowVersion: 5, ...fields })]), handoff)
      expect((await screen.findByRole('alert')).textContent).toBe(words)
      expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
      expect(document.body.textContent).not.toContain('use Send to Lab')
    })

    it('keeps saying that Lab holds an earlier version after an activation, whatever the read since shows', async () => {
      await startAndRead(draft(), ACTIVATE, () => setLists([], [received({ rowVersion: 4 })]), { state: 'already_accepted', code: 'LAB_ORDER_ALREADY_ACCEPTED' })
      expect((await screen.findByRole('alert')).textContent).toBe('Lab request activated in the EHR, but Lab holds an earlier version of it, so this change is not in Lab. Contact the laboratory.')
      expect(document.body.textContent).not.toContain('has this request')
    })

    it('never says that the laboratory has no copy beside Lab’s answer to a resumed request that it holds an earlier version', async () => {
      const HOLDS = 'Lab request resumed in the EHR, but Lab holds an earlier version of it, so this change is not in Lab. Contact the laboratory.'
      await startAndRead(labRequest({ status: 'on_hold', rowVersion: 3 }), 'Resume and send to Lab', () => setLists([], [uncopied({ rowVersion: 4 })]),
        { state: 'already_accepted', code: 'LAB_ORDER_ALREADY_ACCEPTED' })
      expect((await screen.findByRole('alert')).textContent).toBe(HOLDS)
      expect(screen.getAllByText(HOLDS)).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull()
      expect(document.body.textContent).not.toMatch(/Not received by|Press Send to Lab|cancelling it here is enough/)
    })

    it.each([
      ['fails', (_give: (value: unknown) => void, fail: (reason: unknown) => void) => fail(new HidApiError(503, 'Unavailable'))],
      ['answers that the laboratory had no copy', (give: (value: unknown) => void) => give({ items: [uncopied()], nextCursor: null, crossFacilityOrders: true })],
    ])('says nothing more of an earlier send once another was accepted, where the read behind the first one %s late', async (_how, end) => {
      let settle = () => {}
      await sendUnclear(() => { api.records.mockImplementationOnce(() => new Promise((give, fail) => { settle = () => end(give, fail) })) })
      api.sendLabRequestToLab.mockResolvedValueOnce({ sourceEhrOrderVersion: 3, acceptedAt: AT_1040 })
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
      expect(await screen.findByText('Lab accepted this lab request at its current version.')).toBeTruthy()
      await act(async () => settle())
      expect(screen.getByText('Lab accepted this lab request at its current version.')).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
      for (const over of [UNCLEAR, 'Not received by', 'could not be reloaded']) expect(document.body.textContent).not.toContain(over)
      expect(screen.getByRole('button', { name: 'Send to another laboratory' }).getAttribute('aria-disabled')).toBeNull()
    })

    it('keeps what the send said where the request can be read but the laboratory still can’t be asked', async () => {
      const unknown = { ownProgress: { status: 'unknown', receivedAt: null, collectedAt: null, lastResultAt: null } }
      await sendUnclear(() => setLists([], [uncopied(unknown)], { crossFacilityOrders: true }))
      closeForm()
      expect(screen.getByText(UNCLEAR)).toBeTruthy()
      expect(screen.queryByText(/^Not received by/)).toBeNull()
    })

    it('keeps what the first send said where Lab refuses a second one', async () => {
      await sendUnclear(unread)
      api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(403, 'Denied', { code: 'LAB_ACCESS_DENIED' }))
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      expect((await screen.findByRole('alert')).textContent).toBe('Lab does not allow you to accept this order for this patient.')
      closeForm()
      expect(screen.getByText(UNCLEAR)).toBeTruthy()
    })

    it.each([
      ['LAB_REQUEST_ROUTED', 'This lab request was sent to a laboratory at another facility, so this facility’s Lab can’t take it.'],
      ['LAB_REQUEST_NOT_ELIGIBLE', 'This lab request is no longer active, so it was not sent to Lab.'],
    ])('says only the later answer after a second send answered %s, where the request can’t be read', async (code, words) => {
      await sendUnclear(unread)
      api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(409, 'No', { code }))
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      expect((await screen.findByRole('alert')).textContent).toContain(words)
      expect(document.body.textContent).not.toContain(UNCLEAR)
    })

    it('says only that a send elsewhere may have gone, after an earlier send to Lab with no clear answer, and locks both sends while it is read', async () => {
      await sendUnclear(unread)
      closeForm()
      routes.send.mockRejectedValue(new HidApiError(0, 'No answer'))
      await fillRoute()
      let failRead = () => {}
      api.records.mockImplementationOnce(() => new Promise((_give, fail) => { failRead = () => fail(new HidApiError(503, 'Unavailable')) }))
      await act(async () => { fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm/ }).closest('form')!) })
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send to Lab' }).getAttribute('aria-disabled')).toBe('true'))
      expect(screen.getByRole('button', { name: 'Send to another laboratory' }).getAttribute('aria-disabled')).toBe('true')
      await act(async () => failRead())
      expect((await screen.findByRole('alert')).textContent).toMatch(/may or may not have/)
      expect(document.body.textContent).not.toContain(UNCLEAR)
    })

    it('says the same after a second send with no clear answer and a second read that failed', async () => {
      await sendUnclear(unread)
      api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' }))
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      expect((await screen.findByRole('alert')).textContent).toBe(UNCLEAR)
      closeForm()
      expect(screen.getAllByText(UNCLEAR)).toHaveLength(1)
      expect(document.body.textContent).not.toContain('could not be reloaded')
    })

    const CHANGED = 'This lab request changed while it was being sent, and Lab did not confirm that it accepted it: check the request, and send it again if it is still needed.'
    /** Lane D's words for a request that can't be sent from the page any more. */
    const CHANGED_OVER = 'This lab request changed while it was being sent, and Lab did not confirm that it accepted it. Check the request, and contact the laboratory if the test should not be done.'
    it.each([
      ['a colleague changed it', () => uncopied({ rowVersion: 4 }), CHANGED],
      ['a colleague sent it to another laboratory', () => uncopied({ orderRoute: route() }), CHANGED_OVER],
      ['a colleague cancelled it', () => uncopied({ status: 'cancelled', rowVersion: 4 }), CHANGED_OVER],
      ['a colleague put it on hold', () => uncopied({ status: 'on_hold', rowVersion: 4 }), CHANGED_OVER],
    ])('says on the page that the request changed meanwhile, where %s, and to send it again only where that is offered', async (_what, after, words) => {
      await sendUnclear(() => setLists([], [after()], { crossFacilityOrders: true }))
      expect(screen.getByRole('alert').textContent).toBe(`${words} The list was reloaded.`)
      expect(screen.queryAllByRole('button', { name: 'Send to Lab' }).length).toBeLessThan(2)
      // Sent again, it is another send: the version now shown, under its own key.
      const again = screen.queryByRole('button', { name: 'Send to Lab' })
      if (!again) return
      fireEvent.click(again)
      api.sendLabRequestToLab.mockResolvedValueOnce({ sourceEhrOrderVersion: 4, acceptedAt: AT_1040 })
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
      expect(await screen.findByText('Lab accepted this lab request at its current version.')).toBeTruthy()
      const [first, second] = api.sendLabRequestToLab.mock.calls
      expect(second![4]).toBe(4)
      expect(second![5]).not.toBe(first![5])
    })

    it('does not take a send to another laboratory that is over for a change', async () => {
      const declined = { orderRoute: route({ effectiveState: 'declined', endedAt: '2026-10-30T10:00:00.000Z', endedKind: 'declined', resendAllowed: true }) }
      await sendUnclear(() => {}, undefined, declined)
      expect(screen.getByRole('alert').textContent).toBe(UNCLEAR)
      expect(screen.getAllByRole('button', { name: 'Send to Lab' })).toHaveLength(2)
    })

    it('keeps Lab’s answer that it already holds one, once the form is closed, and never says beside it that the laboratory has no copy', async () => {
      await openToSend()
      const reads = api.records.mock.calls.length
      api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(409, 'Already accepted', { code: 'LAB_ORDER_ALREADY_ACCEPTED' }))
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      expect((await screen.findByRole('alert')).textContent).toBe(HELD)
      expect(document.body.textContent).not.toMatch(/Not received by|Press Send to Lab|cancelling it here is enough/)
      expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull()
      closeForm()
      expect(screen.getByText(HELD).closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
      expect(document.body.textContent).not.toMatch(/Not received by|Press Send to Lab|cancelling it here is enough/)
      // Not read again for that: Lab has said it, and a read could say otherwise for a moment.
      expect(api.records.mock.calls.length).toBe(reads)
      // Nor does a later press with no clear answer put it in doubt.
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
      api.sendLabRequestToLab.mockRejectedValueOnce(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' }))
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      expect((await screen.findByRole('alert')).textContent).toBe('Lab did not confirm that it accepted this request.')
      closeForm()
      expect(screen.getByText(HELD)).toBeTruthy()
      expect(api.records.mock.calls.length).toBe(reads)
    })

    const holdsEarlier = () => new HidApiError(409, 'Already accepted', { code: 'LAB_ORDER_ALREADY_ACCEPTED' })
    const REACHED_NOBODY = 'We couldn’t reach the laboratory.'
    it.each([
      ['no answer', new HidApiError(0, 'No answer'), REACHED_NOBODY],
      ['a time-out', new HidApiError(408, 'Timed out'), REACHED_NOBODY],
      ['a fault', new HidApiError(503, 'Unavailable'), REACHED_NOBODY],
      ['no confirmation from Lab', new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' }), 'Lab did not confirm that it accepted this request.'],
    ])('asks for no other send once Lab has answered that it holds an earlier version, where the next press ends with %s: whom to contact stays beside it', async (_how, failure, words) => {
      await openToSend()
      const press = async (refusal: HidApiError) => {
        api.sendLabRequestToLab.mockRejectedValueOnce(refusal)
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      }
      const heldOnce = () => { expect(screen.getAllByText(HELD)).toHaveLength(1); return screen.getByText(HELD) }
      await press(holdsEarlier())
      expect(heldOnce().closest('[role="alert"]')).not.toBeNull()
      await press(failure)
      expect(screen.getByRole('alert').textContent).toBe(words)
      expect(heldOnce().closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
      expect(document.body.textContent).not.toMatch(/send (it )?again/i)
      // Closed or opened again, the form says nothing of it, and the page still does.
      closeForm()
      heldOnce()
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
      heldOnce()
      await press(holdsEarlier())
      expect(heldOnce().closest('[role="alert"]')).not.toBeNull()
    })

    it('asks for no other send either where Lab has answered so and the request has changed since', async () => {
      await openToSend()
      api.sendLabRequestToLab.mockRejectedValueOnce(holdsEarlier())
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      api.sendLabRequestToLab.mockImplementationOnce(async () => {
        setLists([], [received({ rowVersion: 4 })], { crossFacilityOrders: true })
        throw new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' })
      })
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      expect((await screen.findByRole('alert')).textContent).toBe('This lab request changed since it was loaded, so it was not sent to Lab. Check the request. The list was reloaded.')
      expect(screen.getAllByText(HELD)).toHaveLength(1)
      expect(document.body.textContent).not.toMatch(/send (it )?again/i)
    })

    it.each([
      ['did not confirm it', { state: 'failed', status: 503, code: null }],
      ['refused it', { state: 'failed', status: 409, code: 'LAB_TEST_UNKNOWN' }],
      ['was not told of it', null],
    ])('asks for no other send either once the request, put on hold since Lab answered so, is resumed and Lab %s', async (_what, labHandoff) => {
      await openToSend()
      api.sendLabRequestToLab.mockRejectedValueOnce(holdsEarlier())
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      api.sendLabRequestToLab.mockImplementationOnce(async () => {
        setLists([], [received({ status: 'on_hold', rowVersion: 4 })], { crossFacilityOrders: true })
        throw new HidApiError(409, 'Not eligible', { code: 'LAB_REQUEST_NOT_ELIGIBLE' })
      })
      await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
      fireEvent.click(await screen.findByRole('button', { name: 'Resume and send to Lab' }))
      change('Reason for change', 'Needed today (fictional)')
      api.updateRecord.mockImplementationOnce(async () => {
        setLists([], [received({ rowVersion: 5 })], { crossFacilityOrders: true })
        return { ...labRequest({ status: 'active', rowVersion: 5 }), labHandoff }
      })
      await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
      const words = 'Lab request resumed in the EHR, but Lab holds an earlier version of it, so this change is not in Lab. Contact the laboratory.'
      expect(screen.getByRole('alert').textContent).toBe(words)
      expect(screen.getAllByText(words)).toHaveLength(1)
      expect(document.body.textContent).not.toMatch(/send (it )?again|use Send to Lab|may never have received|did not confirm/i)
      expect(document.activeElement?.id).toBe('order-title')
    })

    it('locks nothing while the request is read again behind the form, and a send started meanwhile is not disturbed by that read', async () => {
      let answerRead = (_answer: unknown) => {}
      await sendUnclear(() => { api.records.mockImplementationOnce(() => new Promise(resolve => { answerRead = resolve })) })
      closeForm()
      expect(screen.getByText(UNCLEAR)).toBeTruthy()
      for (const name of ['Send to Lab', 'Send to another laboratory']) expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
      let refuseSend = (_refusal: unknown) => {}
      api.sendLabRequestToLab.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuseSend = reject }))
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
      await waitFor(() => expect(api.sendLabRequestToLab).toHaveBeenCalledTimes(2))
      await act(async () => answerRead({ items: [uncopied({ rowVersion: 4 })], nextCursor: null, crossFacilityOrders: true }))
      // The form still waits for its own answer, and says it.
      expect(screen.getByRole('button', { name: 'Sending…' })).toBeTruthy()
      await act(async () => refuseSend(new HidApiError(403, 'Denied', { code: 'LAB_ACCESS_DENIED' })))
      expect((await screen.findByRole('alert')).textContent).toBe('Lab does not allow you to accept this order for this patient.')
    })

    it.each([
      ['still has no copy', () => {}, true],
      ['can’t be asked', unread, false],
    ])('after a send with no clear answer the request is read again: the laboratory %s', async (_what, meanwhile, stays) => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      setLists([], [uncopied()])
      await openOrder('laboratory', LAB)
      fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
      const reads = api.records.mock.calls.length
      api.sendLabRequestToLab.mockImplementationOnce(async () => {
        meanwhile()
        throw new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })
      })
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
      // The form stays, with its own words and nothing else beside them, to send the same request again.
      expect((await screen.findByRole('alert')).textContent).toBe('Lab did not confirm that it accepted this request, so the Laboratory may not have it: send again.')
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      // The form's button is never taken from under the focus while the request is read again.
      expect((screen.getAllByRole('button', { name: 'Send to Lab' })[1] as HTMLButtonElement).disabled).toBe(false)
      await waitFor(() => expect(api.records.mock.calls.length).toBeGreaterThan(reads))
      await act(async () => {})
      expect(!!screen.queryByText(`${notReceived}. Press Send to Lab, or contact the laboratory.`)).toBe(stays)
      expect(!!screen.queryByText(/^Not received by/)).toBe(stays)
      api.sendLabRequestToLab.mockResolvedValueOnce({ sourceEhrOrderVersion: 3, acceptedAt: AT_1040 })
      fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!)
      expect(await screen.findByText('Lab accepted this lab request at its current version.')).toBeTruthy()
      expect(api.sendLabRequestToLab.mock.calls[1]![5]).toBe(api.sendLabRequestToLab.mock.calls[0]![5])
    })

    it.each([
      ['went', () => routes.send.mockResolvedValue({}), /^Lab request sent to Demo Laboratory\./],
      ['may have gone', () => routes.send.mockRejectedValue(new HidApiError(0, 'No answer')), /may or may not have/],
    ])('says nothing of it once a send to another laboratory %s, until the request has been read again', async (_what, answer, words) => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'ehr.order-route.send']
      setLists([], [uncopied()], { crossFacilityOrders: true })
      await openOrder('laboratory', LAB)
      expect(screen.getByText(/^Not received by/)).toBeTruthy()
      answer()
      fireEvent.click(screen.getByRole('button', { name: 'Send to another laboratory' }))
      fireEvent.change(await screen.findByLabelText(/^Search for the laboratory/), { target: { value: 'Demo' } })
      fireEvent.click(screen.getByRole('button', { name: 'Search' }))
      fireEvent.click(await screen.findByRole('radio', { name: /^Demo Laboratory/ }))
      fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm/ }))
      api.records.mockRejectedValue(new HidApiError(503, 'Unavailable'))
      await act(async () => { fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm/ }).closest('form')!) })
      expect(await screen.findByText(words)).toBeTruthy()
      expect(await screen.findByRole('alert')).toBeTruthy()
      expect(screen.queryByText(/^Not received by/)).toBeNull()
    })

    it.each([
      ['someone who may read requests but not change them', ['ehr.encounter.read', 'ehr.lab-request.read', 'lab.work-item.accept'], true],
      ['someone who may change requests but not send them', [...READ_WRITE], true],
      ['someone who may send, where the patient approved reading only', [...READ_WRITE, 'lab.work-item.accept'], false],
    ])('tells %s whom to ask, and never that there is nothing more to do', async (_who, permissions, writeAllowed) => {
      staff.permissions = permissions
      api.consentStatus.mockResolvedValue({ writeAllowed })
      setLists([], [uncopied()])
      await openOrder('laboratory', LAB)
      expect(await screen.findByText(`${notReceived}. Contact the laboratory.`)).toBeTruthy()
      expect(screen.getByText(/^If the Laboratory may not have this request, ask someone who may send requests to Lab/)).toBeTruthy()
      expect(document.body.textContent).not.toContain('Nothing more to do here.')
    })

    it('never says that Lab may hold a later version where the request, read since, says it has no copy', async () => {
      staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
      const activate = async (after: ReturnType<typeof uncopied>) => {
        setLists([], [labRequest({ rowVersion: 3 })])
        await openOrder('laboratory', LAB)
        fireEvent.click(screen.getByRole('button', { name: 'Activate and send to Lab' }))
        change('Reason for change', 'Needed today (fictional)')
        api.updateRecord.mockImplementationOnce(async () => {
          setLists([], [after])
          return { ...labRequest({ status: 'active', rowVersion: 4 }), labHandoff: { state: 'failed', status: 409, code: 'LAB_ORDER_NOT_CURRENT' } }
        })
        await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
        return (await screen.findByRole('alert')).textContent
      }
      expect(await activate(uncopied({ rowVersion: 5 }))).toBe('Lab request activated in the EHR, but it changed again before Lab accepted it: check the request, and if it is still needed, use Send to Lab on the request. The list was reloaded.')
      cleanup()
      expect(await activate(uncopied({ rowVersion: 5, orderRoute: undefined }))).toContain('and Lab may hold that later version')
    })

    it.each([
      ['the answer does not say whether it was sent elsewhere', { orderRoute: undefined }],
      ['the laboratory could not be asked', { ownProgress: { status: 'unknown', receivedAt: null, collectedAt: null, lastResultAt: null } }],
    ])('does not say so when %s', async (_when, fields) => {
      setLists([], [uncopied(fields)])
      await openOrder('laboratory', LAB)
      expect(document.body.textContent).not.toContain('Not received by')
      expect(screen.getByText(WORKING)).toBeTruthy()
    })

    /** Chooses Demo Laboratory in "Send to another laboratory" and confirms it, without sending. */
    const fillRoute = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send to another laboratory' }))
      fireEvent.change(await screen.findByLabelText(/^Search for the laboratory/), { target: { value: 'Demo' } })
      fireEvent.click(screen.getByRole('button', { name: 'Search' }))
      fireEvent.click(await screen.findByRole('radio', { name: /^Demo Laboratory/ }))
      fireEvent.click(await screen.findByRole('checkbox', { name: /^I confirm/ }))
    }
    const unknown = { status: 'unknown', receivedAt: null, collectedAt: null, lastResultAt: null }

    describe('a send to another laboratory that had no answer', () => {
      const MAY_HAVE_GONE = 'Health ID did not answer, so this lab request may or may not have been sent to Demo Laboratory. Open it again in a minute to check, before you send it again.'
      const stopped = route({ effectiveState: 'withdrawn', endedKind: 'patient', endedAt: '2026-10-30T10:00:00.000Z', resendAllowed: true })
      const SENDS_TO_LAB = [...READ_WRITE, 'lab.work-item.accept', 'ehr.order-route.send']
      const CANNOT = [...READ_WRITE, 'ehr.order-route.send']
      const OTHER_SENDS = /Press Send to Lab|use Send to Lab|Ask the patient|ask someone/
      const readers: readonly [string, string[], Record<string, unknown>, string | null, string][] = [
        ['who can send it to Lab', SENDS_TO_LAB, {}, `${notReceived}.`, 'Press Send to Lab, or contact the laboratory.'],
        ['who can’t send it to Lab', CANNOT, {}, `${notReceived}.`, 'Contact the laboratory.'],
        ['who can send it to Lab, the patient having stopped an earlier send', SENDS_TO_LAB, { orderRoute: stopped }, `${notReceived}.`, 'Ask the patient before you send it.'],
        ['who can’t send it to Lab, the patient having stopped an earlier send', CANNOT, { orderRoute: stopped }, `${notReceived}.`,
          'Ask the patient if they still want the test here. If they do, someone who may send requests to Lab can send it.'],
        ['who can’t send it to Lab, from an EHR that says nothing of the laboratory', CANNOT, { ownProgress: undefined }, null, 'to use Send to Lab on it, or contact the laboratory.'],
      ]
      /** Opens the request, and sends it to Demo Laboratory with no answer; `next` answers the read after it. */
      const mayHaveGone = async (permissions: string[], fields: Record<string, unknown>, next: () => void = () => {}) => {
        vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
        staff.permissions = permissions
        setLists([], [uncopied(fields)], { crossFacilityOrders: true })
        await openOrder('laboratory', LAB)
        await fillRoute()
        routes.send.mockImplementationOnce(async () => { next(); throw new HidApiError(504, 'Gateway timeout') })
        await act(async () => { fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm/ }).closest('form')!) })
      }

      it.each(readers)('asks for no other send while it says so, to someone %s: not until the request is opened again', async (_who, permissions, fields, line, asks) => {
        await mayHaveGone(permissions, fields)
        const onlyThat = () => {
          expect(screen.getByRole('alert').textContent).toBe(MAY_HAVE_GONE)
          expect(document.body.textContent).not.toMatch(OTHER_SENDS)
          expect(screen.queryByText(/^Not received by .* yet\./)?.textContent ?? null).toBe(line)
        }
        onlyThat()
        cleanup()
        await openOrder('laboratory', LAB)
        expect(screen.queryByRole('alert')).toBeNull()
        expect(document.body.textContent).toContain(asks)
      })

      it.each(readers)('asks for none either once "Try again" has read the request, to someone %s', async (_who, permissions, fields, line) => {
        const read = api.records.getMockImplementation()!
        await mayHaveGone(permissions, fields, unread)
        expect(screen.getByRole('alert').textContent).toBe(`${MAY_HAVE_GONE}Try again`)
        expect(document.body.textContent).not.toMatch(OTHER_SENDS)
        api.records.mockImplementation(read)
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
        expect(screen.getByRole('alert').textContent).toBe(MAY_HAVE_GONE)
        expect(document.body.textContent).not.toMatch(OTHER_SENDS)
        expect(screen.queryByText(/^Not received by .* yet\./)?.textContent ?? null).toBe(line)
      })

      it('asks for none either where a send to Lab pressed before it ends with no answer after it', async () => {
        await openToSend()
        let fail = () => {}
        api.sendLabRequestToLab.mockImplementationOnce(() => new Promise((_give, refuse) => { fail = () => refuse(new HidApiError(0, 'No answer')) }))
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
        closeForm()
        await fillRoute()
        routes.send.mockRejectedValueOnce(new HidApiError(504, 'Gateway timeout'))
        await act(async () => { fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm/ }).closest('form')!) })
        unread()
        await act(async () => fail())
        expect(screen.getByRole('alert').textContent).toBe(MAY_HAVE_GONE)
        expect(screen.getByText('We couldn’t reach the laboratory.')).toBeTruthy()
        expect(document.body.textContent!.replace(MAY_HAVE_GONE, '')).not.toMatch(/send (it )?again|Press Send to Lab/i)
      })
    })

    describe('Cancel request', () => {
      const HAS_IT_NOW = `${FACILITY_NAME} laboratory has this request now, so it was not cancelled here. Contact the laboratory if the test should not be done.`
      const NOT_TOLD = `${FACILITY_NAME} laboratory has this request, and isn’t told that it was cancelled here. Contact the laboratory if the test should not be done.`
      const SOME_READY = `This request was cancelled here, but ${FACILITY_NAME} laboratory has some results ready. Check them, and contact the laboratory if the rest should not be done.`
      const ALL_READY = `This request was cancelled here, but ${FACILITY_NAME} laboratory did the test and the results are ready. Check them.`
      const NOT_CONFIRMED = 'Health ID didn’t confirm the cancellation.'
      const NOT_THROUGH = 'Your cancellation did not go through.'
      const STANDS = `${NOT_CONFIRMED} This request still stands. Cancel it again if the test should not be done.`
      /** The request can't be read after a cancellation: its page has no list, so only the button follows the words. */
      const UNREAD_NOW = 'Try again'
      const noAnswer = () => new HidApiError(504, 'Gateway timeout')
      const CANNOT_TELL = 'This page couldn’t check whether the laboratory has this request now, so it was not cancelled.'
      const cancelled = (fields: Record<string, unknown> = {}) => uncopied({ status: 'cancelled', rowVersion: 4, ...fields })
      /** Opens the request and asks to cancel it; `since` is what has changed since it was opened. */
      const cancel = async (since: () => void = () => {}) => {
        setLists([], [uncopied()])
        await openOrder('laboratory', LAB)
        since()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
        change('Reason for change', 'No longer needed (fictional)')
        await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
        await confirmCancel()
      }
      const confirmCancel = async () => {
        const dialog = await screen.findByRole('alertdialog', { name: 'Cancel request?' })
        expect(within(dialog).getByText(ENOUGH)).toBeTruthy()
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' })) })
      }

      it('cancels it at the version shown, also for someone who can’t send it to the laboratory', async () => {
        api.updateRecord.mockImplementationOnce(async () => { setLists([], [cancelled()]); return cancelled() })
        await cancel()
        expect(api.updateRecord).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests', LAB,
          { expectedRowVersion: 3, changeReason: 'No longer needed (fictional)', status: 'cancelled' })
        expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
        expect(screen.getByText('Cancelled')).toBeTruthy()
        expect(screen.queryByRole('alert')).toBeNull()
        expect(document.body.textContent).not.toMatch(/Not received by|cancelling it here is enough/)
      })

      it.each([
        ['the laboratory has one', { ownProgress: labProgress('received', { receivedAt: AT_1040 }) }],
        ['the laboratory can’t be asked', { ownProgress: unknown }],
        ['the answer doesn’t say whether it went elsewhere', { orderRoute: undefined }],
        ['it waits at another laboratory', { orderRoute: route() }],
      ])('is not offered where %s', async (_when, fields) => {
        setLists([], [uncopied(fields)])
        await openOrder('laboratory', LAB)
        expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull()
        expect(document.body.textContent).not.toContain('cancelling it here is enough')
      })

      it('is not offered to someone who can’t change the request', async () => {
        api.consentStatus.mockResolvedValue({ writeAllowed: false })
        setLists([], [uncopied()])
        await openOrder('laboratory', LAB)
        await screen.findByText(`${notReceived}. Contact the laboratory.`)
        expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull()
        expect(document.body.textContent).not.toContain('cancelling it here is enough')
      })

      it('is not offered while a send is out, nor after one with no clear answer that nothing has settled', async () => {
        await openToSend()
        let refuse = (_refusal: unknown) => {}
        api.sendLabRequestToLab.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject }))
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
        fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
        expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull()
        expect(document.body.textContent).not.toMatch(/Not received by|cancelling it here is enough/)
        unread()
        await act(async () => refuse(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })))
        expect(screen.getByText(UNCLEAR)).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull()
        expect(document.body.textContent).not.toMatch(/Not received by|cancelling it here is enough/)
      })

      it.each([
        ['the laboratory has it now', () => received(), HAS_IT_NOW],
        ['the laboratory can’t be asked now', () => uncopied({ ownProgress: unknown }), `${CANNOT_TELL} Contact the laboratory if the test should not be done.`],
        ['it was sent to another laboratory', () => uncopied({ orderRoute: route() }), 'This lab request changed since it was loaded, so it was not cancelled. Check the request.'],
        ['a colleague changed it', () => uncopied({ rowVersion: 4 }), 'This lab request changed since it was loaded, so it was not cancelled. Check the request.'],
        ['a colleague cancelled it', () => cancelled(), 'This lab request is already cancelled.'],
      ])('reads the request again first, and says why it is not cancelled where %s', async (_when, now, words) => {
        await cancel(() => setLists([], [now()]))
        expect(api.updateRecord).not.toHaveBeenCalled()
        expect((await screen.findByRole('alert')).textContent).toBe(words)
        expect(screen.queryByLabelText(labelled('Reason for change'))).toBeNull()
        expect(document.body.textContent).not.toContain('status updated')
      })

      it('is not sent where the request can’t be read again just before: the form stays, with the reason', async () => {
        await cancel(() => api.records.mockRejectedValueOnce(new HidApiError(503, 'Unavailable')))
        expect(api.updateRecord).not.toHaveBeenCalled()
        expect((await screen.findByRole('alert')).textContent).toBe(`${CANNOT_TELL} Try again.`)
        expect(field('Reason for change').value).toBe('No longer needed (fictional)')
        api.updateRecord.mockImplementationOnce(async () => { setLists([], [cancelled()]); return cancelled() })
        await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
        await confirmCancel()
        expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
        expect(screen.queryByRole('alert')).toBeNull()
      })

      it('locks the other actions until it is done, and leaves its own form as it is', async () => {
        vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
        staff.permissions = [...READ_WRITE, 'lab.work-item.accept', 'ehr.order-route.send']
        api.records.mockImplementation(async () => ({ items: [uncopied()], nextCursor: null, crossFacilityOrders: true }))
        const read = deferred<unknown>()
        await cancel(() => api.records.mockImplementationOnce(() => read.promise))
        for (const name of ['Send to Lab', 'Send to another laboratory']) {
          expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true')
          fireEvent.click(screen.getByRole('button', { name }))
          expect(screen.getByRole('button', { name }).getAttribute('aria-expanded')).toBe('false')
        }
        expect((screen.getByRole('button', { name: 'Updating…' }) as HTMLButtonElement).disabled).toBe(false)
        expect(field('Reason for change').value).toBe('No longer needed (fictional)')
        const answer = deferred<unknown>()
        api.updateRecord.mockImplementationOnce(() => answer.promise)
        await act(async () => read.answer({ items: [uncopied()], nextCursor: null, crossFacilityOrders: true }))
        expect(screen.getByRole('button', { name: 'Send to Lab' }).getAttribute('aria-disabled')).toBe('true')
        api.records.mockImplementation(async () => ({ items: [cancelled()], nextCursor: null, crossFacilityOrders: true }))
        await act(async () => answer.answer(cancelled()))
        expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
        expect(api.updateRecord).toHaveBeenCalledTimes(1)
      })

      it('lifts the lock where the check failed, with the reason still in the form', async () => {
        staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
        await cancel(() => api.records.mockRejectedValueOnce(new HidApiError(503, 'Unavailable')))
        expect((await screen.findByRole('alert')).textContent).toBe(`${CANNOT_TELL} Try again.`)
        expect(screen.getByRole('button', { name: 'Send to Lab' }).getAttribute('aria-disabled')).toBeNull()
      })

      it.each([
        ['the check', () => api.records, `${CANNOT_TELL} Try again.`],
        ['the cancellation', () => api.updateRecord, STANDS],
      ])('says on the page what its form, closed meanwhile, would have said: %s had no answer', async (_what, call, words) => {
        let fail = () => {}
        await cancel(() => call().mockImplementationOnce(() => new Promise((_give, refuse) => { fail = () => refuse(new HidApiError(0, 'No answer')) })))
        fireEvent.click(screen.getAllByRole('button', { name: 'Cancel request' })[0]!)
        expect(screen.queryByLabelText(labelled('Reason for change'))).toBeNull()
        expect(screen.queryByRole('alert')).toBeNull()
        await act(async () => fail())
        expect((await screen.findByRole('alert')).textContent).toBe(words)
        expect(document.body.textContent).not.toContain('status updated')
        expect(screen.getByRole('button', { name: 'Cancel request' })).toBeTruthy()
      })

      it.each([
        ['the laboratory took it meanwhile', () => setLists([], [received({ rowVersion: 4 })]), HAS_IT_NOW],
        ['it changed meanwhile', () => setLists([], [uncopied({ rowVersion: 4 })]), 'This lab request changed since it was loaded, so it was not cancelled. Check the request.'],
        ['it can’t be read either', unread, 'This lab request changed since it was loaded, so it was not cancelled. Check the request.Try again'],
      ])('says plainly why it was refused, and reads the request again, where %s', async (_when, meanwhile, words) => {
        api.updateRecord.mockImplementationOnce(async () => { meanwhile(); throw new HidApiError(412, 'Changed', { code: 'VERSION_CONFLICT' }) })
        await cancel()
        expect((await screen.findByRole('alert')).textContent).toBe(words)
        expect(screen.queryByLabelText(labelled('Reason for change'))).toBeNull()
      })

      it.each([
        ['a colleague had cancelled it', () => cancelled(), 'This lab request is already cancelled.'],
        ['the laboratory has it', () => received({ rowVersion: 4 }), HAS_IT_NOW],
        ['a colleague had changed it', () => uncopied({ rowVersion: 4 }), 'This lab request changed since it was loaded, so it was not cancelled. Check the request.'],
      ])('says what "Try again" then shows, where it was refused as the request had changed and couldn’t be read right after: %s', async (_when, now, words) => {
        const read = api.records.getMockImplementation()!
        api.updateRecord.mockImplementationOnce(async () => { unread(); throw new HidApiError(412, 'Changed', { code: 'VERSION_CONFLICT' }) })
        await cancel()
        const alert = await screen.findByRole('alert')
        const first = 'This lab request changed since it was loaded, so it was not cancelled. Check the request.Try again'
        expect(alert.textContent).toBe(first)
        const again = within(alert).getByRole('button', { name: 'Try again' })
        again.focus()
        await act(async () => { fireEvent.click(again) })
        expect(screen.getByRole('alert').textContent).toBe(first)
        api.records.mockImplementation(read)
        setLists([], [now()])
        await act(async () => { fireEvent.click(again) })
        expect(screen.getByRole('alert').textContent).toBe(words)
        expect(document.activeElement?.textContent).toBe('Actions')
      })

      /** What the laboratory has done with a request that is cancelled here, and what its page says of that. */
      const HAS_COPY: readonly [string, unknown, string][] = [
        ['received it', labProgress('received', { receivedAt: AT_1040 }), NOT_TOLD],
        ['took the sample', labProgress('sample_collected', { receivedAt: AT_0930, collectedAt: AT_1040 }), NOT_TOLD],
        ['has some results ready', labProgress('some_results_ready', { receivedAt: AT_0930, collectedAt: AT_0930, lastResultAt: AT_1040 }), SOME_READY],
        ['has every result ready', labProgress('results_ready', { receivedAt: AT_0930, collectedAt: AT_0930, lastResultAt: AT_1040 }), ALL_READY],
      ]

      it.each(HAS_COPY)('says what the laboratory has, where it took the request at the same moment as it was cancelled: by then it %s', async (_what, ownProgress, words) => {
        const took = cancelled({ ownProgress })
        api.updateRecord.mockImplementationOnce(async () => { setLists([], [took]); return took })
        await cancel()
        expect((await screen.findByRole('alert')).textContent).toBe(words)
        expect(screen.getAllByText(words)).toHaveLength(1)
        expect(screen.getByText('Lab request status updated.')).toBeTruthy()
      })

      it.each(HAS_COPY)('says of a cancelled request what the laboratory has, each time it is opened, where it %s', async (_what, ownProgress, words) => {
        setLists([], [cancelled({ ownProgress })])
        for (const _time of ['first', 'second']) {
          await openOrder('laboratory', LAB)
          expect(screen.getByText(words).closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
          for (const [, , other] of HAS_COPY) expect(screen.queryAllByText(other)).toHaveLength(other === words ? 1 : 0)
          expect(document.body.textContent).not.toContain('Nothing more to do here.')
          cleanup()
        }
      })

      it.each([
        ['who may only read requests', ['ehr.encounter.read', 'ehr.lab-request.read', 'lab.result.released.read'], true],
        ['whose approval from the patient is for reading only', [...READ_WRITE, 'lab.result.released.read'], false],
      ])('tells someone %s that the results of a cancelled request are ready, with the button that opens them', async (_who, permissions, writeAllowed) => {
        staff.permissions = permissions
        api.consentStatus.mockResolvedValue({ writeAllowed })
        setLists([], [cancelled({ ownProgress: labProgress('results_ready', { receivedAt: AT_0930, collectedAt: AT_0930, lastResultAt: AT_1040 }) })])
        await openOrder('laboratory', LAB)
        expect(screen.getByText(ALL_READY)).toBeTruthy()
        expect(screen.getByRole('button', { name: 'View released results' })).toBeTruthy()
      })

      describe('open while its results become ready', () => {
        const [, tookSample, someReady, allReady] = HAS_COPY.map(([, ownProgress]) => cancelled({ ownProgress }))
        const releasedResults = (count: number) => ({ workItemId: 'w1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 3, patientId: PATIENT_ID, acceptedAt: AT_0930,
          test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' },
          results: Array.from({ length: count }, (_, index) => ({ id: `r${index}`, executionId: `x${index}`, status: 'released', verificationStatus: 'verified', currentVersion: 1, currentReleasedVersion: 1,
            revisions: [{ version: 1, resultType: 'numeric', numericValue: 7.1, textValue: null, unit: 'g/dL', referenceRange: null, abnormalFlag: 'low', entrySource: 'manual',
              verificationStatus: 'verified', releaseStatus: 'released', enteredAt: AT_1040, releasedAt: AT_1040, correctionReason: null }] })) })
        /** Opens the cancelled request as `before`; it is `now` by the time its released results, `count` of them, are asked for. */
        const viewResults = async (before: unknown, now: unknown, count: number) => {
          staff.permissions = [...READ_WRITE, 'lab.result.released.read']
          setLists([], [before])
          api.labReleasedResultsForOrder.mockResolvedValue(releasedResults(count))
          await openOrder('laboratory', LAB)
          setLists([], [now])
          const reads = api.records.mock.calls.length
          const button = screen.getByRole('button', { name: 'View released results' })
          button.focus()
          await act(async () => { fireEvent.click(button) })
          return { reads: () => api.records.mock.calls.length - reads, button }
        }

        it.each([
          ['every result', allReady, ALL_READY],
          ['some results', someReady, SOME_READY],
        ])('says so once they are shown: %s', async (_what, now, words) => {
          const { reads, button } = await viewResults(tookSample, now, 1)
          expect(screen.getByText(/7\.1 g\/dL/)).toBeTruthy()
          expect(screen.getAllByText(words)).toHaveLength(1)
          expect(screen.queryByText(NOT_TOLD)).toBeNull()
          // Read again once, behind the page: the results stay, are not asked for again, and the focus is where it was.
          expect(reads()).toBe(1)
          expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(1)
          expect(document.activeElement).toBe(button)
          expect(button.getAttribute('aria-disabled')).toBeNull()
          expect(screen.queryByRole('alert')).toBeNull()
        })

        it('says so in place of what the cancellation said, where the laboratory took the request at the same moment', async () => {
          staff.permissions = [...READ_WRITE, 'lab.result.released.read']
          api.updateRecord.mockImplementationOnce(async () => { setLists([], [tookSample]); return tookSample })
          await cancel()
          expect((await screen.findByRole('alert')).textContent).toBe(NOT_TOLD)
          setLists([], [allReady])
          api.labReleasedResultsForOrder.mockResolvedValue(releasedResults(1))
          await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'View released results' })) })
          expect(screen.getByRole('alert').textContent).toBe(ALL_READY)
          expect(screen.getAllByText(ALL_READY)).toHaveLength(1)
          expect(screen.queryByText(NOT_TOLD)).toBeNull()
        })

        it('keeps what it says, and the results, where the request can’t be read then', async () => {
          staff.permissions = [...READ_WRITE, 'lab.result.released.read']
          setLists([], [tookSample])
          api.labReleasedResultsForOrder.mockResolvedValue(releasedResults(1))
          await openOrder('laboratory', LAB)
          unread()
          const reads = api.records.mock.calls.length
          await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'View released results' })) })
          expect(api.records.mock.calls.length - reads).toBe(1)
          expect(screen.getByText(/7\.1 g\/dL/)).toBeTruthy()
          expect(screen.getAllByText(NOT_TOLD)).toHaveLength(1)
          expect(screen.queryByRole('alert')).toBeNull()
        })

        it.each([
          ['some results', someReady, SOME_READY],
          ['that it has the request', tookSample, NOT_TOLD],
        ])('keeps what it says of the laboratory where it can’t be asked then: %s', async (_what, before, words) => {
          const { reads } = await viewResults(before, cancelled({ ownProgress: { status: 'unknown' } }), 1)
          expect(reads()).toBe(1)
          expect(screen.getByText(/7\.1 g\/dL/)).toBeTruthy()
          expect(screen.getAllByText(words)).toHaveLength(1)
        })

        it('keeps what it said last, not what the cancellation said, where the laboratory can’t be asked the next time', async () => {
          staff.permissions = [...READ_WRITE, 'lab.result.released.read']
          api.updateRecord.mockImplementationOnce(async () => { setLists([], [tookSample]); return tookSample })
          await cancel()
          expect((await screen.findByRole('alert')).textContent).toBe(NOT_TOLD)
          api.labReleasedResultsForOrder.mockResolvedValue(releasedResults(1))
          setLists([], [someReady])
          await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'View released results' })) })
          expect(screen.getByRole('alert').textContent).toBe(SOME_READY)
          setLists([], [cancelled({ ownProgress: { status: 'unknown' } })])
          const reads = api.records.mock.calls.length
          await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' })) })
          expect(api.records.mock.calls.length - reads).toBe(1)
          expect(screen.getByRole('alert').textContent).toBe(SOME_READY)
          expect(screen.getAllByText(SOME_READY)).toHaveLength(1)
        })

        it.each([
          ['no result is released yet', tookSample, tookSample, 0],
          ['it says already that they are all ready', allReady, allReady, 1],
          ['the request stands', received(), received(), 1],
        ])('reads nothing again where %s', async (_when, before, now, count) => {
          const { reads } = await viewResults(before, now, count)
          expect(screen.getByText(count ? /7\.1 g\/dL/ : 'No result released yet.')).toBeTruthy()
          expect(reads()).toBe(0)
        })
      })

      it.each([
        ['the laboratory has no copy', labProgress('not_received')],
        ['the laboratory can’t be asked', unknown],
        ['the answer says something this page doesn’t know', labProgress('in_the_post')],
        ['the answer says nothing of the laboratory', undefined],
      ])('says nothing of the kind of a cancelled request where %s', async (_when, ownProgress) => {
        setLists([], [cancelled({ ownProgress })])
        await openOrder('laboratory', LAB)
        expect(document.body.textContent).not.toMatch(/told that it was cancelled|was cancelled here/)
      })

      it('is carried out, once confirmed, where the page is left while the request is read again', async () => {
        const read = deferred<unknown>()
        await cancel(() => api.records.mockImplementationOnce(() => read.promise))
        cleanup()
        await act(async () => read.answer({ items: [uncopied()], nextCursor: null }))
        await waitFor(() => expect(api.updateRecord).toHaveBeenCalledTimes(1))
        expect(api.updateRecord.mock.calls[0]![5]).toEqual({ expectedRowVersion: 3, changeReason: 'No longer needed (fictional)', status: 'cancelled' })
      })

      it.each([
        ['the laboratory has it now', () => ({ items: [received()], nextCursor: null }), HAS_IT_NOW],
        ['it couldn’t be checked', () => { throw new HidApiError(503, 'Unavailable') }, `${CANNOT_TELL} Try again.`],
      ])('says why it was not cancelled when the request is opened again, once, where the page was left meanwhile and %s', async (_when, answer, words) => {
        const go = deferred<void>()
        await cancel(() => api.records.mockImplementationOnce(() => go.promise.then(answer)))
        cleanup()
        await act(async () => go.answer())
        expect(api.updateRecord).not.toHaveBeenCalled()
        await openOrder('laboratory', LAB)
        expect((await screen.findByRole('alert')).textContent).toBe(words)
        cleanup()
        await openOrder('laboratory', LAB)
        expect(screen.queryByRole('alert')).toBeNull()
      })

      /** The page left while the check before the cancellation is out, which then fails; the request, as `now`, opened again. */
      const leftUnchecked = async (hold: (wait: Promise<never>) => void, refusal: HidApiError, now: () => unknown) => {
        let fail = () => {}
        const patient = staff.activePatient
        await cancel(() => hold(new Promise<never>((_give, refuse) => { fail = () => refuse(refusal) })))
        cleanup()
        await act(async () => fail())
        expect(api.updateRecord).not.toHaveBeenCalled()
        staff.activePatient = patient
        setLists([], [now()])
        await openOrder('laboratory', LAB)
      }
      const theRead = (wait: Promise<never>) => { api.records.mockImplementationOnce(() => wait) }

      it('says what the request, opened again, shows by then: the laboratory has it', async () => {
        await leftUnchecked(theRead, new HidApiError(503, 'Unavailable'), () => received())
        expect((await screen.findByRole('alert')).textContent).toBe(HAS_IT_NOW)
      })

      it('says nothing of it where the request, opened again, is cancelled', async () => {
        await leftUnchecked(theRead, new HidApiError(503, 'Unavailable'), () => cancelled())
        expect(screen.getByText('Cancelled')).toBeTruthy()
        expect(screen.queryByRole('alert')).toBeNull()
        expect(document.body.textContent).not.toMatch(/not cancelled|already cancelled/)
      })

      it.each([
        ['had no answer', new HidApiError(503, 'Unavailable')],
        ['was refused', new HidApiError(403, 'Forbidden')],
      ])('says that it was not cancelled, and nothing of the patient’s access, where the check of that access %s', async (_how, refusal) => {
        await leftUnchecked(wait => { api.lookupPatient.mockImplementationOnce(() => wait) }, refusal, () => uncopied())
        expect((await screen.findByRole('alert')).textContent).toBe(`${CANNOT_TELL} Try again.`)
        expect(screen.getByRole('button', { name: 'Cancel request' })).toBeTruthy()
      })

      const CHANGED_SINCE = 'This lab request changed since it was loaded, so it was not cancelled. Check the request.'
      it.each([
        ['refused (403)', new HidApiError(403, 'Forbidden'), () => uncopied(), `${NOT_THROUGH} This request still stands.`],
        ['refused (403), a colleague having changed it', new HidApiError(403, 'Forbidden'), () => uncopied({ rowVersion: 4 }), `${NOT_THROUGH} Check the request.`],
        ['refused (403), a colleague having put it on hold', new HidApiError(403, 'Forbidden'), () => uncopied({ status: 'on_hold', rowVersion: 4 }), `${NOT_THROUGH} Check the request.`],
        ['refused (403), the laboratory not to be asked then', new HidApiError(403, 'Forbidden'), () => uncopied({ ownProgress: unknown }), `${NOT_THROUGH} Check the request.`],
        ['refused (403), the laboratory having it by then', new HidApiError(403, 'Forbidden'), () => received(), HAS_IT_NOW],
        ['refused as the request had changed (412)', new HidApiError(412, 'Changed', { code: 'VERSION_CONFLICT' }), () => uncopied({ rowVersion: 4 }), CHANGED_SINCE],
        ['refused as the request had changed (409)', new HidApiError(409, 'Changed', { code: 'INVALID_LAB_REQUEST_TRANSITION' }), () => received(), HAS_IT_NOW],
        ['not confirmed (500)', new HidApiError(500, 'Failed'), () => uncopied(), STANDS],
        ['not confirmed (504)', new HidApiError(504, 'Gateway timeout'), () => uncopied(), STANDS],
        ['without an answer', new HidApiError(0, 'No answer'), () => uncopied(), STANDS],
        ['without an answer, the laboratory having it by then', new HidApiError(0, 'No answer'), () => received(), HAS_IT_NOW],
        ['without an answer, the laboratory not to be asked then', new HidApiError(0, 'No answer'), () => uncopied({ ownProgress: unknown }), `${NOT_CONFIRMED} Check the request.`],
        ['without an answer, a colleague having put it on hold', new HidApiError(0, 'No answer'), () => uncopied({ status: 'on_hold', rowVersion: 4 }), `${NOT_CONFIRMED} Check the request.`],
        ['without an answer, a colleague having changed it', new HidApiError(0, 'No answer'), () => uncopied({ rowVersion: 4 }), `${NOT_CONFIRMED} Check the request.`],
        ['refused (403), a colleague having cancelled it', new HidApiError(403, 'Forbidden'), () => cancelled(), null],
        ['refused as the request had changed (412), a colleague having cancelled it', new HidApiError(412, 'Changed', { code: 'VERSION_CONFLICT' }), () => cancelled(), null],
        ['without an answer, though it was cancelled', new HidApiError(504, 'Gateway timeout'), () => cancelled(), null],
      ])('sent and then the page left: the request, opened again, says once what became of a cancellation that ended %s', async (_how, refusal, now, words) => {
        let fail = () => {}
        api.updateRecord.mockImplementationOnce(() => new Promise((_give, refuse) => { fail = () => refuse(refusal) }))
        await cancel()
        expect(api.updateRecord).toHaveBeenCalledTimes(1)
        cleanup()
        setLists([], [now()])
        await act(async () => fail())
        await openOrder('laboratory', LAB)
        expect(screen.queryByRole('alert')?.textContent ?? null).toBe(words)
        cleanup()
        await openOrder('laboratory', LAB)
        expect(screen.queryByRole('alert')).toBeNull()
      })

      it.each([
        ['had no answer', noAnswer(), () => {}, `${NOT_CONFIRMED} Check the request.`, STANDS],
        ['was refused (403)', new HidApiError(403, 'Forbidden'), () => {}, `${NOT_THROUGH} Check the request.`, `${NOT_THROUGH} This request still stands.`],
        ['was refused as the request had changed (412)', new HidApiError(412, 'Changed', { code: 'VERSION_CONFLICT' }), () => setLists([], [uncopied({ rowVersion: 4 })]), `${NOT_THROUGH} Check the request.`, CHANGED_SINCE],
        // A cancelled request stays cancelled, so that read still holds.
        ['was refused as a colleague had cancelled it (409)', new HidApiError(409, 'Changed', { code: 'INVALID_LAB_REQUEST_TRANSITION' }), () => setLists([], [cancelled()]), 'This lab request is already cancelled.', null],
      ])('says only what is certain where the cancellation %s and the request can’t be read when it is opened again, until it can', async (_how, refusal, meanwhile, words, then) => {
        let fail = () => {}
        api.updateRecord.mockImplementationOnce(() => new Promise((_give, refuse) => { fail = () => refuse(refusal) }))
        await cancel()
        cleanup()
        meanwhile()
        await act(async () => fail())
        const read = api.records.getMockImplementation()!
        unread()
        await openOrder('laboratory', LAB)
        expect((await screen.findAllByRole('alert'))[0]!.textContent).toBe(`${words}${UNREAD_NOW}`)
        api.records.mockImplementation(read)
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
        expect(screen.queryByRole('alert')?.textContent ?? null).toBe(then)
      })

      it('says the same of one that was never sent, as the check before it failed, where the request can’t be read then either', async () => {
        const go = deferred<void>()
        await cancel(() => api.records.mockImplementationOnce(() => go.promise.then(() => { throw new HidApiError(503, 'Unavailable') })))
        cleanup()
        await act(async () => go.answer())
        expect(api.updateRecord).not.toHaveBeenCalled()
        unread()
        await openOrder('laboratory', LAB)
        expect((await screen.findAllByRole('alert'))[0]!.textContent).toBe(`${NOT_THROUGH} Check the request.${UNREAD_NOW}`)
      })

      describe('sent and never answered, the page still open', () => {
        /** The cancellation gets no answer; what is read next is `now`. */
        const unanswered = async (now: () => unknown) => {
          api.updateRecord.mockImplementationOnce(async () => { setLists([], [now()]); throw noAnswer() })
          await cancel()
          expect(api.updateRecord).toHaveBeenCalledTimes(1)
        }
        const nothingGeneral = () => expect(document.body.textContent).not.toMatch(/taking too long|couldn’t reach Health ID|status updated/)
        const REASON = 'No longer needed (fictional)'

        it('says that the request still stands where it is as it was, in the form, which keeps the reason and the focus', async () => {
          const read = deferred<unknown>()
          api.updateRecord.mockImplementationOnce(async () => { api.records.mockImplementationOnce(() => read.promise); throw noAnswer() })
          await cancel()
          const button = screen.getByRole('button', { name: 'Updating…' }) as HTMLButtonElement
          button.focus()
          expect(screen.queryByRole('alert')).toBeNull()
          expect(button.disabled).toBe(false)
          await act(async () => read.answer({ items: [uncopied()], nextCursor: null }))
          expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual([STANDS])
          expect(field('Reason for change').value).toBe(REASON)
          expect(document.activeElement).toBe(button)
          nothingGeneral()
          // Cancelled again from there, it says what that came to, and nothing more of the first.
          api.updateRecord.mockImplementationOnce(async () => { setLists([], [cancelled()]); return cancelled() })
          await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
          await confirmCancel()
          expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
          expect(screen.queryByRole('alert')).toBeNull()
        })

        it.each([
          ['the laboratory has it', () => received(), HAS_IT_NOW],
          ['a colleague changed it', () => uncopied({ rowVersion: 4 }), `${NOT_CONFIRMED} Check the request.`],
          ['a colleague put it on hold', () => uncopied({ status: 'on_hold', rowVersion: 4 }), `${NOT_CONFIRMED} Check the request.`],
          ['a colleague sent it to another laboratory', () => uncopied({ orderRoute: route() }), `${NOT_CONFIRMED} Check the request.`],
          ['the laboratory can’t be asked', () => uncopied({ ownProgress: unknown }), `${NOT_CONFIRMED} Check the request.`],
        ])('reads the request again first, and says on the page what can be said where %s', async (_when, now, words) => {
          await unanswered(now)
          expect((await screen.findByRole('alert')).textContent).toBe(words)
          expect(screen.queryByLabelText(labelled('Reason for change'))).toBeNull()
          expect(document.activeElement?.id).toBe('order-title')
          nothingGeneral()
        })

        it.each([
          ['the laboratory has no copy', undefined, null],
          ['the laboratory received it meanwhile', labProgress('received', { receivedAt: AT_1040 }), NOT_TOLD],
          ['the laboratory has every result ready by then', labProgress('results_ready', { receivedAt: AT_0930, collectedAt: AT_0930, lastResultAt: AT_1040 }), ALL_READY],
        ])('says that it is cancelled where the request shows that, and what the laboratory has of it: %s', async (_when, ownProgress, words) => {
          await unanswered(() => cancelled(ownProgress ? { ownProgress } : {}))
          expect((await screen.findByText('This lab request is cancelled.')).closest('[role="status"]')).not.toBeNull()
          expect(screen.getByText('Cancelled')).toBeTruthy()
          expect(screen.queryByRole('alert')?.textContent ?? null).toBe(words)
          if (words) expect(screen.getAllByText(words)).toHaveLength(1)
          expect(screen.queryByLabelText(labelled('Reason for change'))).toBeNull()
          expect(document.activeElement?.textContent).toBe(words ? 'Haemoglobin' : 'Actions')
          nothingGeneral()
        })

        it.each([
          ['it is as it was', () => uncopied(), STANDS, null],
          ['the laboratory has it', () => received(), HAS_IT_NOW, null],
          ['a colleague changed it', () => uncopied({ rowVersion: 4 }), `${NOT_CONFIRMED} Check the request.`, null],
          ['it is cancelled', () => cancelled(), null, 'This lab request is cancelled.'],
        ])('says to check the request where it can’t be read again, and once it can, what it shows: %s', async (_when, now, alert, status) => {
          const read = api.records.getMockImplementation()!
          api.updateRecord.mockImplementationOnce(async () => { unread(); throw noAnswer() })
          await cancel()
          expect(screen.getByRole('alert').textContent).toBe(`${NOT_CONFIRMED} Check the request.${UNREAD_NOW}`)
          // Not as the page last read it: that was before the cancellation.
          expect(document.body.textContent).not.toMatch(/still stands|Not received by|cancelling it here is enough/)
          expect(document.activeElement?.id).toBe('order-title')
          api.records.mockImplementation(read)
          setLists([], [now()])
          await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
          expect(screen.queryByRole('alert')?.textContent ?? null).toBe(alert)
          expect(screen.queryByText('This lab request is cancelled.')?.textContent ?? null).toBe(status)
        })

        it('says it once, where it is cancelled again after its form was closed and that has no answer either', async () => {
          let fail = () => {}
          await cancel(() => api.updateRecord.mockImplementationOnce(() => new Promise((_give, refuse) => { fail = () => refuse(noAnswer()) })))
          fireEvent.click(screen.getAllByRole('button', { name: 'Cancel request' })[0]!)
          await act(async () => fail())
          expect((await screen.findByRole('alert')).textContent).toBe(STANDS)
          fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
          change('Reason for change', REASON)
          api.updateRecord.mockRejectedValueOnce(noAnswer())
          await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
          await confirmCancel()
          expect(api.updateRecord).toHaveBeenCalledTimes(2)
          expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual([STANDS])
          expect(field('Reason for change').value).toBe(REASON)
        })

        it('says it when the request is opened again, once, where the page was left while it was being read again', async () => {
          const read = deferred<unknown>()
          api.updateRecord.mockImplementationOnce(async () => { api.records.mockImplementationOnce(() => read.promise); throw noAnswer() })
          await cancel()
          cleanup()
          await act(async () => read.answer({ items: [uncopied()], nextCursor: null }))
          await openOrder('laboratory', LAB)
          expect((await screen.findByRole('alert')).textContent).toBe(STANDS)
          cleanup()
          await openOrder('laboratory', LAB)
          expect(screen.queryByRole('alert')).toBeNull()
        })
      })

      it('says on the page that a cancellation refused after its form was closed did not go through', async () => {
        let fail = () => {}
        await cancel(() => api.updateRecord.mockImplementationOnce(() => new Promise((_give, refuse) => { fail = () => refuse(new HidApiError(403, 'Forbidden')) })))
        fireEvent.click(screen.getAllByRole('button', { name: 'Cancel request' })[0]!)
        await act(async () => fail())
        expect((await screen.findByRole('alert')).textContent).toBe(`${NOT_THROUGH} This request still stands.`)
      })

      it('says in its form why it was refused, and where the refusal says nothing more, that it did not go through', async () => {
        for (const [refusal, words] of [
          [new HidApiError(403, 'Forbidden'), 'You don’t have access to do this. Ask your facility administrator if you need it.'],
          [new HidApiError(400, 'Bad request', { code: 'BAD_REQUEST' }), `${NOT_THROUGH} This request still stands.`],
        ] as const) {
          api.updateRecord.mockRejectedValueOnce(refusal)
          await cancel()
          expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual([words])
          expect(field('Reason for change').value).toBe('No longer needed (fictional)')
          cleanup()
        }
      })

      it('gives the focus to "Actions" where the page’s title can’t take it, as in the side drawer', async () => {
        const focus = HTMLElement.prototype.focus
        const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, ...options) {
          if (this.id !== 'order-title') focus.apply(this, options)
        })
        try {
          await cancel(() => setLists([], [received()]))
          expect((await screen.findByRole('alert')).textContent).toBe(HAS_IT_NOW)
          expect(document.activeElement?.id).toBe('order-actions-title')
        } finally {
          spy.mockRestore()
        }
      })

      it('says it once the request can be read, where it couldn’t be right after it was cancelled', async () => {
        const took = cancelled({ ownProgress: labProgress('received', { receivedAt: AT_1040 }) })
        const read = api.records.getMockImplementation()!
        api.updateRecord.mockImplementationOnce(async () => { unread(); return took })
        await cancel()
        expect(await screen.findByText('Lab request status updated.')).toBeTruthy()
        api.records.mockImplementation(read)
        setLists([], [took])
        await act(async () => { fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' })) })
        expect(screen.getByText(NOT_TOLD)).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
      })
    })

    describe('two sends to Lab that overlap', () => {
      /** Presses Send to Lab, closes its form, opens it again and presses it again: both sends are still out. */
      const twoSends = async () => {
        await openToSend()
        const sends = [deferred<unknown>(), deferred<unknown>()] as const
        const refuse: ((refusal: unknown) => void)[] = []
        for (const send of sends) {
          api.sendLabRequestToLab.mockImplementationOnce(() => new Promise((give, fail) => { refuse.push(fail); void send.promise.then(give) }))
        }
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
        fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
        fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
        await waitFor(() => expect(api.sendLabRequestToLab).toHaveBeenCalledTimes(2))
        return { sends, refuse }
      }
      const accepted = { sourceEhrOrderVersion: 3, acceptedAt: AT_1040 }
      const ACCEPTED = 'Lab accepted this lab request at its current version.'
      const onlyAccepted = () => {
        expect(screen.getByText(ACCEPTED)).toBeTruthy()
        expect(screen.queryByRole('alert')).toBeNull()
        expect(document.body.textContent).not.toMatch(/did not confirm|not sent to Lab|Not received by|send it again/)
      }

      it.each([
        ['with no clear answer', new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' }), () => uncopied()],
        ['with no clear answer, a colleague having changed the request', new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' }), () => uncopied({ rowVersion: 4 })],
        ['refused, a colleague having changed the request', new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' }), () => uncopied({ rowVersion: 4 })],
      ])('says only that Lab accepted it, where the second was accepted and the first ends later %s', async (_how, refusal, after) => {
        const { sends, refuse } = await twoSends()
        await act(async () => sends[1].answer(accepted))
        onlyAccepted()
        setLists([], [after()], { crossFacilityOrders: true })
        await act(async () => refuse[0]!(refusal))
        onlyAccepted()
        expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
      })

      it.each([
        ['had no clear answer', new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })],
        ['was refused', new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' })],
      ])('drops the read that follows a send that %s, where the other is accepted while it runs', async (_what, refusal) => {
        const { sends, refuse } = await twoSends()
        const read = deferred<unknown>()
        api.records.mockImplementationOnce(() => read.promise)
        await act(async () => refuse[0]!(refusal))
        await act(async () => sends[1].answer(accepted))
        await act(async () => read.answer({ items: [uncopied({ rowVersion: 4 })], nextCursor: null, crossFacilityOrders: true }))
        onlyAccepted()
      })

      it.each([
        ['had no clear answer', new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })],
        ['was refused', new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' })],
      ])('says only that the laboratory has the request, where a read showed that and the other send then %s', async (_how, refusal) => {
        const HAS_IT = `${FACILITY_NAME} laboratory has this request.`
        const unconfirmed = new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })
        const { refuse } = await twoSends()
        setLists([], [received()], { crossFacilityOrders: true })
        await act(async () => refuse[1]!(unconfirmed))
        expect(screen.getByText(HAS_IT)).toBeTruthy()
        unread()
        await act(async () => refuse[0]!(refusal))
        expect(screen.getByText(HAS_IT)).toBeTruthy()
        expect(screen.queryByRole('alert')).toBeNull()
        expect(document.body.textContent).not.toMatch(/did not confirm|send again|not sent to Lab/)
        // A send pressed after that says what it came to, as any other.
        fireEvent.click(screen.getByRole('button', { name: 'Send to Lab' }))
        api.sendLabRequestToLab.mockRejectedValueOnce(unconfirmed)
        await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Send to Lab' })[1]!) })
        expect((await screen.findByRole('alert')).textContent).toBe('Lab did not confirm that it accepted this request: send again.')
      })

      it('shows the request as it is now, where a read settled one send and the other was refused as the request had changed', async () => {
        const { refuse } = await twoSends()
        setLists([], [received()], { crossFacilityOrders: true })
        await act(async () => refuse[1]!(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })))
        expect(screen.getByRole('button', { name: 'Send to Lab' })).toBeTruthy()
        setLists([], [received({ status: 'cancelled', rowVersion: 4 })], { crossFacilityOrders: true })
        await act(async () => refuse[0]!(new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' })))
        expect(await screen.findByText('Cancelled')).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Send to Lab' })).toBeNull()
        expect(screen.queryByRole('alert')).toBeNull()
      })

      it.each([
        ['had no clear answer', new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })],
        ['was refused', new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' })],
      ])('asks for no send once the visit is known to be entered in error, where the other send %s and the request had changed', async (_how, refusal) => {
        const { refuse } = await twoSends()
        await act(async () => refuse[1]!(new HidApiError(409, 'Entered in error', { code: 'VISIT_ENTERED_IN_ERROR' })))
        setLists([], [uncopied({ rowVersion: 4 })], { crossFacilityOrders: true })
        await act(async () => refuse[0]!(refusal))
        expect(await screen.findByText(/^This lab request changed/)).toBeTruthy()
        expect(screen.getByText('This visit was marked entered in error, so nothing more can be sent from it.')).toBeTruthy()
        expect(document.body.textContent).not.toMatch(/send it again|send again|Press Send to Lab/)
        expect(screen.queryAllByRole('button', { name: /^Send to/ })).toEqual([])
      })

      describe('where the request has changed since the send that Lab accepted', () => {
        const EARLIER = 'Lab accepted this lab request as it was when it was sent. It has changed since, and Lab isn’t told of the change. Contact the laboratory.'
        /** One send had no clear answer, and the request read then is `now`; Lab then accepts the other. */
        const acceptedEarlier = async (now: unknown[]) => {
          const { sends, refuse } = await twoSends()
          setLists([], now, { crossFacilityOrders: true })
          await act(async () => refuse[0]!(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })))
          await act(async () => sends[1].answer(accepted))
        }
        const CONTRADICTS = /did not confirm|at its current version|Not received by|Press Send to Lab|may not have it|send it again|cancelling it here is enough/

        it('warns that Lab isn’t told of the change, once, and whom to contact: there is something left to do', async () => {
          await acceptedEarlier([uncopied({ rowVersion: 4 })])
          expect(screen.getByRole('alert').textContent).toBe(EARLIER)
          expect(screen.getAllByText(EARLIER)).toHaveLength(1)
          for (const region of screen.getAllByRole('status')) expect(region.textContent).not.toContain('accepted')
          expect(screen.getByText(/^Sent to .* at version 3\. .* Later changes are not passed on\.$/)).toBeTruthy()
          expect(document.body.textContent).not.toMatch(CONTRADICTS)
          expect(document.activeElement?.id).toBe('order-title')
        })

        it('keeps saying it above the actions once the warning has made way for something else, until the request is opened again', async () => {
          await acceptedEarlier([uncopied({ rowVersion: 4 })])
          await fillRoute()
          routes.send.mockRejectedValueOnce(new HidApiError(409, 'Busy', { code: 'ORDER_ROUTE_DESTINATION_BUSY' }))
          await act(async () => { fireEvent.submit(screen.getByRole('checkbox', { name: /^I confirm/ }).closest('form')!) })
          expect(screen.getByRole('alert').textContent).toMatch(/^Demo Laboratory has too many orders/)
          expect(screen.getAllByText(EARLIER)).toHaveLength(1)
          expect(screen.getByText(EARLIER).closest('.hid-ehr-clinical-orders-tone-caution')).not.toBeNull()
          expect(document.body.textContent).not.toMatch(CONTRADICTS)
        })

        it.each([
          ['did not confirm it', { state: 'failed', status: 502, code: null }],
          ['refused it', { state: 'failed', status: 409, code: 'LAB_TEST_UNKNOWN' }],
          ['was not told of it', undefined],
        ])('says nothing against it after the request, put on hold meanwhile, is resumed and Lab %s: Lab holds an earlier version', async (_what, labHandoff) => {
          await acceptedEarlier([uncopied({ status: 'on_hold', rowVersion: 4 })])
          expect(screen.getByRole('alert').textContent).toBe(EARLIER)
          fireEvent.click(screen.getByRole('button', { name: 'Resume and send to Lab' }))
          change('Reason for change', 'Needed today (fictional)')
          api.updateRecord.mockImplementationOnce(async () => {
            setLists([], [received({ rowVersion: 5 })], { crossFacilityOrders: true })
            return { ...labRequest({ status: 'active', rowVersion: 5 }), labHandoff }
          })
          await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
          expect((await screen.findByRole('alert')).textContent).toBe('Lab request resumed in the EHR, but Lab holds an earlier version of it, so this change is not in Lab. Contact the laboratory.')
          expect(document.body.textContent).not.toMatch(CONTRADICTS)
          expect(document.body.textContent).not.toMatch(/use Send to Lab|may never have received/)
        })

        it('says only that Lab accepted it where the request is not found any more: nothing shows that it changed', async () => {
          await acceptedEarlier([])
          expect(screen.getByRole('heading', { level: 1, name: 'Record not found' })).toBeTruthy()
          expect(screen.getByText('Lab accepted this lab request as it was when it was sent.').closest('[role="status"]')).not.toBeNull()
          expect(document.body.textContent).not.toMatch(/It has changed since|did not confirm/)
        })
      })

      it('asks for no other send where Lab answers one that it holds an earlier version while the request is read again after the other', async () => {
        const { refuse } = await twoSends()
        const read = deferred<unknown>()
        api.records.mockImplementationOnce(() => read.promise)
        await act(async () => refuse[0]!(new HidApiError(502, 'Bad gateway', { code: 'LAB_HANDOFF_UNCONFIRMED' })))
        await act(async () => refuse[1]!(new HidApiError(409, 'Already accepted', { code: 'LAB_ORDER_ALREADY_ACCEPTED' })))
        await act(async () => read.answer({ items: [uncopied({ rowVersion: 4 })], nextCursor: null, crossFacilityOrders: true }))
        expect(screen.getAllByText(HELD)).toHaveLength(1)
        expect(document.body.textContent).not.toMatch(/send (it )?again|did not confirm|Not received by/i)
      })

      it('asks for no other send where Lab answers one so while the request is read again after the other, refused as the request had changed', async () => {
        const { refuse } = await twoSends()
        const read = deferred<unknown>()
        api.records.mockImplementationOnce(() => read.promise)
        await act(async () => refuse[0]!(new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' })))
        await act(async () => refuse[1]!(new HidApiError(409, 'Already accepted', { code: 'LAB_ORDER_ALREADY_ACCEPTED' })))
        await act(async () => read.answer({ items: [received({ rowVersion: 4 })], nextCursor: null, crossFacilityOrders: true }))
        expect(screen.getByRole('alert').textContent).toBe('This lab request changed since it was loaded, so it was not sent to Lab. Check the request. The list was reloaded.')
        expect(screen.getAllByText(HELD)).toHaveLength(1)
        expect(document.body.textContent).not.toMatch(/send (it )?again/i)
      })

      it('asks for no other send where Lab answered one that it holds an earlier version and the other ends later with no answer', async () => {
        const { refuse } = await twoSends()
        await act(async () => refuse[1]!(new HidApiError(409, 'Already accepted', { code: 'LAB_ORDER_ALREADY_ACCEPTED' })))
        expect((await screen.findByRole('alert')).textContent).toBe(HELD)
        await act(async () => refuse[0]!(new HidApiError(0, 'No answer')))
        expect(screen.getAllByText(HELD)).toHaveLength(1)
        closeForm()
        expect(screen.getAllByText(HELD)).toHaveLength(1)
        expect(document.body.textContent).not.toMatch(/send (it )?again|may not have been sent|Not received by/i)
      })
    })

    it('leaves another form open, with what was chosen in it, where the read behind a send ends late', async () => {
      const read = deferred<unknown>()
      await sendUnclear(() => { api.records.mockImplementationOnce(() => read.promise) })
      closeForm()
      await fillRoute()
      const box = screen.getByRole('checkbox', { name: /^I confirm/ })
      box.focus()
      await act(async () => read.answer({ items: [uncopied({ rowVersion: 4 })], nextCursor: null, crossFacilityOrders: true }))
      expect(screen.getByRole('alert').textContent).toBe(`${CHANGED} The list was reloaded.`)
      expect(screen.getByRole('checkbox', { name: /^I confirm/ })).toBe(box)
      expect((box as HTMLInputElement).checked).toBe(true)
      expect((screen.getByRole('radio', { name: /^Demo Laboratory/ }) as HTMLInputElement).checked).toBe(true)
      expect(document.activeElement).toBe(box)
      // Sent from there, it goes at the version now shown.
      routes.send.mockResolvedValueOnce({})
      await act(async () => { fireEvent.submit(box.closest('form')!) })
      expect(routes.send.mock.calls[0]![5]).toMatchObject({ expectedRowVersion: 4 })
    })

    it('brings into view the warning that the request changed: the button that has the focus can be far below it', async () => {
      const seen: string[] = []
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: function (this: HTMLElement) { seen.push(this.textContent ?? '') } })
      try {
        await sendUnclear(() => setLists([], [uncopied({ rowVersion: 4 })], { crossFacilityOrders: true }))
        await waitFor(() => expect(document.activeElement?.textContent).toBe('Send to Lab'))
        expect(seen.at(-1)).toBe(`${CHANGED} The list was reloaded.`)
      } finally {
        delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
      }
    })

    it.each([
      ['can still be sent', uncopied({ rowVersion: 4 }), 'This lab request changed since it was loaded, so it was not sent to Lab: check the request, and send it again if it is still needed.'],
      ['was cancelled', uncopied({ status: 'cancelled', rowVersion: 4 }), 'This lab request changed since it was loaded, so it was not sent to Lab. Check the request.'],
    ])('says to send it again after a refusal because it changed only where it %s', async (_what, after, words) => {
      await sendUnclear(() => setLists([], [after], { crossFacilityOrders: true }), new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' }))
      expect(screen.getByRole('alert').textContent).toBe(`${words} The list was reloaded.`)
    })

    it('stops saying to send it again where a later read, by "Try again", shows that it can’t be', async () => {
      await sendUnclear(unread, new HidApiError(412, 'Changed', { code: 'LAB_REQUEST_VERSION_CONFLICT' }))
      const again = within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' })
      api.records.mockResolvedValue({ items: [uncopied({ status: 'cancelled', rowVersion: 4 })], nextCursor: null, crossFacilityOrders: true })
      await act(async () => { fireEvent.click(again) })
      expect(screen.getByRole('alert').textContent).toBe('This lab request changed since it was loaded, so it was not sent to Lab. Check the request. The list was reloaded.')
    })

    it('locks every change while the request is read again after a withdrawal, also after a send to Lab that ended unclear', async () => {
      await sendUnclear(() => setLists([], [uncopied({ rowVersion: 4, orderRoute: route() })], { crossFacilityOrders: true }))
      expect(screen.getByRole('alert').textContent).toBe(`${CHANGED_OVER} The list was reloaded.`)
      for (const name of ['Put on hold', 'Cancel order']) expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBeNull()
      const read = deferred<unknown>()
      api.records.mockImplementationOnce(() => read.promise)
      routes.withdraw.mockResolvedValueOnce({})
      fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
      fireEvent.change(field('Withdraw it from Demo Laboratory'), { target: { value: 'patient_request' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Withdraw' })) })
      expect(await screen.findByText('Withdrawn from Demo Laboratory. Patient One is told in the Health ID app.')).toBeTruthy()
      for (const name of ['Put on hold', 'Cancel order']) expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true')
      await act(async () => read.answer({ items: [uncopied({ rowVersion: 4 })], nextCursor: null, crossFacilityOrders: true }))
      expect(screen.getByText(`${notReceived}. Press Send to Lab, or contact the laboratory.`)).toBeTruthy()
    })

    it('says so in the consultation’s orders, in the caution tone', async () => {
      setLists([], [uncopied()])
      open(ENCOUNTER_ID)
      const list = await screen.findByRole('list', { name: 'Orders from this consultation' })
      const line = within(within(list).getByRole('link', { name: 'Laboratory · Haemoglobin' }).closest('li')!).getByText(notReceived)
      expect(line.className).toContain('hid-ehr-clinical-caution-line')
    })
  })

  it('adds no progress line to a draft’s page that was never sent', async () => {
    setLists([], [labRequest({ ownProgress: labProgress('not_received') })])
    await openOrder('laboratory', LAB)
    expect(screen.queryByText('Laboratory progress')).toBeNull()
  })
})

/**
 * QA of 1 Dec 2026, item 5: a new lab order read "Active" with "Received 16:02" under it. It says "Ordered" and names
 * the laboratory it went to, by name, never by an id; a prescription's "Active" (its course of treatment) stays.
 */
describe('QA 1 Dec, item 5: a new lab order says it was ordered, and where it went', () => {
  const AT_1040 = '2026-10-30T09:40:00.000Z'
  const SENT = `Sent to ${FACILITY_NAME} laboratory at 30 Oct 2026, 10:40`
  const received = { status: 'received', receivedAt: AT_1040, collectedAt: null, lastResultAt: null }

  it('reads "Ordered" in the consultation’s orders, naming this hospital’s laboratory, never "Active" or "Received"', async () => {
    setLists([prescription({ status: 'active' })], [labRequest({ status: 'active', ownProgress: received })])
    open(ENCOUNTER_ID)
    const list = await screen.findByRole('list', { name: 'Orders from this consultation' })
    const row = within(list).getByRole('link', { name: 'Laboratory · Haemoglobin' }).closest('li')!
    expect(within(row).getByText('Ordered')).toBeTruthy()
    expect(within(row).getByText(SENT)).toBeTruthy()
    expect(within(row).queryByText('Active')).toBeNull()
    expect(within(row).queryByText(/^Received/)).toBeNull()
    expect(row.textContent).not.toContain(LAB)
    // A prescription's own status is unchanged.
    expect(within(within(list).getByRole('link', { name: 'Pharmacy · Amoxicillin' }).closest('li')!).getByText('Active')).toBeTruthy()
  })

  it('names the department by its facility, once: never "Demo Laboratory laboratory"', () => {
    expect(ownDepartment('laboratory', 'Demo Hospital')).toBe('Demo Hospital laboratory')
    expect(ownDepartment('pharmacy', ' Demo Hospital ')).toBe('Demo Hospital pharmacy')
    expect(ownDepartment('laboratory', 'Demo Laboratory')).toBe('Demo Laboratory')
    expect(ownDepartment('pharmacy', 'Demo Community Pharmacy')).toBe('Demo Community Pharmacy')
    expect(ownDepartment('laboratory', '')).toBe('this hospital’s laboratory')
  })

  it('reads "Ordered" on its own page, with where it went as its progress', async () => {
    setLists([], [labRequest({ status: 'active', ownProgress: received })])
    await openOrder('laboratory', LAB)
    expect(document.querySelector('.hid-ehr-clinical-meta')!.textContent).toMatch(/^Ordered/)
    expect(savedValue('Laboratory progress').lead).toBe(SENT)
  })

  it('keeps a draft’s and a held request’s own words', async () => {
    setLists([], [labRequest({ status: 'draft' }), labRequest({ id: 'c0000000-0000-4000-8000-000000000002', testDisplay: 'Glucose', status: 'on_hold' })])
    open(ENCOUNTER_ID)
    const list = await screen.findByRole('list', { name: 'Orders from this consultation' })
    expect(within(within(list).getByRole('link', { name: 'Laboratory · Haemoglobin' }).closest('li')!).getByText('Draft')).toBeTruthy()
    expect(within(within(list).getByRole('link', { name: 'Laboratory · Glucose' }).closest('li')!).getByText('On hold')).toBeTruthy()
    expect(within(list).queryByText('Ordered')).toBeNull()
  })

  it('names the laboratory before sending, and in what the create says', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [labRequest({ status: 'active', rowVersion: 1 })])
    api.createRecord.mockResolvedValue({ ...labRequest({ status: 'active', rowVersion: 1 }), labHandoff: { state: 'accepted' } })
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    const create = await screen.findByRole('button', { name: 'Create lab request' })
    change('Test code system', 'LOINC')
    change('Test code', '718-7')
    change('Test display', 'Haemoglobin')
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    fireEvent.click(create)
    await confirmPatient(`Send this lab request (Haemoglobin) for ${PATIENT_NAME} to ${FACILITY_NAME} laboratory?`, 'Send lab request')
    expect(await screen.findByText(`Lab request created and sent to ${FACILITY_NAME} laboratory.`)).toBeTruthy()
    expect(screen.queryByText(/accepted by Lab/)).toBeNull()
  })

  it.each([
    ['laboratory', 'Activate and send to Lab', LAB, 'draft'],
    ['pharmacy', 'Activate', RX, 'draft'],
    ['pharmacy', 'Put on hold', RX, 'active'],
    ['pharmacy', 'Cancel order', RX, 'active'],
    ['pharmacy', 'Mark entered in error', RX, 'active'],
  ] as const)('a %s status form’s button says "%s" itself, never "New status" or "Update status"', async (kind, action, id, status) => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([prescription({ status })], [labRequest({ status })])
    await openOrder(kind, id)
    fireEvent.click(screen.getByRole('button', { name: action }))
    expect(statusSubmit(action)).toBeTruthy()
    expect(screen.queryByText(/New status/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Update status' })).toBeNull()
  })
})

/**
 * QA on production (1 Dec): the consultation's Orders list said "No prescriptions" right after a prescription was saved.
 * A list read that is not fresh may join one started before the save (the HTTP client merges identical reads in flight),
 * which answers the list as it was. Here such a read answers what EHR held before the save; only a fresh one sees it.
 */
describe('QA 1 Dec: the consultation’s Orders list after a save', () => {
  function staleUntilFresh(after: Record<string, unknown[]>) {
    api.records.mockImplementation(async (_f: string, _p: string, _e: string, kind: string, page?: { fresh?: boolean }) => ({
      items: page?.fresh ? after[kind] ?? [] : [], nextCursor: null,
    }))
  }
  const freshReads = (kind: string) => api.records.mock.calls.filter(call => call[3] === kind && (call[4] as { fresh?: boolean } | undefined)?.fresh === true).length

  async function backToConsultation() {
    fireEvent.click(screen.getByRole('button', { name: 'Back to consultation' }))
    return within(await screen.findByRole('list', { name: 'Orders from this consultation' }))
  }

  it('shows a saved prescription in the Orders list as soon as the consultation opens again', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    staleUntilFresh({ prescriptions: [prescription()] })
    fireEvent.click(screen.getByRole('button', { name: 'New prescription' }))
    const save = await screen.findByRole('button', { name: 'Save draft' })
    change('Medication', 'Amoxicillin')
    change('Dose quantity', '500')
    change('Dose unit', 'mg')
    change('Frequency', 'Twice daily')
    change('Instructions', 'After meals')
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
    const before = freshReads('prescriptions')
    const list = await backToConsultation()
    expect(list.getByRole('link', { name: 'Pharmacy · Amoxicillin' })).toBeTruthy()
    expect(screen.queryByText('No prescriptions for this consultation.')).toBeNull()
    // The prescriptions are read afresh once; the lab requests, which the save did not change, as today.
    expect(freshReads('prescriptions')).toBe(before + 1)
    expect(api.records).toHaveBeenLastCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'lab-requests')
    // Opened again later, with nothing saved since, the list is read as today again.
    cleanup()
    api.records.mockClear()
    open(ENCOUNTER_ID)
    await screen.findByRole('region', { name: 'Available actions' })
    await waitFor(() => expect(api.records).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, ENCOUNTER_ID, 'prescriptions'))
    expect(freshReads('prescriptions')).toBe(0)
  })

  it('shows a saved lab request in the Orders list as soon as the consultation opens again', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No lab requests for this consultation.')).toBeTruthy()
    staleUntilFresh({ 'lab-requests': [labRequest()] })
    api.createRecord.mockResolvedValue(labRequest())
    fireEvent.click(screen.getByRole('button', { name: 'New lab request' }))
    await screen.findByRole('button', { name: 'Create lab request' })
    change('Test code system', 'LOINC')
    change('Test code', '718-7')
    change('Test display', 'Haemoglobin')
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SAVE_LAB(), 'Save draft')
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
    const list = await backToConsultation()
    expect(list.getByRole('link', { name: 'Laboratory · Haemoglobin' })).toBeTruthy()
    expect(screen.queryByText('No lab requests for this consultation.')).toBeNull()
  })

  it('shows a change made on the order’s page (Activate) in the Orders list when the consultation opens again', async () => {
    await openOrder('pharmacy', RX)
    staleUntilFresh({ prescriptions: [prescription({ status: 'active', rowVersion: 2 })] })
    api.updateRecord.mockResolvedValue(prescription({ status: 'active', rowVersion: 2 }))
    // As the order page's other tests change a status: its form, a reason, and its submit.
    fireEvent.click(screen.getByRole('button', { name: /^Activate/ }))
    const reason = screen.queryByLabelText(labelled('Reason for change'))
    if (reason) fireEvent.change(reason, { target: { value: 'Ready to give' } })
    fireEvent.submit((reason ?? screen.getAllByRole('button', { name: /^Activate/ }).at(-1)!).closest('form')!)
    await waitFor(() => expect(api.updateRecord).toHaveBeenCalledTimes(1))
    const list = await backToConsultation()
    expect(within(list.getByRole('link', { name: 'Pharmacy · Amoxicillin' }).closest('li') as HTMLElement).getByText('Active')).toBeTruthy()
  })

  /** Every read of `kind` answers nothing, fresh or not: EHR's list lags behind what it just saved (or answers as before). */
  function lagging(kind: string) {
    api.records.mockImplementation(async (_f: string, _p: string, _e: string, listed: string) => ({ items: listed === kind ? [] : lists[listed] ?? [], nextCursor: null, ...listExtra }))
  }

  async function savePrescription() {
    fireEvent.click(screen.getByRole('button', { name: 'New prescription' }))
    const save = await screen.findByRole('button', { name: 'Save draft' })
    change('Medication', 'Amoxicillin')
    change('Dose quantity', '500')
    change('Dose unit', 'mg')
    change('Frequency', 'Twice daily')
    change('Instructions', 'After meals')
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(), 'Save prescription')
  }

  async function labForm() {
    fireEvent.click(screen.getByRole('button', { name: 'New lab request' }))
    const save = await screen.findByRole('button', { name: 'Create lab request' })
    change('Test code system', 'LOINC')
    change('Test code', '718-7')
    change('Test display', 'Haemoglobin')
    return save
  }

  it('shows the saved prescription even when the list read after it does not list it yet, until a read does', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    setLists([prescription()], [])
    await savePrescription()
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
    lagging('prescriptions')
    const list = await backToConsultation()
    expect(list.getByRole('link', { name: 'Pharmacy · Amoxicillin' }).getAttribute('href')).toContain(`${ENCOUNTER_ID}/orders/pharmacy/${RX}`)
    expect(screen.queryByText('No prescriptions for this consultation.')).toBeNull()
    expect(freshReads('prescriptions')).toBeGreaterThan(0)
    // Still not listed: opened again, it is read afresh again and still shows what was saved.
    cleanup()
    api.records.mockClear()
    open(ENCOUNTER_ID)
    expect((await screen.findByRole('list', { name: 'Orders from this consultation' })).textContent).toContain('Amoxicillin')
    expect(freshReads('prescriptions')).toBe(1)
    // Once a read lists it, the list is read as today again, and says only what EHR answers.
    cleanup()
    api.records.mockClear()
    setLists([prescription()], [])
    api.records.mockImplementation(async (_f: string, _p: string, _e: string, kind: string) => ({ items: lists[kind] ?? [], nextCursor: null }))
    open(ENCOUNTER_ID)
    await screen.findByRole('list', { name: 'Orders from this consultation' })
    expect(freshReads('prescriptions')).toBe(1)
    cleanup()
    api.records.mockClear()
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    expect(freshReads('prescriptions')).toBe(0)
  })

  it('shows the saved prescription when a read of the list started before the save answers after it', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    // As the HTTP client merges identical reads in flight: a read of the prescriptions (not fresh) made while one is
    // unanswered gets that one's answer. The prescribe form's own read starts before the save and answers late, with
    // the list as it was then; a fresh read is a request of its own.
    let inFlight: Promise<unknown> | null = null
    let answerLate = () => {}
    api.records.mockImplementation((_f: string, _p: string, _e: string, kind: string, page?: { fresh?: boolean }) => {
      if (kind !== 'prescriptions') return Promise.resolve({ items: lists[kind] ?? [], nextCursor: null })
      if (page?.fresh) return Promise.resolve({ items: [prescription()], nextCursor: null })
      inFlight ??= new Promise(resolve => { answerLate = () => { inFlight = null; resolve({ items: [], nextCursor: null }) } })
      return inFlight
    })
    await savePrescription()
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to consultation' }))
    await screen.findByRole('region', { name: 'Available actions' })
    await act(async () => { answerLate() })
    const list = within(await screen.findByRole('list', { name: 'Orders from this consultation' }))
    expect(list.getByRole('link', { name: 'Pharmacy · Amoxicillin' })).toBeTruthy()
    expect(screen.queryByText('No prescriptions for this consultation.')).toBeNull()
  })

  it('does not read the list afresh after a prescription save that was refused (nothing was saved)', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    api.createRecord.mockRejectedValue(new HidApiError(403, 'Forbidden', { code: 'FORBIDDEN' }))
    await savePrescription()
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to consultation' }))
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    expect(freshReads('prescriptions')).toBe(0)
  })

  it('reads the list afresh after a prescription save whose answer was lost (it may have been saved)', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    api.createRecord.mockRejectedValue(new HidApiError(503, 'Unavailable'))
    staleUntilFresh({ prescriptions: [prescription()] })
    await savePrescription()
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect((await screen.findByRole('alert')).textContent).toContain(SAID_UNAVAILABLE)
    const list = await backToConsultation()
    expect(list.getByRole('link', { name: 'Pharmacy · Amoxicillin' })).toBeTruthy()
    expect(freshReads('prescriptions')).toBe(1)
  })

  it('reads the list afresh again when the fresh read after a save fails, until one is read', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    staleUntilFresh({ prescriptions: [prescription()] })
    await savePrescription()
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
    // The consultation's own fresh read fails once (the order page's read above went through).
    const stale = api.records.getMockImplementation()!
    api.records.mockImplementation(async (...args: Parameters<typeof stale>) => {
      if (args[3] === 'prescriptions' && (args[4] as { fresh?: boolean } | undefined)?.fresh) throw new HidApiError(503, 'Unavailable')
      return stale(...args)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Back to consultation' }))
    expect(await screen.findByText(SAID_UNAVAILABLE)).toBeTruthy()
    cleanup()
    api.records.mockClear()
    api.records.mockImplementation(stale)
    open(ENCOUNTER_ID)
    expect((await screen.findByRole('list', { name: 'Orders from this consultation' })).textContent).toContain('Amoxicillin')
    expect(freshReads('prescriptions')).toBe(1)
  })

  it('reads the list afresh after Lab refused a saved active request (the create named no record)', async () => {
    staff.permissions = [...READ_WRITE, 'lab.work-item.accept']
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No lab requests for this consultation.')).toBeTruthy()
    staleUntilFresh({ 'lab-requests': [labRequest({ status: 'active' })] })
    api.createRecord.mockRejectedValue(new HidApiError(409, `Lab request ${LAB} is saved and active in the EHR, but Lab refused it (LAB_TEST_UNKNOWN)`, { code: 'LAB_HANDOFF_REFUSED' }))
    await labForm()
    fireEvent.change(field('Request handling'), { target: { value: 'active' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create lab request' }))
    await confirmPatient(SEND_LAB(), 'Send lab request')
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
    const before = freshReads('lab-requests')
    const list = await backToConsultation()
    expect(list.getByRole('link', { name: 'Laboratory · Haemoglobin' })).toBeTruthy()
    expect(freshReads('lab-requests')).toBe(before + 1)
  })

  it('shows a request created and sent to another laboratory even when the list read after it does not list it yet', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    staff.permissions = [...READ_WRITE, 'ehr.order-route.send']
    setLists([], [], { crossFacilityOrders: true })
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No lab requests for this consultation.')).toBeTruthy()
    setLists([], [labRequest()], { crossFacilityOrders: true })
    api.createRecord.mockResolvedValue(labRequest())
    routes.send.mockResolvedValue({})
    await labForm()
    await waitFor(() => expect(within(field('Request handling') as unknown as HTMLElement).getAllByRole('option').map(option => (option as HTMLOptionElement).value)).toContain('route'))
    fireEvent.change(field('Request handling'), { target: { value: 'route' } })
    change('Search for the laboratory', 'Demo Laboratory')
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('radio', { name: /^Demo Laboratory · Registered office not on record/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: `I confirm that Patient One agreed that ${FACILITY_NAME} sends this test request to Demo Laboratory.` }))
    fireEvent.click(screen.getByRole('button', { name: 'Create and send to Demo Laboratory' }))
    await confirmPatient(`Send this lab request (Haemoglobin) for ${PATIENT_NAME} to Demo Laboratory?`, 'Send lab request')
    expect(await screen.findByText(/^Lab request created and sent to Demo Laboratory\./)).toBeTruthy()
    lagging('lab-requests')
    const list = await backToConsultation()
    expect(list.getByRole('link', { name: 'Laboratory · Haemoglobin' })).toBeTruthy()
    expect(screen.queryByText('No lab requests for this consultation.')).toBeNull()
  })

  it('shows a held prescription as its page last read it, after a change there', async () => {
    setLists([], [])
    open(ENCOUNTER_ID)
    expect(await screen.findByText('No prescriptions for this consultation.')).toBeTruthy()
    setLists([prescription()], [])
    await savePrescription()
    expect(await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })).toBeTruthy()
    setLists([prescription({ status: 'active', rowVersion: 2 })], [])
    api.updateRecord.mockResolvedValue(prescription({ status: 'active', rowVersion: 2 }))
    fireEvent.click(screen.getByRole('button', { name: /^Activate/ }))
    const reason = screen.queryByLabelText(labelled('Reason for change'))
    if (reason) fireEvent.change(reason, { target: { value: 'Ready to give' } })
    fireEvent.submit((reason ?? screen.getAllByRole('button', { name: /^Activate/ }).at(-1)!).closest('form')!)
    await waitFor(() => expect(api.updateRecord).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(freshReads('prescriptions')).toBeGreaterThanOrEqual(2))
    lagging('prescriptions')
    const list = await backToConsultation()
    expect(within(list.getByRole('link', { name: 'Pharmacy · Amoxicillin' }).closest('li') as HTMLElement).getByText('Active')).toBeTruthy()
  })
})

const MATCH_ON_THE_WIRE = { prescriptionId: 'a0000000-0000-4000-8000-000000000001', encounterId: ENCOUNTER_ID, medicationDisplay: 'Amoxil',
  status: 'active', startsOn: null, endsOn: null, createdAt: '2026-12-20T09:00:00.000Z', matchedBy: 'name' }

describe('the same medicine already prescribed, and interactions not checked (ORD-10, ORD-13)', () => {
  const MEDICINE = 'Amoxicillin 500 mg'
  const ONE = 'This patient already has a current prescription for this medicine. Check it before you continue.'
  const INTERACTIONS = 'Drug interactions are not checked by Health ID. Check them in your usual reference.'
  const UNREAD = 'This page couldn’t check whether the patient already has a current prescription for this medicine. Check their prescriptions before you continue.'
  const match = (overrides: Record<string, unknown> = {}) => ({ medicine: 'Amoxicillin 250 mg capsules', status: 'active',
    startsOn: '2026-12-20', endsOn: '2026-12-31', writtenAt: '2026-12-19T09:00:00.000Z', ...overrides })
  const found = (matches = [match()], message = ONE) => ({ checked: true, matches, message })

  async function form() {
    open(`${ENCOUNTER_ID}/orders/new/pharmacy`)
    return screen.findByRole('button', { name: 'Save draft' })
  }

  /** The medicine typed, then left for the next field. */
  function prescribe(medicine = MEDICINE) {
    change('Medication', medicine)
    fireEvent.blur(field('Medication'))
  }

  function fillRest() {
    change('Frequency', 'Three times daily')
    change('Instructions', 'After meals')
  }

  /** What the page says between the fields and the button, as a screen reader is told it. */
  const said = () => screen.getByRole('status', { name: 'Same medicine' })
  const CHECKING = 'Checking their current prescriptions for this medicine…'
  /** Whether it is said: the line keeps its space when it isn't (clinical.css). */
  const checking = () => !screen.getByText(CHECKING).classList.contains('hid-ehr-clinical-orders-unsaid')
  /** The question before saving, as it stands. */
  const question = async () => within(await screen.findByRole('dialog', { name: 'Confirm the patient' })).getByText(/^Save this prescription of/).textContent
  const COVERS = 'The same-medicine check looks only at current prescriptions written at this facility, by medicine name. Ask the patient what else they take.'
  const UNCLEAR = 'Your last save may have gone through. Check the consultation’s orders before you save again.'
  const EARLIER_UNCLEAR = 'An earlier save may have gone through. Check the consultation’s orders before you save again.'

  it('always says above Save that interactions are not checked, on a prescription only', async () => {
    const save = await form()
    const line = screen.getByText(INTERACTIONS)
    expect(line.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Beside it, what the same-medicine check covers, whatever that check answers.
    expect(line.previousElementSibling?.textContent).toBe(COVERS)
    expect(document.body.textContent).not.toMatch(/no interactions/i)
    cleanup()
    open(`${ENCOUNTER_ID}/orders/new/laboratory`)
    await screen.findByLabelText(/^Test display/)
    expect(screen.queryByText(INTERACTIONS)).toBeNull()
    expect(screen.queryByText(COVERS)).toBeNull()
  })

  it('asks once the medicine is left, and shows what the EHR says with each prescription, above Save, which stays on', async () => {
    api.duplicateMedicineCheck.mockResolvedValue(found([match(), match({ medicine: 'Augmentin 625 mg', status: 'on_hold', startsOn: null, endsOn: null }),
      match({ medicine: 'Amoxil', status: 'draft', startsOn: '2026-12-24', endsOn: null })],
    'This patient already has 3 current prescriptions for this medicine. Check them before you continue.'))
    const save = await form()
    change('Medication', MEDICINE)
    expect(api.duplicateMedicineCheck).not.toHaveBeenCalled()
    fireEvent.blur(field('Medication'))
    expect(await within(said()).findByText('This patient already has 3 current prescriptions for this medicine. Check them before you continue.')).toBeTruthy()
    expect(api.duplicateMedicineCheck.mock.calls).toEqual([[FACILITY_ID, PATIENT_ID, MEDICINE]])
    expect(within(said()).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Amoxicillin 250 mg capsules: active, 20 Dec 2026 to 31 Dec 2026', 'Augmentin 625 mg: on hold, written 19 Dec 2026',
      'Amoxil: draft, from 24 Dec 2026'])
    expect(said().compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect((save as HTMLButtonElement).disabled).toBe(false)
  })

  it('shows five of many, and how many more there are', async () => {
    api.duplicateMedicineCheck.mockResolvedValue(found(Array.from({ length: 7 }, (_, index) => match({ medicine: `Amoxicillin ${index}` }))))
    await form()
    prescribe()
    expect((await within(said()).findAllByRole('listitem')).map(item => item.textContent).slice(4)).toEqual([
      'Amoxicillin 4: active, 20 Dec 2026 to 31 Dec 2026', 'And 2 more.'])
  })

  it('asks as soon as a medicine is picked from the list, and not again for the same one', async () => {
    await form()
    change('Medication', 'Amoxicillin')
    await waitFor(() => expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(1))
    fireEvent.blur(field('Medication'))
    change('Medication', 'Amoxicillin ')
    fireEvent.blur(field('Medication'))
    expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(1)
  })

  it('takes the warning away as the medicine changes, and never shows an answer for another one', async () => {
    let late: (value: unknown) => void = () => {}
    api.duplicateMedicineCheck.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
    await form()
    prescribe('Amoxil')
    prescribe('Paracetamol 500 mg')
    await waitFor(() => expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(2))
    await act(async () => { late(found()) })
    expect(said().textContent).toBe('')
    api.duplicateMedicineCheck.mockResolvedValue(found())
    prescribe('Amoxil')
    expect(await within(said()).findByText(ONE)).toBeTruthy()
    change('Medication', 'Amoxil 5')
    expect(said().textContent).toBe('')
  })

  it('says nothing where nothing is found, and never that nothing was', async () => {
    await form()
    prescribe()
    await waitFor(() => expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(said().textContent).toBe('')
    change('Medication', '   ')
    fireEvent.blur(field('Medication'))
    expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no answer', () => api.duplicateMedicineCheck.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
    ['a server failure', () => api.duplicateMedicineCheck.mockRejectedValueOnce(new HidApiError(503, 'Unavailable', { code: 'UPSTREAM_UNAVAILABLE' }))],
    ['a refusal', () => api.duplicateMedicineCheck.mockRejectedValueOnce(new HidApiError(403, 'No', { code: 'CONSENT_REQUIRED' }))],
    ['a check that did not run', () => api.duplicateMedicineCheck.mockResolvedValueOnce({ checked: false, matches: [], message: null })],
  ])('says that it couldn’t check on %s, saves all the same, and asks again when the field is left again', async (_what, fail) => {
    fail()
    const save = await form()
    prescribe()
    expect(await within(said()).findByText(UNREAD)).toBeTruthy()
    // The question before saving says it too, and the save goes ahead.
    fillRest()
    fireEvent.click(save)
    expect(await question()).toBe(`${SAVE_RX(MEDICINE)} This page couldn’t check whether they already have a current prescription for this medicine.`)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.blur(field('Medication'))
    await waitFor(() => expect(said().textContent).toBe(''))
    expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(2)
    fireEvent.click(save)
    await waitFor(async () => expect(await question()).toBe(SAVE_RX(MEDICINE)))
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
  })

  it('couldn’t check stays said while it is asked again, until there is an answer', async () => {
    api.duplicateMedicineCheck.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await form()
    prescribe()
    const notice = await within(said()).findByText(UNREAD)
    let answer: (value: unknown) => void = () => {}
    api.duplicateMedicineCheck.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    fireEvent.blur(field('Medication'))
    await waitFor(() => expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(2))
    expect(within(said()).getByText(UNREAD)).toBe(notice)
    expect(checking()).toBe(true)
    await act(async () => { answer(found()) })
    expect(said().textContent).toContain(ONE)
    expect(said().textContent).not.toContain(UNREAD)
  })

  describe('nothing moves Save while it is pressed', () => {
    let answer: (value: unknown) => void
    /** Save is pressed straight from the medicine's field, as a mouse (and a touch) does it: the press leaves the field. */
    async function pressed() {
      answer = () => {}
      const save = await form()
      fillRest()
      api.duplicateMedicineCheck.mockImplementation(() => new Promise(resolve => { answer = resolve }))
      change('Medication', MEDICINE)
      fireEvent.pointerDown(save)
      fireEvent.mouseDown(save)
      fireEvent.blur(field('Medication'))
      await waitFor(() => expect(api.duplicateMedicineCheck).toHaveBeenCalled())
      return save
    }
    /** The form's own region: the open question has one of the same name. */
    const above = () => screen.getAllByRole('status', { name: 'Same medicine' })[0]!.textContent
    const letGo = (save: HTMLElement) => { fireEvent.pointerUp(save); fireEvent.mouseUp(save) }

    it('the check is asked at once and drawn once the press has done its work: the question opens', async () => {
      const save = await pressed()
      expect([checking(), said().textContent]).toEqual([false, ''])
      letGo(save)
      fireEvent.click(save)
      expect(await question()).toBe(`${SAVE_RX(MEDICINE)}${STILL_CHECKING}`)
      await waitFor(() => expect(checking()).toBe(true))
      expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(1)
      await act(async () => { answer(found()) })
      expect(above()).toContain(ONE)
      expect(await question()).toBe(`${SAVE_RX(MEDICINE)} They already have a current prescription for this medicine.`)
    })

    it('an answer that comes during a long press waits for its end', async () => {
      const save = await pressed()
      await act(async () => { answer(found()) })
      expect([checking(), said().textContent]).toEqual([false, ''])
      letGo(save)
      fireEvent.click(save)
      expect(await question()).toContain(SAVE_RX(MEDICINE))
      await waitFor(() => expect(above()).toContain(ONE))
      expect(checking()).toBe(false)
    })

    it('a check that fails during a long press is said once it is over, and is not asked a second time by the save', async () => {
      const save = await pressed()
      await act(async () => { answer({ checked: false, matches: [], message: null }) })
      expect(above()).toBe('')
      letGo(save)
      fireEvent.click(save)
      expect(await question()).toContain(SAVE_RX(MEDICINE))
      await waitFor(() => expect(above()).toContain(UNREAD))
      expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['let go beside it', (save: HTMLElement) => letGo(save)],
      ['a touch that turns into a scroll', (save: HTMLElement) => fireEvent.pointerCancel(save)],
      ['the window left while it is held', () => fireEvent.blur(window)],
      ['its end never heard of, then a press elsewhere', () => fireEvent.pointerDown(field('Frequency'))],
    ])('a press that does nothing holds nothing back for long: %s', async (_what, end) => {
      const save = await pressed()
      end(save)
      await waitFor(() => expect(checking()).toBe(true))
      expect(screen.queryByRole('dialog')).toBeNull()
      await act(async () => { answer(found()) })
      expect(said().textContent).toContain(ONE)
    })

    it('an answer that comes while the question’s own button is pressed waits too', async () => {
      const save = await pressed()
      letGo(save)
      fireEvent.click(save)
      const sheet = await screen.findByRole('dialog', { name: 'Confirm the patient' })
      await waitFor(() => expect(checking()).toBe(true))
      const go = within(sheet).getByRole('button', { name: 'Save prescription' })
      fireEvent.pointerDown(go)
      await act(async () => { answer(found()) })
      expect(await question()).toBe(`${SAVE_RX(MEDICINE)}${STILL_CHECKING}`)
      letGo(go)
      await act(async () => { fireEvent.click(go) })
      await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    })

    it('a press on another field holds nothing back', async () => {
      await form()
      api.duplicateMedicineCheck.mockResolvedValue(found())
      change('Medication', MEDICINE)
      fireEvent.pointerDown(field('Frequency'))
      fireEvent.mouseDown(field('Frequency'))
      fireEvent.blur(field('Medication'))
      expect(checking()).toBe(true)
      expect(await within(said()).findByText(ONE)).toBeTruthy()
    })
  })

  it('still checking: the page and the question say so, and the save doesn’t wait', async () => {
    let answer: (value: unknown) => void = () => {}
    api.duplicateMedicineCheck.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    const save = await form()
    prescribe()
    expect(checking()).toBe(true)
    fillRest()
    fireEvent.click(save)
    expect(await question()).toBe(`${SAVE_RX(MEDICINE)}${STILL_CHECKING}`)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    await act(async () => { answer(found()) })
  })

  it.each([
    ['found one', found(), `${SAVE_RX(MEDICINE)} They already have a current prescription for this medicine.`],
    ['found none', { checked: true, matches: [], message: null }, `${SAVE_RX(MEDICINE)}${CHECKED_NONE}`],
    ['did not run', { checked: false, matches: [], message: null }, `${SAVE_RX(MEDICINE)} This page couldn’t check whether they already have a current prescription for this medicine.`],
  ])('an answer while the question is open is said in the question, live, and Confirm stays on: %s', async (_what, late, words) => {
    let answer: (value: unknown) => void = () => {}
    api.duplicateMedicineCheck.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    const save = await form()
    prescribe()
    fillRest()
    fireEvent.click(save)
    expect(await question()).toBe(`${SAVE_RX(MEDICINE)}${STILL_CHECKING}`)
    const sheet = within(screen.getByRole('dialog', { name: 'Confirm the patient' }))
    // The live region is there before the answer, and is the same one after it.
    const live = sheet.getByRole('status')
    expect(live.textContent).toBe(STILL_CHECKING)
    await act(async () => { answer(late) })
    expect(await question()).toBe(words)
    expect(sheet.getByRole('status')).toBe(live)
    expect((sheet.getByRole('button', { name: 'Save prescription' }) as HTMLButtonElement).disabled).toBe(false)
    await confirmPatient(words, 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
  })

  it('nothing found: said only where the question had said that the check wasn’t finished, and never above Save', async () => {
    let answer: (value: unknown) => void = () => {}
    api.duplicateMedicineCheck.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    const save = await form()
    prescribe()
    fillRest()
    fireEvent.click(save)
    expect(await question()).toBe(`${SAVE_RX(MEDICINE)}${STILL_CHECKING}`)
    await act(async () => { answer({ checked: true, matches: [], message: null }) })
    expect(await question()).toBe(`${SAVE_RX(MEDICINE)}${CHECKED_NONE}`)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(said().textContent).toBe('')
    expect(document.body.textContent).not.toContain(CHECKED_NONE.trim())
    // Asked again, the check was finished before the question opened.
    fireEvent.click(save)
    expect(await question()).toBe(SAVE_RX(MEDICINE))
  })

  it('Enter saves without leaving the field: the medicine is asked about then', async () => {
    api.duplicateMedicineCheck.mockResolvedValue(found())
    await form()
    fillRest()
    change('Medication', MEDICINE)
    expect(api.duplicateMedicineCheck).not.toHaveBeenCalled()
    fireEvent.submit(field('Medication').closest('form')!)
    await waitFor(async () => expect(await question()).toBe(`${SAVE_RX(MEDICINE)} They already have a current prescription for this medicine.`))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await within(said()).findByText(ONE)).toBeTruthy()
    expect(api.duplicateMedicineCheck.mock.calls).toEqual([[FACILITY_ID, PATIENT_ID, MEDICINE]])
  })

  it('an older request that fails late never takes the place of the latest answer', async () => {
    let fail: (reason: unknown) => void = () => {}
    api.duplicateMedicineCheck.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    await form()
    prescribe()
    await waitFor(() => expect(api.duplicateMedicineCheck).toHaveBeenCalledTimes(1))
    prescribe('Paracetamol 500 mg')
    api.duplicateMedicineCheck.mockResolvedValue(found())
    prescribe()
    await within(said()).findByText(ONE)
    await act(async () => { fail(new HidApiError(504, 'Late')) })
    expect(within(said()).getByText(ONE)).toBeTruthy()
    expect(screen.queryByText(UNREAD)).toBeNull()
  })

  it('a field emptied after a check that failed: nothing more is said of that medicine', async () => {
    api.duplicateMedicineCheck.mockRejectedValueOnce(new HidApiError(503, 'Unavailable'))
    await form()
    prescribe()
    await within(said()).findByText(UNREAD)
    prescribe('')
    expect(said().textContent).toBe('')
    expect(checking()).toBe(false)
  })

  it('after a save that may have gone through, the medicine is asked about again', async () => {
    api.createRecord.mockRejectedValueOnce(new HidApiError(504, 'No answer'))
    const save = await form()
    prescribe()
    await waitFor(() => expect(checking()).toBe(false))
    fillRest()
    api.duplicateMedicineCheck.mockResolvedValue(found([match({ medicine: MEDICINE, status: 'draft' })]))
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    expect(await within(said()).findByText(ONE)).toBeTruthy()
    // The one listed can be the one just saved.
    expect(within(said()).getByText(UNCLEAR)).toBeTruthy()
    fireEvent.click(save)
    expect(await question()).toBe(`${SAVE_RX(MEDICINE)} They already have a current prescription for this medicine.`)
  })

  describe('a save with no clear answer, then another', () => {
    /** Each save's end, one after the other, and what stands above Save after it. */
    async function saves(...ends: (() => void)[]) {
      const save = await form()
      prescribe()
      await waitFor(() => expect(checking()).toBe(false))
      fillRest()
      const words: (string | null)[] = []
      for (const [index, end] of ends.entries()) {
        end()
        // Another save, not the same one sent again.
        change('Instructions', `After meals, ${index}`)
        fireEvent.click(save)
        await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
        await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false))
        words.push([UNCLEAR, EARLIER_UNCLEAR].filter(line => screen.queryByText(line)).join(' and ') || null)
      }
      return words
    }
    const noAnswer = () => api.createRecord.mockRejectedValueOnce(new HidApiError(504, 'No answer'))
    const refusedSave = () => api.createRecord.mockRejectedValueOnce(new HidApiError(422, 'Not taken', { code: 'VALIDATION_FAILED' }))
    const allergyCheckFails = () => api.allergyCheck.mockRejectedValueOnce(new HidApiError(503, 'Unavailable'))

    it.each([
      ['refused', [noAnswer, refusedSave], [UNCLEAR, EARLIER_UNCLEAR]],
      ['refused twice', [noAnswer, refusedSave, refusedSave], [UNCLEAR, EARLIER_UNCLEAR, EARLIER_UNCLEAR]],
      ['stopped before it was sent', [noAnswer, allergyCheckFails], [UNCLEAR, EARLIER_UNCLEAR]],
      ['with no clear answer either', [noAnswer, noAnswer], [UNCLEAR, UNCLEAR]],
      ['refused, then one more with no clear answer', [noAnswer, refusedSave, noAnswer], [UNCLEAR, EARLIER_UNCLEAR, UNCLEAR]],
      ['after one that was refused', [refusedSave, refusedSave], [null, null]],
    ])('%s: what may have gone through is named as it was', async (_what, ends, words) => {
      expect(await saves(...ends)).toEqual(words)
    })
  })

  it('after a save that was refused outright, it is not said that it may have gone through', async () => {
    api.createRecord.mockRejectedValueOnce(new HidApiError(422, 'Not taken', { code: 'VALIDATION_FAILED' }))
    const save = await form()
    prescribe()
    await waitFor(() => expect(checking()).toBe(false))
    fillRest()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await screen.findByRole('alert')
    expect(screen.queryByText(UNCLEAR)).toBeNull()
  })

  describe('what the save’s own check found, on the prescription’s page', () => {
    async function saved() {
      api.createRecord.mockResolvedValue({ ...prescription(), duplicateMedicines: { checked: true, matches: [MATCH_ON_THE_WIRE], message: ONE } })
      const save = await form()
      prescribe()
      fillRest()
      fireEvent.click(save)
      await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
      await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })
      expect(await screen.findByText(ONE)).toBeTruthy()
    }
    async function activate() {
      fireEvent.click(screen.getByRole('button', { name: 'Activate' }))
      change('Reason for change', 'Reviewed (fictional)')
      await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
    }

    it('stays when an Activate is refused, and goes once one has gone through', async () => {
      await saved()
      api.updateRecord.mockRejectedValueOnce(new HidApiError(403, 'No', { code: 'CONSENT_REQUIRED' }))
      await activate()
      expect(await screen.findByRole('alert')).toBeTruthy()
      expect(screen.getByText(ONE)).toBeTruthy()
      api.updateRecord.mockResolvedValueOnce(prescription({ status: 'active', rowVersion: 2 }))
      await act(async () => { fireEvent.submit(field('Reason for change').closest('form')!) })
      expect(await screen.findByText(/^Prescription status updated\./)).toBeTruthy()
      expect(screen.queryByText(ONE)).toBeNull()
    })

    it('is put in a live region that was on the page, empty, while the prescription loaded', async () => {
      const read = api.records.getMockImplementation()
      let answer = () => {}
      api.createRecord.mockResolvedValue({ ...prescription(), duplicateMedicines: { checked: true, matches: [MATCH_ON_THE_WIRE], message: ONE } })
      const save = await form()
      prescribe()
      fillRest()
      api.records.mockImplementation((...asked: unknown[]) => new Promise((resolve, reject) => {
        answer = () => { Promise.resolve(read?.(...asked)).then(resolve, reject) }
      }))
      fireEvent.click(save)
      await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
      expect(await screen.findByText('Loading records…')).toBeTruthy()
      const regions = screen.getAllByRole('status').filter(region => region.textContent === '')
      expect(screen.queryByText('Clinical record saved.')).toBeNull()
      await act(async () => { answer() })
      const region = (await screen.findByText('Clinical record saved.')).closest('[role="status"]')!
      expect(region.textContent).toBe(`Clinical record saved.${ONE}`)
      expect(regions).toContain(region)
    })
  })

  it('says it again as the save is confirmed, and saves the same prescription', async () => {
    api.duplicateMedicineCheck.mockResolvedValue(found())
    const save = await form()
    prescribe()
    await within(said()).findByText(ONE)
    fillRest()
    fireEvent.click(save)
    await confirmPatient(`${SAVE_RX(MEDICINE)} They already have a current prescription for this medicine.`, 'Save prescription')
    await waitFor(() => expect(api.createRecord).toHaveBeenCalledTimes(1))
    expect(api.createRecord.mock.calls[0]![4]).toEqual({ medicationDisplay: MEDICINE, doseQuantity: undefined, doseUnit: undefined, routeCode: undefined,
      frequency: 'Three times daily', instructions: 'After meals', status: 'draft' })
  })

  it.each([
    ['what the save’s own check found', { checked: true, matches: [MATCH_ON_THE_WIRE], message: ONE }, ONE],
    ['that the save’s own check did not run', { checked: false, matches: [], message: null }, UNREAD],
    ['nothing where nothing was found', { checked: true, matches: [], message: null }, ''],
    ['nothing where the answer says nothing', undefined, ''],
    ['that it couldn’t check where the answer can’t be read', { checked: true }, UNREAD],
  ])('after the save, the prescription’s page says %s', async (_what, duplicateMedicines, words) => {
    api.createRecord.mockResolvedValue({ ...prescription(), ...(duplicateMedicines ? { duplicateMedicines } : {}) })
    const save = await form()
    prescribe()
    fillRest()
    fireEvent.click(save)
    await confirmPatient(SAVE_RX(MEDICINE), 'Save prescription')
    await screen.findByRole('heading', { level: 1, name: 'Amoxicillin' })
    expect(await screen.findByText('Clinical record saved.')).toBeTruthy()
    // In the same live region as the word that it was saved, so a screen reader is told both.
    expect(screen.getByText('Clinical record saved.').closest('[role="status"]')!.textContent).toBe(`Clinical record saved.${words}`)
  })
})

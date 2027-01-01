import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import type { LabAccession, LabExecution, LabResult, LabResultRevision, LabSpecimen, LabWorkItem } from '../../../../staff/api'
import { forgetReceiving } from '../../../../staff/orderRoutes'
import { forgetBillingServed, learnBillingServed } from '../../../../ehr-blue/departments/commerce/served'
import { forgetCannotCompleteServed } from '../../../../cannotCompleteServed'
import { forgetLateCorrectionServed } from '../../../../lateCorrectionServed'
import { forgetWrongPatientServed } from '../../../../wrongPatientServed'
import { Laboratory } from '../../../../ehr-blue/departments/laboratory/Laboratory'
import { NewRequest } from '../../../../ehr-blue/departments/laboratory/NewRequest'
import { Results } from '../../../../ehr-blue/departments/laboratory/Results'
import { PatientBanner } from '../../../../kasuwa/parts'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'

/*
 * Lab launch readiness: the Laboratory's work list, requests and Results as a real facility meets them, over today's
 * Lab API (hid-system 34d69557). The harness is Laboratory.test.tsx's own (its mocks and fixture builders); the tests
 * live here so the open pull requests changing that file don't meet these. Every person and facility is fictional.
 */
const api = vi.hoisted(() => ({
  labWorkItems: vi.fn(), createLabAccession: vi.fn(), labAccession: vi.fn(), transitionSpecimen: vi.fn(), labExecutions: vi.fn(),
  startLabExecution: vi.fn(), completeLabExecution: vi.fn(), enterLabResult: vi.fn(), correctLabResult: vi.fn(),
  verifyLabResult: vi.fn(), releaseLabResult: vi.fn(), labResultHistory: vi.fn(),
}))
const routes = vi.hoisted(() => ({ incoming: vi.fn(), cannotComplete: vi.fn(), reportWrongPatient: vi.fn(), get: vi.fn(),
  findCorrectable: vi.fn(), correctWrongPatient: vi.fn(), accept: vi.fn(), decline: vi.fn() }))
// Every staff API member the page reaches for that this test does not provide.
const unprovided = vi.hoisted(() => new Set<string>())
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
vi.mock('../../../../staff/api', () => {
  const watched = <T extends object>(target: T) => new Proxy(target, {
    get(object, property) {
      if (typeof property === 'string' && !(property in object)) unprovided.add(property)
      return Reflect.get(object, property)
    },
  })
  return { staffApi: watched(api), orderRoutesApi: watched(routes) }
})

const PATIENT = 'a0000000-0000-4000-8000-0000004f9c2e'
/** A facility that is not one of the demo tenant's (blueFacilities.ts), where point of care is not served. */
const REAL_LAB = 'f7000000-0000-4000-8000-0000000000aa'
const problem = (status: number, code: string, message: string) => new HidApiError(status, message, { code })
const WORK = ['lab.work-item.read']
const ACCESSION = [...WORK, 'lab.accession.create', 'lab.accession.read']
const CUSTODY = [...ACCESSION, 'lab.specimen.collect', 'lab.specimen.receive', 'lab.specimen.reject']
const PROCESSING = [...ACCESSION, 'lab.execution.read', 'lab.execution.start', 'lab.execution.complete', 'lab.result.enter',
  'lab.result.correct', 'lab.result.verify', 'lab.result.release', 'lab.result.released.read']

const workItem = (overrides: Partial<LabWorkItem> = {}): LabWorkItem => ({
  id: 'work-item-1', patientId: PATIENT, version: 1, status: 'accepted', testName: 'Haemoglobin',
  accessionId: null, accessionNumber: null, acceptedAt: '2026-10-09T08:00:00.000Z', ...overrides,
})
/** What today's work list sends of a received sample: its accession and its samples' statuses, nothing of its tests. */
const received = (overrides: Partial<LabWorkItem> = {}) => workItem({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123',
  specimenStatuses: ['received'], ...overrides })
/** A work item with the stage facts the work list may send beyond today's (proposed, POINT_OF_CARE_SPEC §4). */
type Listed = Partial<LabWorkItem> & { readonly openWork?: boolean; readonly executionStatuses?: readonly string[] }
const listed = (overrides: Listed) => received(overrides as Partial<LabWorkItem>)
const specimen = (status: string, overrides: Partial<LabSpecimen> = {}): LabSpecimen => ({
  id: 'specimen-1', accessionId: 'accession-1', specimenIdentifier: 'SPC-000123', specimenType: 'Venous blood', status, version: 2,
  ...overrides,
})
const accession = (specimens: LabSpecimen[]): LabAccession => ({
  id: 'accession-1', accessionNumber: 'ACC-2026-000123', workItemId: 'work-item-1', status: 'open', specimens,
})
const revision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({
  version: 1, resultType: 'numeric', numericValue: 7.1, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5',
  abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'unverified', releaseStatus: 'not_released',
  enteredAt: '2026-10-09T10:00:00.000Z', correctionReason: null, ...overrides,
})
const draftResult = (overrides: Partial<LabResult> = {}): LabResult => ({
  id: 'result-1', executionId: 'execution-1', status: 'entered_unverified', verificationStatus: 'unverified',
  currentVersion: 1, currentReleasedVersion: null, revisions: [revision()], ...overrides,
})
const publishedResult = () => draftResult({ status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1,
  revisions: [revision({ verificationStatus: 'verified', releaseStatus: 'released', releasedAt: '2026-10-09T12:00:00.000Z' })] })
/** A correction (version 2) of a released result (version 1), saved and waiting to be checked. */
const correctionOfReleased = () => draftResult({ currentVersion: 2, currentReleasedVersion: 1, revisions: [
  revision({ verificationStatus: 'verified', releaseStatus: 'released', releasedAt: '2026-10-09T12:00:00.000Z' }),
  revision({ version: 2, numericValue: 11.7, correctionReason: 'Typed 7.1 for 11.7' })] })
const execution = (overrides: Partial<LabExecution> = {}): LabExecution => ({
  id: 'execution-1', accessionId: 'accession-1', specimenId: 'specimen-1', requestedTestId: 'requested-test-1',
  test: { codeSystem: 'LOINC', code: '718-7', name: 'Hemoglobin' }, patientId: PATIENT, facilityId: DEMO_LABORATORY_ID,
  status: 'completed', method: 'Automated haematology analyser', startedAt: '2026-10-09T09:00:00.000Z',
  completedAt: '2026-10-09T09:30:00.000Z', version: 2, result: null, ...overrides,
})

/* Work from an order another facility sent (Demo Hospital), as Laboratory.test.tsx's own. */
const ROUTE_ID = '9c1b2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e'
const routeCard = (overrides: Record<string, unknown> = {}) => ({ id: ROUTE_ID, reference: '9C1B2D3E', effectiveState: 'accepted',
  access: 'work', orderingFacilityName: 'Demo Hospital', ordererName: 'Dr Demo Clinician', version: 3, endedKind: null, ...overrides })
const PERSON = { fullName: 'Patient One', sex: 'female', dateOfBirth: '1990-01-01', healthIdLast4: 'AAA2' }
const routed = (overrides: Partial<LabWorkItem> & Record<string, unknown> = {}) => workItem({ id: 'w-routed', priority: 'routine',
  specimenStatuses: [], orderRoute: routeCard() as LabWorkItem['orderRoute'], patient: PERSON, ...overrides })
const answer = (items: LabWorkItem[], fields: Record<string, unknown> = {}) => ({ items, crossFacilityOrders: true, crossFacilityWork: true,
  receives: true, routesHere: { waiting: false, held: true }, lateCorrection: true, ...fields })
const RECEIVE = [...ACCESSION, 'lab.order-route.receive']
const CC = 'We can’t complete this order'

function as(permissions: string[], overrides: Partial<FakeFacility> = {}) {
  session.facility = fakeFacility(permissions, overrides)
}

/** The work list's address in the frame; a request opens below it. */
const WORK_LIST = '/provider/laboratory/work'
const RESULTS = '/provider/laboratory/results'

function renderPage(route = WORK_LIST) {
  return renderDept(<Laboratory />, { route })
}

/** A request's card button, named by its next action, then who and which tests. */
async function findCard(test: string) {
  return screen.findByRole('button', { name: new RegExp(`, ${test}$`) })
}

/** The stage card's body: what to do now. */
function stageCard() {
  return document.getElementById('lab-stage-title')!.closest('section') as HTMLElement
}

async function openRecord(test = 'Haemoglobin') {
  fireEvent.click(await findCard(test))
  await screen.findByRole('heading', { level: 1, name: test })
}

/** Renders the page as `permissions` on a list of `item`, opens it and waits for its accession to be read. */
async function openAccession(permissions: string[], value: LabAccession, item: LabWorkItem | ReturnType<typeof answer>) {
  as(permissions)
  api.labWorkItems.mockResolvedValue('items' in item ? item : { items: [item] })
  api.labAccession.mockResolvedValue(value)
  renderPage()
  await openRecord()
  await waitFor(() => expect(api.labAccession).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1'))
  await waitFor(() => expect(within(stageCard()).queryByText('Loading…')).toBeNull())
}

async function refusalOf(control: HTMLElement) {
  await waitFor(() => expect(control.getAttribute('aria-invalid')).toBe('true'))
  return document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent
}

/** Answers a confirm sheet, by its title, with its confirm (or Cancel). */
async function answerSheet(title: string, answer: string) {
  const sheet = await screen.findByRole('dialog', { name: title })
  await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: answer })) })
  return sheet
}

/** Each stage tab as it reads, with whether it is the one shown. */
function stageTabs() {
  return within(screen.getByRole('navigation', { name: 'Stage' })).getAllByRole('button')
    .map(stage => [stage.textContent, stage.getAttribute('aria-pressed')])
}

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  vi.clearAllMocks()
  unprovided.clear()
  as(WORK)
  api.labWorkItems.mockResolvedValue({ items: [] })
  api.labExecutions.mockResolvedValue({ items: [] })
  routes.incoming.mockResolvedValue({ items: [], crossFacilityOrders: true, crossFacilityWork: true })
  forgetReceiving(); forgetCannotCompleteServed(); forgetLateCorrectionServed(); forgetWrongPatientServed(); forgetBillingServed()
})
afterEach(() => {
  vi.useRealTimers()
  // Nothing outside the provided staff API members was reached for, and nothing kept in the browser.
  expect([...unprovided]).toEqual([])
  expect(window.localStorage.length).toBe(0)
  expect(window.sessionStorage.length).toBe(0)
  vi.unstubAllEnvs()
  forgetReceiving(); forgetCannotCompleteServed(); forgetLateCorrectionServed(); forgetWrongPatientServed(); forgetBillingServed()
})

describe('lab launch: finished work reaches Done, and Results only says what it knows', () => {
  it('moves a request Lab says has no work left to Done, and Results lists it', async () => {
    api.labWorkItems.mockResolvedValue({ items: [listed({ id: 'w-done', testName: 'Finished test', openWork: false }),
      listed({ id: 'w-open', testName: 'Open test', accessionId: 'accession-2', openWork: true })] })
    const { unmount } = renderPage()
    await findCard('Open test')
    expect(stageTabs()).toEqual([['Waiting for sample0', 'false'], ['Testing1', 'true'], ['Enter results0', 'false'],
      ['Check & release0', 'false'], ['Done1', 'false']])
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Stage' })).getByRole('button', { name: /^Done/ }))
    const finished = await findCard('Finished test')
    expect(finished.textContent).toMatch(/^Give result:/)
    // Finished work is not waiting.
    expect(within(finished.closest('li') as HTMLElement).getByText('Finished')).toBeTruthy()
    expect((finished.closest('li') as HTMLElement).textContent).not.toMatch(/Waiting|Just in/)
    unmount()

    renderDept(<Results />, { route: RESULTS })
    const results = await screen.findByRole('list', { name: 'Released results' })
    expect(within(results).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([`${RESULTS}/w-done`])
  })

  it('on a work list without stage facts, a received sample says Continue, not Start test', async () => {
    // hid-system 34d69557 GET /lab/work-items sends no executionStatuses, resultStatuses or openWork.
    api.labWorkItems.mockResolvedValue({ items: [received()] })
    renderPage()
    const card = await findCard('Haemoglobin')
    expect(card.textContent).toMatch(/^Continue:/)
    expect(card.textContent).not.toMatch(/^Start test/)
  })

  it('a received sample with executionStatuses: [] still says Start test', async () => {
    api.labWorkItems.mockResolvedValue({ items: [listed({ executionStatuses: [] })] })
    renderPage()
    expect((await findCard('Haemoglobin')).textContent).toMatch(/^Start test:/)
  })

  it('Results does not say "No results released yet" when the list cannot tell', async () => {
    api.labWorkItems.mockResolvedValue({ items: [received()] })
    const { unmount } = renderDept(<Results />, { route: RESULTS })
    expect(await screen.findByText('Results aren’t listed here yet')).toBeTruthy()
    expect(screen.getByText('Open a request from the Work list to see its result and give it to the patient.')).toBeTruthy()
    expect(screen.queryByText('No results released yet')).toBeNull()
    unmount()
    // Where the list does say it, and nothing is done yet: none is released.
    api.labWorkItems.mockResolvedValue({ items: [listed({ openWork: true })] })
    renderDept(<Results />, { route: RESULTS })
    expect(await screen.findByText('No results released yet')).toBeTruthy()
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(2))
  })

  it('a list that sends only its tests’ statuses can tell, so Results says plainly none is released', async () => {
    api.labWorkItems.mockResolvedValue({ items: [listed({ executionStatuses: ['completed'] })] })
    renderDept(<Results />, { route: RESULTS })
    expect(await screen.findByText('No results released yet')).toBeTruthy()
    expect(screen.queryByText('Results aren’t listed here yet')).toBeNull()
  })
})

describe('lab launch: sample custody', () => {
  /** A request whose one sample is `status`, registered: the list's item and Lab's accession. */
  const sampled = (status: string, overrides: Partial<LabWorkItem> = {}) => workItem({ accessionId: 'accession-1',
    accessionNumber: 'ACC-2026-000123', specimenStatuses: [status], ...overrides })

  it('a rejected sample says to ask the doctor for a new request, and its card says See rejected sample', async () => {
    as(CUSTODY)
    api.labWorkItems.mockResolvedValue({ items: [sampled('rejected')] })
    api.labAccession.mockResolvedValue(accession([specimen('rejected')]))
    renderPage()
    expect((await findCard('Haemoglobin')).textContent).toMatch(/^See rejected sample:/)
    await openRecord()
    expect(await within(stageCard()).findByText('The sample was rejected. Ask the doctor who asked for the test to send a new request, so a new sample can be taken.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Make a new request/)
  })

  it('on an order from another facility, a rejected sample says to use “We can’t complete this order” below', async () => {
    vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1')
    await openAccession([...CUSTODY, ...RECEIVE], accession([specimen('rejected')]), answer([routed({ accessionId: 'accession-1',
      accessionNumber: 'ACC-2026-000123', specimenStatuses: ['rejected'] })], { cannotComplete: true }))
    expect(within(stageCard()).getByText('The sample was rejected. Use “We can’t complete this order” below, or call the ordering facility.')).toBeTruthy()
    const ending = await screen.findByRole('button', { name: `${CC}: Haemoglobin, Ref 9C1B2D3E` })
    expect(stageCard().compareDocumentPosition(ending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Make a new request/)
  })

  it('asks to check who the person is when Lab sends no name', async () => {
    await openAccession(CUSTODY, accession([specimen('required')]), sampled('required'))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    const sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(within(sheet).getByText('Health ID didn’t send this person’s name. Before you take the sample, confirm who they are with the doctor or nurse who asked for the test.')).toBeTruthy()
    expect(sheet.textContent).not.toMatch(/Check the name with the person/)
  })

  it('still asks to check the name when Lab sends it', async () => {
    await openAccession(CUSTODY, accession([specimen('required')]), sampled('required', { patient: PERSON }))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    const sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(within(sheet).getByText('Check the name with the person before you take it.')).toBeTruthy()
    expect(sheet.textContent).not.toMatch(/didn’t send this person’s name/)
  })

  it('rejects a collected sample with its own reason, never its arrival note', async () => {
    const collected = specimen('collected')
    await openAccession(CUSTODY, accession([collected]), sampled('collected'))
    api.transitionSpecimen.mockResolvedValue(specimen('rejected', { version: 3 }))
    fireEvent.change(within(stageCard()).getByRole('textbox', { name: /^Notes or condition/ }), { target: { value: 'Good' } })
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Reject specimen' }))
    // Rejecting, the step's own note is gone: only the reason is asked for.
    expect(within(stageCard()).queryByRole('textbox', { name: /^Notes or condition/ })).toBeNull()
    fireEvent.change(within(stageCard()).getByRole('textbox', { name: 'Rejection reason' }), { target: { value: 'Clotted' } })
    fireEvent.click(within(stageCard()).getAllByRole('button', { name: 'Reject specimen' }).at(-1)!)
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', collected, 'reject', 'Clotted'))
  })

  it('says Collect sample while one sample is rejected and another is still to take', async () => {
    as(CUSTODY)
    api.labWorkItems.mockResolvedValue({ items: [sampled('rejected', { specimenStatuses: ['rejected', 'required'] })] })
    renderPage()
    expect((await findCard('Haemoglobin')).textContent).toMatch(/^Collect sample:/)
  })

  it('checks a walk-in, named at the counter, by name', async () => {
    const walkIn = { name: 'Ada Example (fictional)', ageYears: 34, sex: 'female', phone: '08031234567' }
    await openAccession(CUSTODY, accession([specimen('required')]), sampled('required', { walkIn } as unknown as Partial<LabWorkItem>))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    const sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(within(sheet).getByText('Check the name with the person before you take it.')).toBeTruthy()
    expect(sheet.textContent).not.toMatch(/didn’t send this person’s name/)
  })

  it('names the tube', async () => {
    await openAccession(CUSTODY, accession([specimen('required')]), sampled('required'))
    // The number is one span within the label line, so the line is matched as a whole.
    expect(within(stageCard()).getByText((_, element) => element?.tagName === 'SPAN' && element.textContent === 'Tube SPC-000123')).toBeTruthy()
    // Its step keeps its name: the sample's type, then its number.
    expect(within(stageCard()).getByRole('group', { name: 'Venous blood, SPC-000123' })).toBeTruthy()
  })
})

describe('lab launch: results (warn before saving, reasons Lab keeps, correct before release, never give out a value being corrected)', () => {
  /** Opens a request whose one sample is received, as Laboratory.test.tsx's openReceived, and returns its stage card. */
  async function openReceived(permissions: string[] = PROCESSING) {
    await openAccession(permissions, accession([specimen('received')]), received())
    if (permissions.includes('lab.execution.read')) await waitFor(() => expect(api.labExecutions).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'specimen-1'))
    return stageCard()
  }

  it('refuses a correction reason shorter than Lab keeps (3 characters), at its field, and sends nothing', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: publishedResult() })] })
    const card = await openReceived([...PROCESSING, 'lab.result.revise-released'])
    fireEvent.click(within(card).getByRole('button', { name: 'Correct: Hemoglobin' }))
    const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
    const reason = within(form).getByRole('textbox', { name: 'Reason' })
    fireEvent.change(reason, { target: { value: 'no' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record new revision' }))
    expect(await refusalOf(reason)).toBe('Write at least 3 characters.')
    expect(document.activeElement).toBe(reason)
    expect(screen.queryByRole('dialog', { name: 'Record new revision' })).toBeNull()
    expect(api.correctLabResult).not.toHaveBeenCalled()
  })

  it('keeps a correction reason of exactly 3 characters, counted without spaces', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: publishedResult() })] })
    const card = await openReceived([...PROCESSING, 'lab.result.revise-released'])
    fireEvent.click(await within(card).findByRole('button', { name: 'Correct: Hemoglobin' }))
    const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: '11.7' } })
    const reason = within(form).getByRole('textbox', { name: 'Reason' })
    fireEvent.change(reason, { target: { value: ' ab ' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record new revision' }))
    expect(await refusalOf(reason)).toBe('Write at least 3 characters.')
    fireEvent.change(reason, { target: { value: 'Dup' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record new revision' }))
    expect(await screen.findByRole('dialog', { name: 'Record new revision' })).toBeTruthy()
  })

  it('corrects a result still waiting to be checked, as a new version, instead of checking a wrong one', async () => {
    const result = draftResult()
    const done = execution({ result })
    api.labExecutions.mockResolvedValue({ items: [done] })
    api.correctLabResult.mockResolvedValue(draftResult({ currentVersion: 2 }))
    const card = await openReceived()
    expect(document.getElementById('lab-stage-title')?.textContent).toBe('Check & release')
    fireEvent.click(within(card).getByRole('button', { name: 'Correct: Hemoglobin' }))
    const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: '11.7' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Typed 7.1 for 11.7' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record new revision' }))
    await answerSheet('Record new revision', 'Record new revision')
    expect(await screen.findByText('A new result revision was recorded, not yet verified.')).toBeTruthy()
    expect(api.correctLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, done, result,
      { resultType: 'numeric', numericValue: 11.7, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low' }, 'Typed 7.1 for 11.7', 'correction')
    expect(api.verifyLabResult).not.toHaveBeenCalled()
    expect(api.releaseLabResult).not.toHaveBeenCalled()
  })

  it('says a correction waiting to be checked replaces a released result, which the clinician still sees until then', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: correctionOfReleased() })] })
    const card = await openReceived()
    expect(within(card).getByText('11.7')).toBeTruthy()
    const warning = within(card).getByText(/^This corrects a result that was already released\./)
    expect(warning.textContent?.replace(/\s+/g, ' '))
      .toBe('This corrects a result that was already released. Until this one is released, the clinician still sees the earlier result.')
    // Said above the check it is about, inside the stage card.
    const check = within(card).getByRole('button', { name: /^(Check & release|Verify result version)$/ })
    expect(warning.compareDocumentPosition(check) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('says nothing of a correction on a first result waiting to be checked', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    const card = await openReceived()
    expect(within(card).getByRole('button', { name: /^(Check & release|Verify result version)$/ })).toBeTruthy()
    expect(card.textContent).not.toMatch(/already released/)
  })

  describe('giving a result out (laboratory/results)', () => {
    async function openResult(result: LabResult) {
      as([...PROCESSING, 'lab.result.share'])
      api.labWorkItems.mockResolvedValue({ items: [received()] })
      api.labAccession.mockResolvedValue(accession([specimen('received')]))
      api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
      renderDept(<Results />, { route: `${RESULTS}/work-item-1` })
      await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })
      await waitFor(() => expect(api.labExecutions).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'specimen-1'))
    }

    it('prints a released result with nothing waiting', async () => {
      await openResult(publishedResult())
      expect(await screen.findByRole('button', { name: 'Print' })).toBeTruthy()
      expect(screen.queryByText('A correction is waiting to be checked')).toBeNull()
    })

    it('shows and prints a text result typed one value per line, one line per break, and a number as before', async () => {
      const counted = 'Haemoglobin 12.1 g/dL\nWBC 6.2 x10^9/L'
      const released = { verificationStatus: 'verified' as const, releaseStatus: 'released' as const, releasedAt: '2026-10-09T12:00:00.000Z' }
      as([...PROCESSING, 'lab.result.share'])
      api.labWorkItems.mockResolvedValue({ items: [received()] })
      api.labAccession.mockResolvedValue(accession([specimen('received')]))
      api.labExecutions.mockResolvedValue({ items: [
        execution({ result: draftResult({ status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1, revisions: [
          revision({ ...released, resultType: 'text', numericValue: null, textValue: counted, unit: null, referenceRange: null, abnormalFlag: 'normal' })] }) }),
        execution({ id: 'execution-2', test: { codeSystem: 'LOINC', code: '6690-2', name: 'White cell count' },
          result: draftResult({ id: 'result-2', executionId: 'execution-2', status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1,
            revisions: [revision({ ...released, numericValue: 6.2, unit: 'x10^9/L', referenceRange: '4.0-11.0', abnormalFlag: 'normal' })] }) }),
      ] })
      const printing = vi.spyOn(window, 'print').mockImplementation(() => {})
      renderDept(<Results />, { route: `${RESULTS}/work-item-1` })
      await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })
      const textOf = () => screen.getAllByText(text => text === counted, { normalizer: text => text })
      const [shown] = await waitFor(() => { const found = textOf(); expect(found).toHaveLength(1); return found })
      expect(shown!.className).toMatch(/\bwhitespace-pre-line\b/)
      expect(screen.getByText('6.2').className).not.toMatch(/whitespace-pre/)
      fireEvent.click(screen.getByRole('button', { name: 'Print' }))
      const slip = await waitFor(() => { const found = document.querySelector('[data-lab-print="slip"]'); expect(found).not.toBeNull(); return found as HTMLElement })
      const printed = within(slip).getByText(text => text === counted, { normalizer: text => text })
      expect(printed.tagName).toBe('TD')
      expect(printed.className).toMatch(/\bwhitespace-pre-line\b/)
      expect(within(slip).getByText('6.2 x10^9/L').className).not.toMatch(/whitespace-pre/)
      printing.mockRestore()
    })

    it('says when the browser didn’t print it', async () => {
      const printing = vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('refused') })
      await openResult(publishedResult())
      fireEvent.click(await screen.findByRole('button', { name: 'Print' }))
      expect(await screen.findByText('Not printed. Print it again.')).toBeTruthy()
      expect(document.querySelector('[data-lab-print="slip"]')).toBeNull()
      printing.mockRestore()
    })

    it('says of a corrected result, on the page and on its paper, when the one it replaces was released', async () => {
      const printing = vi.spyOn(window, 'print').mockImplementation(() => {})
      const released = { verificationStatus: 'verified' as const, releaseStatus: 'released' as const }
      await openResult(draftResult({ status: 'released', verificationStatus: 'verified', currentVersion: 3, currentReleasedVersion: 3, revisions: [
        revision({ version: 1, ...released, releasedAt: '2026-10-09T12:00:00.000Z' }), revision({ version: 2, releasedAt: null }),
        revision({ version: 3, ...released, numericValue: 11.7, releasedAt: '2026-10-10T08:30:00.000Z' })] }))
      const words = 'Corrected result: replaces the one released on 9 Oct 2026, 13:00.'
      expect(await screen.findByText(words)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Print' }))
      await waitFor(() => expect(printing).toHaveBeenCalledTimes(1))
      // Under its result, over the whole width of the paper.
      const rows = [...document.querySelectorAll('[data-lab-print="slip"] tbody tr')]
      expect(rows.map(row => [...row.children].map(cell => cell.textContent))).toEqual([['Hemoglobin', '11.7 g/dL', '12.0-15.5', 'Low'], [words]])
      expect(rows[1]!.firstElementChild!.getAttribute('colspan')).toBe('4')
      printing.mockRestore()
    })

    describe('printed from a page left open', () => {
      const print = async () => {
        const printing = vi.spyOn(window, 'print').mockImplementation(() => {})
        await openResult(publishedResult())
        const button = await screen.findByRole('button', { name: 'Print' })
        return { printing, press: () => fireEvent.click(button) }
      }

      it('reads the result again, and prints nothing while a correction is waiting: the page then says so', async () => {
        const { printing, press } = await print()
        api.labExecutions.mockResolvedValue({ items: [execution({ result: correctionOfReleased() })] })
        press()
        expect(await screen.findByText('A correction is waiting to be checked')).toBeTruthy()
        expect(screen.getByText(/have changed since you opened them, so they were not printed/)).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
        expect(printing).not.toHaveBeenCalled()
      })

      it('shows a corrected value first, and prints it at the next press', async () => {
        const { printing, press } = await print()
        const released = { verificationStatus: 'verified' as const, releaseStatus: 'released' as const, releasedAt: '2026-10-09T14:00:00.000Z' }
        api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult({ status: 'released', verificationStatus: 'verified', currentVersion: 2,
          currentReleasedVersion: 2, revisions: [revision({ version: 2, numericValue: 11.7, ...released })] }) })] })
        press()
        expect(await screen.findByText('11.7')).toBeTruthy()
        expect(printing).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'Print' }))
        await waitFor(() => expect(printing).toHaveBeenCalledTimes(1))
        expect(document.querySelector('[data-lab-print="slip"]')!.textContent).toContain('11.7 g/dL')
      })

      it('prints nothing when the result can’t be read again, and says so', async () => {
        const { printing, press } = await print()
        api.labExecutions.mockRejectedValue(problem(503, 'SERVICE_UNAVAILABLE', 'Unavailable'))
        press()
        expect(await screen.findByText(/could not be read again.*Nothing was printed/)).toBeTruthy()
        expect(printing).not.toHaveBeenCalled()
      })
    })

    it('warns and offers no Print while a correction of the released result waits to be checked', async () => {
      await openResult(correctionOfReleased())
      expect(await screen.findByText('A correction is waiting to be checked')).toBeTruthy()
      expect(screen.getByText(/^Hemoglobin: the result below is being corrected\./).textContent?.replace(/\s+/g, ' '))
        .toBe('Hemoglobin: the result below is being corrected. Don’t print or give it out until the correction is checked and released.')
      // The released value is still the one shown, but it is not given out.
      expect(screen.getByText('7.1')).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Give the result' })).toBeNull()
    })
  })
})

describe('lab launch: lists and pages in plain words (loading, empty, access, closed, cap)', () => {
  it('shows no stage counts while the work list could not be read', async () => {
    api.labWorkItems.mockRejectedValueOnce(problem(503, 'SERVICE_UNAVAILABLE', 'Unavailable'))
    renderPage()
    const alert = await screen.findByRole('alert')
    // A failed read says nothing of how much is waiting: no stage reads 0.
    expect(stageTabs()).toEqual([['Waiting for sample', 'true'], ['Testing', 'false'], ['Enter results', 'false'],
      ['Check & release', 'false'], ['Done', 'false']])
    expect(screen.queryByText('No one is waiting for a sample')).toBeNull()
    // Read again, the counts are said.
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await findCard('Haemoglobin')
    expect(stageTabs().map(([text]) => text)).toEqual(['Waiting for sample1', 'Testing0', 'Enter results0', 'Check & release0', 'Done0'])
  })

  it('offers New request only where the lab counter is open, as its page (labCounterOpen)', async () => {
    as([...WORK, 'lab.walk-in.create'], { id: REAL_LAB })
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    const { unmount } = renderPage()
    await findCard('Haemoglobin')
    expect(screen.queryByRole('link', { name: 'New request' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New request' })).toBeNull()
    unmount()
    // Billing answering at a real facility (release 1) opens the billing pages there, not the lab counter: walk-ins are
    // served by no release yet, so New request stays away, as its page does.
    learnBillingServed(REAL_LAB, true)
    const again = renderPage()
    await findCard('Haemoglobin')
    expect(screen.queryByRole('link', { name: 'New request' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New request' })).toBeNull()
    again.unmount()
    // At the demo laboratory, where it may answer, it stays.
    as([...WORK, 'lab.walk-in.create'])
    renderPage()
    await findCard('Haemoglobin')
    expect(screen.getByRole('link', { name: 'New request' }).getAttribute('href')).toBe('/provider/laboratory/new')
  })

  it.each([
    ['collect', 'No one is waiting for a sample'], ['testing', 'No samples being tested'], ['enter', 'No results to enter'],
    ['check', 'No results to check'], ['done', 'Finished requests aren’t listed here yet'],
  ])('says an empty %s stage in plain words, never "today"', async (stage, title) => {
    renderPage(`${WORK_LIST}?stage=${stage}`)
    expect(await screen.findByText(title)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/today|Nothing in /)
  })

  it('says Done can’t list finished requests while the list can’t tell, and where to find them', async () => {
    // hid-system 34d69557 sends no stage past the sample: a released request stays under Testing.
    api.labWorkItems.mockResolvedValue({ items: [received()] })
    const { unmount } = renderPage(`${WORK_LIST}?stage=done`)
    expect(await screen.findByText('Finished requests aren’t listed here yet')).toBeTruthy()
    expect(screen.getByText('For now a finished request still shows under Testing. Open it there to see its result.')).toBeTruthy()
    expect(screen.queryByText('Nothing finished yet')).toBeNull()
    unmount()
    // Once Lab says what is finished, an empty Done means nothing is.
    api.labWorkItems.mockResolvedValue({ items: [listed({ openWork: true })] })
    renderPage(`${WORK_LIST}?stage=done`)
    expect(await screen.findByText('Nothing finished yet')).toBeTruthy()
    expect(screen.queryByText(/still shows under Testing/)).toBeNull()
  })

  it('on a hospital, says a request shows once you have access to the patient, with Find the patient', async () => {
    as([...WORK, 'identity.patient.read'], { name: 'Riverside Teaching Hospital (fictional)', roles: ['lab_scientist'] })
    const { unmount } = renderPage()
    const note = (await screen.findByText(/^A doctor’s request shows here once you have access to that patient\./)).closest('div') as HTMLElement
    expect(note.textContent?.replace(/\s+/g, ' ')).toBe('A doctor’s request shows here once you have access to that patient. Find the patient, '
      + 'then ask them to approve your access in the Health ID app.')
    expect(within(note).getByRole('link', { name: 'Find the patient' }).getAttribute('href')).toBe('/provider/patients')
    unmount()
    // Only a role that may use an Access PIN (doctor, clinician, nurse) is sent to one.
    as([...WORK, 'identity.patient.read', 'identity.patient-access-pin.verify'], { name: 'Riverside Teaching Hospital (fictional)', roles: ['nurse'] })
    const pin = renderPage()
    const withPin = (await screen.findByText(/^A doctor’s request shows here once you have access to that patient\./)).closest('div') as HTMLElement
    expect(withPin.textContent?.replace(/\s+/g, ' ')).toBe('A doctor’s request shows here once you have access to that patient. Find the patient, '
      + 'then use their Access PIN or ask them in the Health ID app.')
    pin.unmount()
    // A laboratory of its own (signed itself up) gets no doctor's requests from its own facility: nothing is said.
    as([...WORK, 'identity.patient.read'], { selfService: { review: 'reviewed', organizationType: 'laboratory' } })
    renderPage()
    expect(await screen.findByText('No one is waiting for a sample')).toBeTruthy()
    expect(screen.queryByText(/A doctor’s request shows here/)).toBeNull()
  })

  it('says nothing of access to a role that can’t find the patient', async () => {
    as(WORK, { name: 'Riverside Teaching Hospital (fictional)', roles: ['lab_scientist'] })
    renderPage()
    expect(await screen.findByText('No one is waiting for a sample')).toBeTruthy()
    expect(screen.queryByText(/A doctor’s request shows here/)).toBeNull()
  })

  it('a finished order that has since ended does not say nothing more can be done', async () => {
    as(PROCESSING)
    api.labWorkItems.mockResolvedValue(answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['received'],
      orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'order_changed' }) as LabWorkItem['orderRoute'] })]))
    api.labAccession.mockResolvedValue(accession([specimen('received')]))
    api.labExecutions.mockResolvedValue({ items: [execution({ result: publishedResult() })] })
    renderPage()
    await openRecord()
    await waitFor(() => expect(document.getElementById('lab-stage-title')?.textContent).toBe('Done'))
    expect(await within(stageCard()).findByText('7.1')).toBeTruthy()
    expect(within(stageCard()).queryByText('Nothing more can be done on this order.')).toBeNull()
  })

  it('says nothing more can be done on a closed order from another facility', async () => {
    as(CUSTODY)
    api.labWorkItems.mockResolvedValue(answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['required'],
      orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'order_changed' }) as LabWorkItem['orderRoute'] })]))
    api.labAccession.mockResolvedValue(accession([specimen('required')]))
    renderPage()
    await openRecord()
    await waitFor(() => expect(api.labAccession).toHaveBeenCalled())
    expect(await within(stageCard()).findByText('Nothing more can be done on this order.')).toBeTruthy()
    expect(within(stageCard()).queryByRole('button', { name: /^(Collect|Reject) sample$/ })).toBeNull()
  })

  describe('an order from another facility that has ended', () => {
    /** A routed request with its sample at `statuses`, ended (as after "We can't complete this order", its reads kept). */
    const ended = (statuses: string[]) => answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: statuses,
      orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'receiving_unable', version: 4 }) as LabWorkItem['orderRoute'] })])

    it.each([
      ['a sample taken, not yet received', ['collected'], [specimen('collected')], []],
      ['a test still running', ['received'], [specimen('received')], [execution({ status: 'in_progress', completedAt: null, version: 1 })]],
      ['a finished test with no result', ['received'], [specimen('received')], [execution()]],
      ['a result to check', ['received'], [specimen('received')], [execution({ result: draftResult() })]],
      ['a correction to check', ['received'], [specimen('received')], [execution({ result: correctionOfReleased() })]],
    ])('with %s, offers no step and names no one who could still act', async (_, statuses, specimens, executions) => {
      as([...CUSTODY, ...PROCESSING, 'lab.result.revise-released'])
      api.labWorkItems.mockResolvedValue(ended(statuses))
      api.labAccession.mockResolvedValue(accession(specimens))
      api.labExecutions.mockResolvedValue({ items: executions })
      renderPage()
      await openRecord()
      await waitFor(() => expect(api.labAccession).toHaveBeenCalled())
      expect(await within(stageCard()).findByText('Nothing more can be done on this order.')).toBeTruthy()
      await waitFor(() => expect(within(stageCard()).queryByText('Loading…')).toBeNull())
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
      // Lab refuses every write on it (ORDER_ROUTE_CLOSED): no step blames the role, or waits for someone else.
      expect(stageCard().textContent).not.toMatch(/Your role can’t|Ask a colleague|Waiting for someone who can|is running/)
      // Only the sample's label can still be printed.
      expect(within(stageCard()).queryAllByRole('button').map(button => button.textContent)).toEqual(['Print label'])
      expect(within(stageCard()).queryByRole('form')).toBeNull()
    })

    it('shows a result waiting to be checked as never released, and a correction as not reaching the clinician', async () => {
      as([...CUSTODY, ...PROCESSING, 'lab.result.revise-released'])
      api.labWorkItems.mockResolvedValue(ended(['received']))
      api.labAccession.mockResolvedValue(accession([specimen('received')]))
      api.labExecutions.mockResolvedValue({ items: [execution({ result: correctionOfReleased() })] })
      renderPage()
      await openRecord()
      await waitFor(() => expect(document.getElementById('lab-stage-title')?.textContent).toBe('Check & release'))
      expect(await within(stageCard()).findByText('11.7')).toBeTruthy()
      expect(within(stageCard()).getByText('Never released.')).toBeTruthy()
      expect(within(stageCard()).getByText('This corrects a result that was already released. The clinician still sees the earlier result.')).toBeTruthy()
      expect(stageCard().textContent).not.toMatch(/Until this one is released/)
    })

    it('its card on the work list names no step and says it ended, not how long it waits', async () => {
      as([...CUSTODY, ...PROCESSING])
      api.labWorkItems.mockResolvedValue(ended(['collected']))
      renderPage()
      const button = await findCard('Haemoglobin')
      expect(button.textContent).toMatch(/^See what was recorded:/)
      const card = button.closest('li') as HTMLElement
      expect(within(card).getByText(/^Ended/)).toBeTruthy()
      expect(card.textContent).not.toMatch(/Waiting|Receive sample|Just in/)
    })

    it('its request says nothing of waiting', async () => {
      as([...CUSTODY, ...PROCESSING])
      api.labWorkItems.mockResolvedValue(ended(['received']))
      api.labAccession.mockResolvedValue(accession([specimen('received')]))
      api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
      renderPage()
      await openRecord()
      await waitFor(() => expect(document.getElementById('lab-stage-title')?.textContent).toBe('Check & release'))
      const record = screen.getByRole('heading', { level: 1, name: 'Haemoglobin' }).closest('[data-layout="column"]') as HTMLElement
      const request = screen.getByRole('heading', { level: 2, name: 'Request' }).closest('section') as HTMLElement
      expect(record.textContent).not.toMatch(/waiting \d|waiting just now/i)
      expect(within(request).queryByText('Waiting')).toBeNull()
    })

    it('a card of work still open keeps its step and its wait', async () => {
      as([...CUSTODY, ...PROCESSING])
      api.labWorkItems.mockResolvedValue(answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['collected'] })]))
      renderPage()
      const button = await findCard('Haemoglobin')
      expect(button.textContent).toMatch(/^Receive sample:/)
      expect((button.closest('li') as HTMLElement).textContent).toMatch(/Waiting \d/)
    })
  })

  it('shows no stage track while the results can’t be read', async () => {
    as(PROCESSING)
    api.labExecutions.mockRejectedValue(problem(403, 'LAB_EXECUTION_ACCESS_DENIED', 'Lab execution/result access is not authorized'))
    await openAccession(PROCESSING, accession([specimen('received')]), received())
    expect(await screen.findByText('You can’t see lab results for this patient right now. They stay hidden until your access is back.')).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Progress' })).toBeNull()
  })

  it('a finished request says nothing of waiting', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: publishedResult() })] })
    await openAccession(PROCESSING, accession([specimen('received')]), received())
    await waitFor(() => expect(document.getElementById('lab-stage-title')?.textContent).toBe('Done'))
    const record = screen.getByRole('heading', { level: 1, name: 'Haemoglobin' }).closest('[data-layout="column"]') as HTMLElement
    const request = screen.getByRole('heading', { level: 2, name: 'Request' }).closest('section') as HTMLElement
    expect(record.textContent).not.toMatch(/waiting \d|waiting just now/i)
    expect(within(request).queryByText('Waiting')).toBeNull()
    // The track still names every stage, each done.
    expect(within(screen.getByRole('list', { name: 'Progress' })).getAllByRole('listitem')).toHaveLength(5)
  })

  it('a request still in the lab says how long it has waited', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    await openAccession(PROCESSING, accession([specimen('received')]), received())
    await waitFor(() => expect(document.getElementById('lab-stage-title')?.textContent).toBe('Check & release'))
    const request = screen.getByRole('heading', { level: 2, name: 'Request' }).closest('section') as HTMLElement
    expect(within(request).getByText('Waiting')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Haemoglobin' }).closest('[data-layout="column"]')?.textContent).toMatch(/waiting \d/)
  })

  it('the lab’s result page claims nothing about the patient’s Health ID', async () => {
    as([...PROCESSING, 'lab.result.share'])
    api.labWorkItems.mockResolvedValue({ items: [received()] })
    api.labAccession.mockResolvedValue(accession([specimen('received')]))
    api.labExecutions.mockResolvedValue({ items: [execution({ result: publishedResult() })] })
    renderDept(<Results />, { route: `${RESULTS}/work-item-1` })
    await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })
    expect(await screen.findByText(/^Reference range 12\.0-15\.5/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/on their Health ID/)
  })
})

describe('lab launch: phone width', () => {
  it('never cuts off the patient’s name on the banner', () => {
    const name = 'Oluwaseyifunmi Adebanjo-Olatunde Chukwuemeka (fictional)'
    render(<PatientBanner name={name} hid="No Health ID · 47 y" sex="female" />)
    const shown = screen.getByText(name)
    // Wrapped, never cut with an ellipsis: on a phone the whole name is what the sample is checked against.
    expect(shown.className).not.toMatch(/\btruncate\b/)
    expect(shown.className).toMatch(/\bbreak-words\b/)
  })

  it('keeps every New request step’s buttons in place on a phone, and offers a Health ID in true words', async () => {
    as([...WORK, 'lab.walk-in.create'])
    commerceApi.catalogueItems = async () => ({ ok: true, data: { items: [{ id: 'cat-1', kind: 'lab_test', name: 'Full blood count',
      prescriptionOnly: false, prices: { cashKobo: 500000 }, active: true, version: 1 }] } })
    commerceApi.labWalkIn = async () => ({ ok: true, data: { workItemIds: ['w-new'], bill: { id: 'bill-1', number: 'B-000123', source: 'lab',
      status: 'paid', patient: null, lines: [], totalKobo: 500000, paidKobo: 500000, dueKobo: 0, payments: [], createdAt: '2026-11-03T09:00:00.000Z',
      version: 1 } } })
    renderDept(<NewRequest />, { route: '/provider/laboratory/new' })
    const sticky = () => [...document.querySelectorAll('[data-form-actions]')].filter(bar => /max-sm:sticky/.test(bar.className))
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Full blood count/ }))
    expect(sticky()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.change(await screen.findByLabelText(/^Full name/), { target: { value: 'Ada Example (fictional)' } })
    expect(screen.getByText('The laboratory calls this number about the result.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/SMS|send the result/)
    expect(sticky()).toEqual([])
    fireEvent.change(screen.getByLabelText(/^Age/), { target: { value: '34' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }))
    fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: '0803 123 4567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    const skip = await screen.findByRole('button', { name: 'Skip' })
    expect(sticky()).toEqual([])
    fireEvent.click(skip)
    const make = await screen.findByRole('button', { name: /^Make request/ })
    expect(sticky()).toEqual([])
    // Made, with no one here who may collect: Done, then the offer of a Health ID.
    await act(async () => { fireEvent.click(make) })
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }))
    expect(await screen.findByRole('heading', { name: 'Give them a Health ID' })).toBeTruthy()
    expect(screen.getByText('Optional. This request and its results are then kept with their Health ID record.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/show on their Health ID|at any facility/)
    expect(sticky()).toEqual([])
  })

  it('keeps an age as it was typed: “2,5” is never 25, and only whole years go on and are sent', async () => {
    as([...WORK, 'lab.walk-in.create'])
    commerceApi.catalogueItems = async () => ({ ok: true, data: { items: [{ id: 'cat-1', kind: 'lab_test', name: 'Full blood count',
      prescriptionOnly: false, prices: { cashKobo: 500000 }, active: true, version: 1 }] } })
    const sent = vi.fn(async (..._args: unknown[]) => ({ ok: false as const, code: 'NOT_TODAY', message: 'Not today' }))
    commerceApi.labWalkIn = sent
    renderDept(<NewRequest />, { route: '/provider/laboratory/new' })
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Full blood count/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.change(await screen.findByLabelText(/^Full name/), { target: { value: 'Ada Example (fictional)' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }))
    fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: '0803 123 4567' } })
    const age = screen.getByRole('textbox', { name: /^Age/ }) as HTMLInputElement
    expect(age.getAttribute('inputmode')).toBe('numeric')
    for (const typed of ['2,5', '1,2', ',5', '2.5', '3 4', '34 years', '1e1', '-1', '½', '131', '']) {
      fireEvent.change(age, { target: { value: typed } })
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
      expect(age.value, typed).toBe(typed)
      expect(screen.getByText('Type their age in years, like 34. Under one: 0.'), typed).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Skip' }), typed).toBeNull()
    }
    // Pasted, with a space before it and a mark after it that can't be seen.
    fireEvent.change(age, { target: { value: ' 34\u200e' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Make request/ }))
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1))
    expect(JSON.stringify(sent.mock.calls[0])).toContain('"ageYears":34')
  })

  it('takes, for each sample, when one used again was really taken, and prints that time on its label', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00.000Z') })
    as([...WORK, 'lab.walk-in.create', 'lab.accession.create', 'lab.specimen.collect'])
    const test = (id: string, name: string) => ({ id, kind: 'lab_test', name, packSize: 'Blood', prescriptionOnly: false, prices: { cashKobo: 500000 }, active: true, version: 1 })
    commerceApi.catalogueItems = async () => ({ ok: true, data: { items: [test('cat-1', 'Full blood count'), test('cat-2', 'Urea')] } })
    commerceApi.labWalkIn = async () => ({ ok: true, data: { workItemIds: ['w-1', 'w-2'], bill: { id: 'bill-1', number: 'B-000123', source: 'lab',
      status: 'paid', patient: null, lines: [], totalKobo: 1000000, paidKobo: 1000000, dueKobo: 0, payments: [], createdAt: '2026-11-03T09:00:00.000Z', version: 1 } } })
    api.createLabAccession.mockImplementation(async (_facility: string, workItemId: string) => ({ ...accession([specimen('required', { id: `specimen-${workItemId}`, specimenType: 'Blood' })]),
      id: `accession-${workItemId}`, accessionNumber: `ACC-${workItemId}`, workItemId }))
    api.transitionSpecimen.mockImplementation(async (_facility: string, _accession: string, from: LabSpecimen, _action: string, _notes: string, takenAt?: string) =>
      ({ ...from, status: 'collected', version: 3, collectedAt: takenAt ?? '2026-11-03T09:05:00.000Z' }))
    renderDept(<NewRequest />, { route: '/provider/laboratory/new' })
    fireEvent.click(await screen.findByRole('button', { name: /^Add: Full blood count/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Add: Urea/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.change(await screen.findByLabelText(/^Full name/), { target: { value: 'Ada Example (fictional)' } })
    fireEvent.change(screen.getByLabelText(/^Age/), { target: { value: '34' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Female' }))
    fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: '0803 123 4567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Make request/ })) })
    const taken = await screen.findByLabelText(/^When it was taken: Full blood count/)
    expect(screen.getByLabelText(/^When it was taken: Urea/)).toBeTruthy()
    fireEvent.change(taken, { target: { value: '0026-09-01T09:10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Collect samples' }))
    expect(screen.getByText('This is more than a year ago. Check the year.')).toBeTruthy()
    expect(document.activeElement).toBe(taken)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.change(taken, { target: { value: '2026-09-01T09:10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Collect samples' }))
    let sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(sheet.textContent).toContain('Full blood count (Blood): taken 1 Sep 2026, 09:10')
    expect(sheet.textContent).toContain('Use a sample taken earlier only if you are sure that it is this person’s.')
    // Lab finds the time typed for one of them wrong: its test is named, as another may be saved. It is registered by then.
    const wrongTime = new HidApiError(422, 'Not allowed', { code: 'SAMPLE_TIME_NOT_ALLOWED' })
    const say = (test: string) => `The time of the sample for ${test} can’t be right, so it wasn’t saved. Check the date you typed, and the date and time of this computer.`
    api.transitionSpecimen.mockRejectedValueOnce(wrongTime)
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Collect samples' })) })
    expect(screen.getByText(say('Full blood count')).closest('[role="alert"]')).toBeTruthy()
    expect(screen.getByText(/^Full blood count:/).textContent).toBe('Full blood count: Blood. The sample is not recorded as taken yet.')
    expect(screen.queryByLabelText(/^Sample for Full blood count/)).toBeNull()
    expect((screen.getByLabelText(/^When it was taken: Full blood count/) as HTMLInputElement).value).toBe('2026-09-01T09:10')
    // The first is saved now, and the second refused: only the second is typed, asked about and sent again.
    fireEvent.change(screen.getByLabelText(/^When it was taken: Urea/), { target: { value: '2026-09-02T09:10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Collect samples' }))
    sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    const save = api.transitionSpecimen.getMockImplementation()!
    api.transitionSpecimen.mockImplementationOnce(save).mockRejectedValueOnce(wrongTime)
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Collect samples' })) })
    expect(screen.getByText(say('Urea'))).toBeTruthy()
    expect(screen.getByText(/^Full blood count:/).textContent).toBe('Full blood count: Blood. Recorded as taken 1 Sep 2026, 09:10.')
    expect(screen.queryByLabelText(/^When it was taken: Full blood count/)).toBeNull()
    expect(screen.queryByLabelText(/^Why the test/)).toBeNull()
    api.transitionSpecimen.mockClear()
    fireEvent.change(screen.getByLabelText(/^When it was taken: Urea/), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Collect sample' }))
    sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(sheet.textContent).toContain('Collect the sample from Ada Example (fictional)?')
    expect(sheet.textContent).not.toContain('Full blood count')
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Collect sample' })) })
    expect(api.transitionSpecimen.mock.calls.map(call => [call[1], call[5]])).toEqual([['accession-w-2', undefined]])
    expect(api.createLabAccession).toHaveBeenCalledTimes(2)
    fireEvent.click(await screen.findByRole('button', { name: 'Print labels' }))
    expect([...document.querySelectorAll('[data-lab-label]')].map(label => label.lastElementChild!.textContent)).toEqual(['ACC-w-1 · 1 Sep 2026, 09:10', 'ACC-w-2 · 3 Nov 2026, 10:05'])
    act(() => { window.dispatchEvent(new Event('afterprint')) })
    vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('refused') })
    fireEvent.click(screen.getByRole('button', { name: 'Print labels' }))
    expect(screen.getByText('Not printed. Print it again.')).toBeTruthy()
  })

  it('keeps New request’s buttons in place on a phone, so they never cover the Total', async () => {
    as([...WORK, 'lab.walk-in.create'])
    renderDept(<NewRequest />, { route: '/provider/laboratory/new' })
    const continueButton = await screen.findByRole('button', { name: 'Continue' })
    expect(continueButton.closest('[data-form-actions]')?.className).not.toMatch(/max-sm:sticky/)
    expect([...document.querySelectorAll('[data-form-actions]')].filter(bar => /max-sm:sticky/.test(bar.className))).toEqual([])
    expect(screen.getByText('Total')).toBeTruthy()
  })
})

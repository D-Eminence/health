import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes, useLocation } from 'react-router-dom'
import { HidApiError } from '@hid/http'
import type { LabAccession, LabExecution, LabResult, LabResultRevision, LabSpecimen, LabWorkItem } from '../../../../staff/api'
import { forgetReceiving } from '../../../../staff/orderRoutes'
import { forgetCannotCompleteServed } from '../../../../cannotCompleteServed'
import { forgetLateCorrectionServed } from '../../../../lateCorrectionServed'
import { forgetWrongPatientServed } from '../../../../wrongPatientServed'
import { Laboratory } from '../../../../ehr-blue/departments/laboratory/Laboratory'
import { flagFromRange, noFlagBecause, parseRange } from '../../../../ehr-blue/departments/laboratory/labText'
import { NewRequest } from '../../../../ehr-blue/departments/laboratory/NewRequest'
import { Results } from '../../../../ehr-blue/departments/laboratory/Results'
import { CHANGED_FIRST, MOVED_ON, TYPED_BEFORE } from '../../../../ehr-blue/departments/laboratory/labText'
import { labPages, laboratoryPage } from '../../../../ehr-blue/departments/laboratory/page'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, type FakeFacility } from '../harness'
import { SAID_CHANGED, SAID_NOT_TURNED_ON, SAID_REFUSED, SAID_TOO_MANY, SAID_UNAVAILABLE } from '../../../said'

/**
 * The Laboratory's work list and requests as the owner rebuilt them (laboratory/work by stage tabs, a request at
 * laboratory/work/:id with the one step to do now, each save that names the patient confirmed first), over today's Lab
 * API. Every request, permission check and refusal path is today's Laboratory page's.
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
const MASKED = 'Patient (name not shown)'
const WORK = ['lab.work-item.read']
const ACCESSION = [...WORK, 'lab.accession.create', 'lab.accession.read']
const CUSTODY = [...ACCESSION, 'lab.specimen.collect', 'lab.specimen.receive', 'lab.specimen.reject']
const PROCESSING = [...ACCESSION, 'lab.execution.read', 'lab.execution.start', 'lab.execution.complete', 'lab.result.enter',
  'lab.result.correct', 'lab.result.verify', 'lab.result.release', 'lab.result.released.read']
const DENIED = 'You can’t see lab results for this patient right now. They stay hidden until your access is back.'
const CAP = 'This list can show only the 200 oldest accepted work items. Any item accepted after them is not shown and cannot be '
  + 'reached from this page: completing work or refreshing the list does not bring it into view. Contact your facility '
  + 'administrator about orders not listed here.'

const problem = (status: number, code: string, message: string) => new HidApiError(status, message, { code })

const workItem = (overrides: Partial<LabWorkItem> = {}): LabWorkItem => ({
  id: 'work-item-1', patientId: PATIENT, version: 1, status: 'accepted', testName: 'Haemoglobin',
  accessionId: null, accessionNumber: null, acceptedAt: '2026-10-09T08:00:00.000Z', ...overrides,
})
const accessioned = workItem({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['required'] })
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
const verifiedResult = () => draftResult({ status: 'verified_not_released', verificationStatus: 'verified',
  revisions: [revision({ verificationStatus: 'verified', releaseStatus: 'verified_not_released' })] })
const publishedResult = () => draftResult({ status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1,
  revisions: [revision({ verificationStatus: 'verified', releaseStatus: 'released', releasedAt: '2026-10-09T12:00:00.000Z' })] })
const execution = (overrides: Partial<LabExecution> = {}): LabExecution => ({
  id: 'execution-1', accessionId: 'accession-1', specimenId: 'specimen-1', requestedTestId: 'requested-test-1',
  test: { codeSystem: 'LOINC', code: '718-7', name: 'Hemoglobin' }, patientId: PATIENT, facilityId: DEMO_LABORATORY_ID,
  status: 'completed', method: 'Automated haematology analyser', startedAt: '2026-10-09T09:00:00.000Z',
  completedAt: '2026-10-09T09:30:00.000Z', version: 2, result: null, ...overrides,
})

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function as(permissions: string[], overrides: Partial<FakeFacility> = {}) {
  session.facility = fakeFacility(permissions, overrides)
}

/** The work list's address in the frame; a request opens below it. */
const WORK_LIST = '/provider/laboratory/work'

/** The router's address, shown for the test: where the page put the user. */
function Where() {
  return <output data-testid="where" hidden>{useLocation().pathname}{useLocation().search}</output>
}
const where = () => screen.getByTestId('where').textContent

function renderPage(route = WORK_LIST) {
  return renderDept(<><Laboratory /><Where /></>, { route })
}

/** A request's card button, named by its next action, then who and which tests. */
function cardButton(test: string) {
  return screen.getByRole('button', { name: new RegExp(`, ${test}$`) })
}
async function findCard(test: string) {
  return screen.findByRole('button', { name: new RegExp(`, ${test}$`) })
}

/** A card of the record, by its heading. */
function cardOf(heading: string | RegExp) {
  return screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement
}

/** The stage card's body: what to do now. */
function stageCard() {
  return document.getElementById('lab-stage-title')!.closest('section') as HTMLElement
}

/** Where an order from another facility came from, on the open request. */
const routedLines = () => document.querySelector('.hid-ehr-dept-laboratory-routed') as HTMLElement

/** The request's facts, by term. */
function requestFacts() {
  return Object.fromEntries([...cardOf('Request').querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling?.textContent]))
}

async function openRecord(test = 'Haemoglobin') {
  fireEvent.click(await findCard(test))
  await screen.findByRole('heading', { level: 1, name: test })
}

/** Renders the page as `permissions`, opens the accessioned work and waits for its record to be read. */
async function openAccession(permissions: string[], value: LabAccession, item: LabWorkItem = accessioned) {
  as(permissions)
  api.labWorkItems.mockResolvedValue({ items: [item] })
  api.labAccession.mockResolvedValue(value)
  renderPage()
  await openRecord()
  await waitFor(() => expect(api.labAccession).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1'))
  await waitFor(() => expect(within(stageCard()).queryByText('Loading…')).toBeNull())
}

/** What each alert in `scope` says. */
const alertsIn = (scope: HTMLElement) => within(scope).queryAllByRole('alert').map(alert => alert.textContent ?? '')

/** Presses a button as a pointer does: it takes focus first, which a confirm sheet gives back as it closes. */
function press(button: HTMLElement) {
  button.focus()
  fireEvent.click(button)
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

beforeEach(() => {
  for (const key of Object.keys(commerceApi)) delete commerceApi[key]
  vi.clearAllMocks()
  unprovided.clear()
  as(WORK)
  api.labWorkItems.mockResolvedValue({ items: [] })
  api.labExecutions.mockResolvedValue({ items: [] })
  routes.incoming.mockResolvedValue({ items: [], crossFacilityOrders: true, crossFacilityWork: true })
  forgetReceiving(); forgetCannotCompleteServed(); forgetLateCorrectionServed(); forgetWrongPatientServed()
})
afterEach(() => {
  vi.useRealTimers()
  // Nothing outside the provided staff API members was reached for, and nothing kept in the browser.
  expect([...unprovided]).toEqual([])
  expect(window.localStorage.length).toBe(0)
  expect(window.sessionStorage.length).toBe(0)
  vi.unstubAllEnvs()
  forgetReceiving(); forgetCannotCompleteServed(); forgetLateCorrectionServed(); forgetWrongPatientServed()
})

/** The Laboratory's refusal at its addresses, in the words of the Pharmacy's. */
const LAB_REFUSAL = 'Your role at this facility doesn’t include the lab’s work list and results. Ask your facility administrator.'
/** A permission's name, Identity's code or the old "membership needs … permission" words: none belongs on a screen. */
const PERMISSION_WORDS = /permission|membership|work-item|lab\.work-item\.read/i

describe('the page entries', () => {
  it('keeps the hospital’s Laboratory entry, refusing at its address in plain words that name no permission', () => {
    expect(laboratoryPage).toMatchObject({ path: 'laboratory', group: 'Diagnostics', label: 'Laboratory', permission: 'lab.work-item.read', status: 'partial' })
    renderDept(<>{laboratoryPage.refusal}</>)
    expect(screen.getByRole('heading', { level: 1, name: 'Laboratory unavailable' })).toBeTruthy()
    expect(screen.getByText(LAB_REFUSAL)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(PERMISSION_WORDS)
  })

  it.each(['laboratory/work/*', 'laboratory/results/*'])('refuses %s in the same plain words', path => {
    renderDept(<>{labPages.find(page => page.path === path)?.refusal}</>)
    expect(screen.getByRole('heading', { level: 1, name: 'Laboratory unavailable' })).toBeTruthy()
    expect(screen.getByText(LAB_REFUSAL)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(PERMISSION_WORDS)
  })

  /*
   * Who reads what (#104's rule, as the Pharmacy's refusal says it): the administrator of a facility that signed itself
   * up is never told to ask the facility administrator, which they are. Every facility here is fictional.
   */
  describe('by who reads it', () => {
    /** What a self-signed-up facility's administrator holds once Health ID support has checked it: no lab work. */
    const ADMINISTRATOR = ['organization.manage', 'workforce.manage', 'audit.read', 'identity.registration.read',
      'outreach.registration.read', 'outreach.campaign.read']
    /** What the same administrator holds while Health ID support checks the facility. */
    const AWAITING_REVIEW = ['workforce.manage', 'audit.read', 'outreach.registration.read', 'outreach.registration.write',
      'outreach.campaign.read', 'outreach.campaign.write']
    const ROLE_SENTENCE = 'Your role at this facility doesn’t include the lab’s work list and results.'
    beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1') })

    /** The refusal at a lab page's address, which every page refused here has. */
    function refusalOf(path: string) {
      const refusal = labPages.find(page => page.path === path)?.refusal
      if (!refusal) throw new Error(`No refusal at ${path}`)
      return refusal
    }

    /** The Laboratory's refusal as `permissions` reads it, at a facility that signed itself up when `selfService` says so. */
    function refusalAs(permissions: string[], selfService?: FakeFacility['selfService'], refusal = laboratoryPage.refusal) {
      as(permissions, selfService ? { selfService } : {})
      renderDept(<>{refusal}</>)
      expect(screen.getByRole('heading', { level: 1, name: 'Laboratory unavailable' })).toBeTruthy()
      expect(document.body.textContent).not.toMatch(PERMISSION_WORDS)
      return document.querySelector('.hid-ehr-state-message')?.textContent
    }

    it.each(['laboratory', 'hospital', 'clinic'])('the administrator of a checked %s: the role sentence and the step that is theirs, adding a laboratory scientist', organizationType => {
      expect(refusalAs(ADMINISTRATOR, { review: 'reviewed', organizationType })).toBe(`${ROLE_SENTENCE} Add a laboratory scientist on the Staff page.`)
      expect(document.body.textContent).not.toMatch(/Ask your facility administrator/)
    })

    it.each(['laboratory/work/*', 'laboratory/results/*'])('the same administrator at %s: the same step', path => {
      expect(refusalAs(ADMINISTRATOR, { review: 'reviewed', organizationType: 'laboratory' }, refusalOf(path)))
        .toBe(`${ROLE_SENTENCE} Add a laboratory scientist on the Staff page.`)
    })

    it.each([
      ['checked', 'pharmacy', 'reviewed', ADMINISTRATOR], ['checked', 'other', 'reviewed', ADMINISTRATOR],
      ['being checked', 'pharmacy', 'pending', AWAITING_REVIEW], ['being checked', 'other', 'pending', AWAITING_REVIEW],
    ])('the administrator of a %s %s facility, which will not get the Laboratory: the role sentence only', (_checked, organizationType, review, permissions) => {
      expect(refusalAs(permissions, { review, organizationType })).toBe(ROLE_SENTENCE)
      expect(document.body.textContent).not.toMatch(/Ask your facility administrator|Add a laboratory scientist|Laboratory opens/)
    })

    it.each(['laboratory', 'hospital', 'clinic'])('the administrator of a %s Health ID support is still checking: the Laboratory opens after the check', organizationType => {
      expect(refusalAs(AWAITING_REVIEW, { review: 'pending', organizationType })).toBe('Laboratory opens once Health ID support has checked your facility.')
    })

    it('anyone else at a checked laboratory: told to ask its administrator', () => {
      expect(refusalAs(['outreach.registration.read'], { review: 'reviewed', organizationType: 'laboratory' })).toBe(LAB_REFUSAL)
    })

    it('an administrator at a facility Health ID support manages: told to ask its administrator, as before', () => {
      expect(refusalAs(ADMINISTRATOR)).toBe(LAB_REFUSAL)
    })

    // Only Novu checks self-signed-up facilities (P4b), so on today's backend nobody is that facility's administrator.
    it.each(['', 'main-v1'])('the administrator of a checked laboratory on today’s backend (%j): told to ask its administrator, as before', contract => {
      vi.stubEnv('VITE_HID_BACKEND_CONTRACT', contract)
      expect(refusalAs(ADMINISTRATOR, { review: 'reviewed', organizationType: 'laboratory' })).toBe(LAB_REFUSAL)
    })
  })

  it('lists the lab’s pages in order, each with the permission it needs', () => {
    expect(labPages.filter(page => page.listed === undefined || page.tabOf === 'laboratory').map(page => [page.path, page.label, page.permission])).toEqual([
      ['laboratory/new', 'New request', 'lab.walk-in.create'],
      ['laboratory/work/*', 'Work list', 'lab.work-item.read'],
      ['laboratory/results/*', 'Results', 'lab.work-item.read'],
      ['laboratory/tests', 'Tests & prices', 'billing.catalogue.read'],
      ['laboratory/till', 'Till / End of day', 'billing.shift.own'],
      ['laboratory/settings', 'Payment setup', 'billing.settings.manage'],
    ])
  })

  it.each([
    ['/provider/laboratory', WORK_LIST],
    ['/provider/laboratory?work=work-item-1', `${WORK_LIST}/work-item-1`],
  ])('takes the old address %s to %s', (from, to) => {
    renderDept(<Routes><Route path="/provider/laboratory" element={laboratoryPage.element} /><Route path="*" element={<Where />} /></Routes>, { route: from })
    expect(where()).toBe(to)
  })
})

describe('access', () => {
  it('says the role cannot open the work list without the lab’s work, in plain words that name no permission, and reads nothing', () => {
    as(['lab.accession.read', 'lab.execution.read', 'lab.result.verify'])
    renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Work list' })).toBeTruthy()
    expect(screen.getByText('You can’t open the lab here')).toBeTruthy()
    expect(screen.getByText('Your role at this facility doesn’t include the lab’s work list and results. Ask your facility administrator.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/permission/i)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(api.labWorkItems).not.toHaveBeenCalled()
  })

  it('says New request is not in a role that takes no lab requests, in plain words that name no permission', () => {
    as(['lab.work-item.read'])
    renderDept(<NewRequest />, { route: '/provider/laboratory/new' })
    expect(screen.getByText('You can’t make lab requests here')).toBeTruthy()
    expect(screen.getByText('Your role at this facility doesn’t include taking lab requests. Ask your facility administrator.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/permission/i)
  })

  it('says the role cannot see Results without the lab’s work, in the same plain words, and reads nothing', () => {
    as(['lab.accession.read', 'lab.execution.read', 'lab.result.verify'])
    renderDept(<Results />, { route: '/provider/laboratory/results' })
    expect(screen.getByText('You can’t see lab results here')).toBeTruthy()
    expect(screen.getByText('Your role at this facility doesn’t include the lab’s work list and results. Ask your facility administrator.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/permission/i)
    expect(api.labWorkItems).not.toHaveBeenCalled()
  })

  it('reads nothing without a working facility, nor a request opened by its address', () => {
    session.facility = undefined
    renderPage(`${WORK_LIST}/work-item-1`)
    expect(screen.getByText('You can’t open the lab here')).toBeTruthy()
    expect(api.labWorkItems).not.toHaveBeenCalled()
    expect(api.labAccession).not.toHaveBeenCalled()
  })
})

describe('the work list', () => {
  it('says it is loading while the work list is read, with Refresh busy but focusable', async () => {
    const pending = deferred<{ items: LabWorkItem[] }>()
    api.labWorkItems.mockReturnValue(pending.promise)
    renderPage()
    expect(screen.getByRole('status', { name: 'Loading the work list' })).toBeTruthy()
    const refresh = screen.getByRole('button', { name: 'Refresh' })
    expect(refresh.getAttribute('aria-disabled')).toBe('true')
    expect(refresh.getAttribute('aria-busy')).toBe('true')
    expect((refresh as HTMLButtonElement).disabled).toBe(false)
    // A press while it reads does nothing.
    fireEvent.click(refresh)
    expect(api.labWorkItems).toHaveBeenCalledTimes(1)
    expect(api.labWorkItems).toHaveBeenCalledWith(DEMO_LABORATORY_ID)
    await act(async () => { pending.resolve({ items: [workItem()] }) })
    expect(await findCard('Haemoglobin')).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Loading the work list' })).toBeNull()
    expect(refresh.getAttribute('aria-disabled')).toBeNull()
  })

  // New request is the lab's walk-in route, which no Health ID release serves yet: offered at the demo facilities only,
  // so a real lab's work list never leads to a page that says it is the demo's.
  it.each([
    ['a demo facility', DEMO_LABORATORY_ID, true],
    ['a real facility', 'a1000000-0000-4000-8000-00000000f001', false],
  ])('offers New request on the work list at %s only', async (_where, id, offered) => {
    as(['lab.work-item.read', 'lab.walk-in.create'], { id, name: 'Riverside Laboratory (fictional)' })
    renderPage()
    expect(await screen.findByText('No one is waiting for a sample')).toBeTruthy()
    expect(Boolean(screen.queryByRole('link', { name: 'New request' }))).toBe(offered)
  })

  it('says there is no lab work yet, and reads the list again from its Refresh', async () => {
    renderPage()
    expect(await screen.findByText('No one is waiting for a sample')).toBeTruthy()
    expect(screen.getByText('New requests show here.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    // Done is not only today's work, so its empty state does not say "today".
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Stage' })).getByRole('button', { name: /^Done/ }))
    expect(screen.getByText('Finished requests aren’t listed here yet')).toBeTruthy()
    expect(screen.queryByText(/today/i)).toBeNull()
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Stage' })).getByRole('button', { name: /^Waiting for sample/ }))
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await findCard('Haemoglobin')).toBeTruthy()
    expect(api.labWorkItems).toHaveBeenCalledTimes(2)
  })

  it('shows the refusal, not the empty state, and recovers from Try again', async () => {
    api.labWorkItems.mockRejectedValueOnce(problem(503, 'SERVICE_UNAVAILABLE', 'The service is temporarily unavailable. Please try again shortly.'))
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    renderPage()
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Couldn’t load the work list')).toBeTruthy()
    expect(within(alert).getByText(SAID_UNAVAILABLE)).toBeTruthy()
    expect(document.body.textContent).not.toContain('The service is temporarily unavailable')
    expect(screen.queryByText('No one is waiting for a sample')).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await findCard('Haemoglobin')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says the module is not in service when the gateway has no Lab route', async () => {
    api.labWorkItems.mockRejectedValue(problem(404, 'API_ROUTE_NOT_FOUND', 'Not found'))
    renderPage()
    expect((await screen.findByRole('alert')).textContent).toContain(SAID_NOT_TURNED_ON)
    expect(document.body.textContent).not.toContain('deployment')
  })

  it('shows each request as a card with its one next action, masked patients only', async () => {
    const other = 'b0000000-0000-4000-8000-00000071d3a8'
    api.labWorkItems.mockResolvedValue({ items: [workItem(), workItem({ id: 'work-item-2', patientId: other, testName: 'Serum ferritin',
      accessionId: 'accession-2', accessionNumber: 'ACC-2026-000124' }), workItem({ id: 'abcdef12-3456', testName: undefined })] })
    renderPage()
    const first = await findCard('Haemoglobin')
    expect(first.getAttribute('type')).toBe('button')
    // Not yet registered: the card names the step the request opens on. Serum ferritin is registered, so it is collected next.
    expect(first.textContent).toBe(`Register sample: ${MASKED}, Haemoglobin`)
    const card = first.closest('li')!
    expect(within(card).getByText(MASKED)).toBeTruthy()
    expect(within(card).getByText('Haemoglobin')).toBeTruthy()
    expect(within(card).getByText(/^Waiting /)).toBeTruthy()
    expect(cardButton('Serum ferritin').textContent).toBe('Collect sample: Patient (name not shown), Serum ferritin')
    expect(cardButton('Lab test')).toBeTruthy()
    expect(document.body.innerHTML).not.toContain(PATIENT)
    expect(document.body.innerHTML).not.toContain(other)
  })

  it('sorts urgent work first and marks it, then the longest waiting', async () => {
    api.labWorkItems.mockResolvedValue({ items: [workItem({ id: 'w-old', testName: 'Old', acceptedAt: '2026-10-09T07:00:00.000Z' }),
      workItem({ id: 'w-new', testName: 'New', acceptedAt: '2026-10-09T09:00:00.000Z' }),
      workItem({ id: 'w-urgent', testName: 'Urgent one', priority: 'urgent', acceptedAt: '2026-10-09T10:00:00.000Z' })] })
    renderPage()
    await findCard('Old')
    const list = screen.getByRole('list', { name: 'Waiting for sample' })
    expect(within(list).getAllByRole('listitem').map(item => within(item).getByRole('button').textContent?.split(', ').at(-1))).toEqual(['Urgent one', 'Old', 'New'])
    expect(within(cardButton('Urgent one').closest('li')!).getByText('Urgent')).toBeTruthy()
  })

  it('puts each request under its stage, opens on the first with work waiting, and keeps the stage in the address', async () => {
    api.labWorkItems.mockResolvedValue({ items: [workItem({ id: 'w-testing', testName: 'Received test', accessionId: 'accession-9', specimenStatuses: ['received'] }),
      workItem({ id: 'w-collected', testName: 'Collected test', accessionId: 'accession-8', specimenStatuses: ['collected'] })] })
    renderPage()
    await findCard('Received test')
    const stages = screen.getByRole('navigation', { name: 'Stage' })
    expect(within(stages).getAllByRole('button').map(stage => [stage.textContent, stage.getAttribute('aria-pressed')])).toEqual([
      ['Waiting for sample0', 'false'], ['Testing2', 'true'], ['Enter results0', 'false'], ['Check & release0', 'false'], ['Done0', 'false']])
    expect(cardButton('Collected test').textContent).toMatch(/^Receive sample:/)
    expect(cardButton('Received test').textContent).toMatch(/^Continue:/)
    fireEvent.click(within(stages).getByRole('button', { name: /^Waiting for sample/ }))
    expect(where()).toBe(`${WORK_LIST}?stage=collect`)
    expect(screen.getByText('No one is waiting for a sample')).toBeTruthy()
  })

  it('searches what is listed, and says when nothing matches', async () => {
    api.labWorkItems.mockResolvedValue({ items: [workItem(), workItem({ id: 'work-item-2', testName: 'Serum ferritin', accessionNumber: 'ACC-2026-000124' })] })
    renderPage()
    await findCard('Haemoglobin')
    const search = screen.getByRole('searchbox', { name: 'Search the work list' })
    expect(search.getAttribute('placeholder')).toBe('Name, phone, test or number')
    fireEvent.change(search, { target: { value: 'ferr' } })
    expect(screen.queryByRole('button', { name: /, Haemoglobin$/ })).toBeNull()
    expect(cardButton('Serum ferritin')).toBeTruthy()
    fireEvent.change(search, { target: { value: '000124' } })
    expect(cardButton('Serum ferritin')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'urea' } })
    expect(screen.getByText('Nothing matches')).toBeTruthy()
    expect(screen.getByText('Check the spelling, or try another stage.')).toBeTruthy()
    expect(api.labWorkItems).toHaveBeenCalledTimes(1)
  })

  it('says when the backend cut the list short at 200, and nothing of the kind below it', async () => {
    api.labWorkItems.mockResolvedValue({ items: Array.from({ length: 200 }, (_, index) => workItem({ id: `work-${index}` })) })
    const { unmount } = renderPage()
    expect(await screen.findByText(CAP)).toBeTruthy()
    unmount()
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    renderPage()
    await findCard('Haemoglobin')
    expect(screen.queryByText(CAP)).toBeNull()
  })
})

describe('the request', () => {
  it('opens at its own address with one heading, focus on it, and goes back to the list with focus on its card', async () => {
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    renderPage()
    await openRecord()
    expect(screen.getAllByRole('heading', { level: 1 }).map(heading => heading.textContent)).toEqual(['Haemoglobin'])
    await waitFor(() => expect(document.activeElement?.id).toBe('lab-record-title'))
    // Only the work item's id is in the address, never anything about the patient.
    expect(where()).toBe(`${WORK_LIST}/work-item-1`)
    // This laboratory's own work, sent without its patient: nothing was left unsent by another facility.
    const banner = screen.getByRole('region', { name: `Patient: ${MASKED}` })
    expect(banner.textContent).toContain('Health ID not shown')
    expect(banner.textContent).not.toContain('Health ID not sent')
    const progress = screen.getByRole('list', { name: 'Progress' })
    expect(within(progress).getAllByRole('listitem').find(step => step.getAttribute('aria-current') === 'step')?.textContent).toBe('Waiting for sample, now')
    fireEvent.click(screen.getByRole('link', { name: 'Back to the work list' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Work list' })).toBeTruthy()
    expect(where()).toBe(`${WORK_LIST}?stage=collect`)
    await waitFor(() => expect(document.activeElement).toBe(cardButton('Haemoglobin')))
  })

  it('opens straight from its address, as a shared link or a refresh would', async () => {
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    renderPage(`${WORK_LIST}/work-item-1`)
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
  })

  it('goes back to the list when its address names work the list doesn’t hold', async () => {
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    renderPage(`${WORK_LIST}/work-item-9`)
    await waitFor(() => expect(where()).toBe(WORK_LIST))
    expect(screen.getByRole('heading', { level: 1, name: 'Work list' })).toBeTruthy()
  })

  it('shows what is known of the request, and nothing to do to a member who may only read', async () => {
    api.labWorkItems.mockResolvedValue({ items: [workItem({ priority: 'routine' })] })
    renderPage()
    await openRecord()
    expect(Object.keys(requestFacts())).toEqual(['Test', 'Priority', 'Waiting'])
    expect(requestFacts()).toMatchObject({ Test: 'Haemoglobin', Priority: 'Routine' })
    expect(within(stageCard()).getByText('Your role can’t register samples. Ask a colleague who can.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^(Register|Collect) sample$/ })).toBeNull()
  })
})

/** A permission's name or code: none belongs on a screen (the owner's rule). */
const PERMISSION_NAMES = /permission|lab\.|accession\.create|specimen\.(collect|reject|receive)/i

describe('registering the sample (the accession), with lab.accession.create alone', () => {
  async function openRegister(permissions = ACCESSION) {
    as(permissions)
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    renderPage()
    await openRecord()
    return stageCard()
  }
  const sampleBox = () => screen.getByRole('textbox', { name: 'Specimen type' })
  const reasonBox = () => screen.getByRole('textbox', { name: 'Reason' })

  it('asks for the sample and why the test is done before anything is sent', async () => {
    const card = await openRegister()
    fireEvent.click(within(card).getByRole('button', { name: 'Create accession' }))
    expect(await refusalOf(sampleBox())).toBe('Enter a specimen type and clinical reason.')
    expect(document.activeElement).toBe(sampleBox())
    // Classic's one field, with its placeholder and no quick picks (parity 12).
    expect(screen.queryByRole('group', { name: 'Common samples' })).toBeNull()
    expect(sampleBox().getAttribute('placeholder')).toBe('Blood, urine, swab…')
    fireEvent.change(sampleBox(), { target: { value: 'Blood' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Create accession' }))
    expect(await refusalOf(reasonBox())).toBe('Enter a specimen type and clinical reason.')
    expect(document.activeElement).toBe(reasonBox())
    expect(api.createLabAccession).not.toHaveBeenCalled()
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
  })

  it('registers the sample without collecting it, reads it by its new id, says so, and moves focus to the label', async () => {
    const created = { ...accession([specimen('required', { id: 'specimen-7', specimenIdentifier: 'SPC-000777' })]), id: 'accession-7',
      accessionNumber: 'ACC-2026-000777' }
    api.createLabAccession.mockResolvedValue(created)
    api.labAccession.mockResolvedValue(created)
    const card = await openRegister()
    api.labWorkItems.mockResolvedValue({ items: [workItem({ accessionId: 'accession-7', accessionNumber: 'ACC-2026-000777', specimenStatuses: ['required'] })] })
    // Nothing is collected by this press, so it asks for no collection note.
    expect(within(card).queryByRole('textbox', { name: /^Notes or condition/ })).toBeNull()
    fireEvent.change(sampleBox(), { target: { value: ' Venous blood ' } })
    fireEvent.change(reasonBox(), { target: { value: ' Suspected anaemia ' } })
    press(within(card).getByRole('button', { name: 'Create accession' }))
    await waitFor(() => expect(api.labAccession).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-7'))
    expect(api.createLabAccession).toHaveBeenCalledTimes(1)
    expect(api.createLabAccession).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'work-item-1', 'Venous blood', 'Suspected anaemia')
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
    expect(await screen.findByText('Accession ACC-2026-000777 created.')).toBeTruthy()
    const label = await screen.findByRole('button', { name: 'Print label' })
    await waitFor(() => expect(document.activeElement).toBe(label))
    expect(document.getElementById('lab-stage-title')?.textContent).toBe('Waiting for sample')
    expect(requestFacts()['Sample number']).toBe('ACC-2026-000777')
    // Registered once: the step now holds the sample itself, which this role may not collect, and offers no second registration.
    expect(within(stageCard()).queryByRole('button', { name: 'Create accession' })).toBeNull()
    expect(within(stageCard()).getByText('Your role can’t collect samples. Ask a colleague who can.')).toBeTruthy()
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(2))
    expect(document.body.innerHTML).not.toContain(PATIENT)
  })

  it('says a refused registration in plain words, never the service’s, reads the list again, and collects nothing', async () => {
    api.createLabAccession.mockRejectedValue(problem(409, 'LAB_WORK_ITEM_NOT_ACCESSIONABLE', 'Lab work item is not accessionable at this facility'))
    const card = await openRegister()
    fireEvent.change(sampleBox(), { target: { value: 'Venous blood' } })
    fireEvent.change(reasonBox(), { target: { value: 'Suspected anaemia' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Create accession' }))
    await waitFor(() => expect(alertsIn(card)).toEqual(['Error: Accession could not be created.']))
    expect(card.textContent).not.toMatch(/accessionable|LAB_/)
    expect(document.body.textContent).not.toContain('Lab work item is not accessionable at this facility')
    // A conflict fails the same way when tried again, so the list is read again at once.
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(2))
    expect(alertsIn(stageCard())).toEqual(['Error: Accession could not be created.'])
    expect(api.labAccession).not.toHaveBeenCalled()
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
  })

  it('opens the sample a colleague registered meanwhile, once a refused registration reads the list again', async () => {
    api.createLabAccession.mockRejectedValue(problem(409, 'LAB_WORK_ITEM_NOT_ACCESSIONABLE', 'Lab work item is not accessionable at this facility'))
    api.labAccession.mockResolvedValue(accession([specimen('required')]))
    const card = await openRegister(CUSTODY)
    api.labWorkItems.mockResolvedValue({ items: [accessioned] })
    fireEvent.change(sampleBox(), { target: { value: 'Venous blood' } })
    fireEvent.change(reasonBox(), { target: { value: 'Suspected anaemia' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Create accession' }))
    expect(await within(stageCard()).findByRole('group', { name: 'Venous blood, SPC-000123' })).toBeTruthy()
    expect(within(stageCard()).queryByRole('button', { name: 'Create accession' })).toBeNull()
    expect(api.labAccession).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1')
    expect(api.createLabAccession).toHaveBeenCalledTimes(1)
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
  })

  it('keeps Register sample focusable while it runs, sends it once, and keeps focus there when it is refused', async () => {
    const pending = deferred<LabAccession>()
    api.createLabAccession.mockReturnValue(pending.promise)
    const card = await openRegister()
    fireEvent.change(sampleBox(), { target: { value: 'Venous blood' } })
    fireEvent.change(reasonBox(), { target: { value: 'Suspected anaemia' } })
    const register = within(card).getByRole('button', { name: 'Create accession' })
    press(register)
    await waitFor(() => expect(register.getAttribute('aria-busy')).toBe('true'))
    // Classic's busy words (Operations.tsx AccessionForm, parity 12).
    expect(register.textContent).toBe('Creating…')
    expect(register.getAttribute('aria-disabled')).toBe('true')
    expect((register as HTMLButtonElement).disabled).toBe(false)
    expect(document.activeElement).toBe(register)
    // A second press while it runs sends nothing more.
    press(register)
    expect(api.createLabAccession).toHaveBeenCalledTimes(1)
    await act(async () => { pending.reject(problem(503, 'SERVICE_UNAVAILABLE', 'Upstream lab-service timed out')) })
    // The words every page shares for Health ID being unavailable (plainErrorText), never the service's.
    await waitFor(() => expect(alertsIn(card)).toEqual([`Error: ${SAID_UNAVAILABLE}`]))
    expect(card.textContent).not.toMatch(/Upstream|SERVICE_/)
    expect(register.getAttribute('aria-disabled')).toBeNull()
    expect(register.textContent).toBe('Create accession')
    expect(document.activeElement).toBe(register)
    // Not a conflict: the list is not read again for it.
    expect(api.labWorkItems).toHaveBeenCalledTimes(1)
  })

  it('is its own press even for a role that may also collect: nothing is taken, then the sample has its own collect step', async () => {
    const created = { ...accession([specimen('required', { id: 'specimen-7', specimenIdentifier: 'SPC-000777' })]), id: 'accession-7',
      accessionNumber: 'ACC-2026-000777' }
    api.createLabAccession.mockResolvedValue(created)
    api.labAccession.mockResolvedValue(created)
    const card = await openRegister(CUSTODY)
    api.labWorkItems.mockResolvedValue({ items: [workItem({ accessionId: 'accession-7', accessionNumber: 'ACC-2026-000777', specimenStatuses: ['required'] })] })
    fireEvent.change(sampleBox(), { target: { value: 'Venous blood' } })
    fireEvent.change(reasonBox(), { target: { value: 'Suspected anaemia' } })
    press(within(card).getByRole('button', { name: 'Create accession' }))
    const sample = await within(stageCard()).findByRole('group', { name: 'Venous blood, SPC-000777' })
    // No patient check by registering, and nothing collected: that is the sample's own step, confirmed when it is taken.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.createLabAccession).toHaveBeenCalledTimes(1)
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
    expect(within(sample).getAllByRole('button').map(button => button.textContent)).toEqual(['Mark collected'])
    fireEvent.click(within(sample).getByRole('button', { name: 'Mark collected' }))
    const sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(sheet.textContent).toContain(`Collect the Haemoglobin sample (Venous blood) from ${MASKED}?`)
    await answerSheet('Collect the sample', 'Cancel')
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
  })

  it('is refused in plain words without lab.accession.create, even to a role that collects and rejects', async () => {
    const card = await openRegister([...WORK, 'lab.accession.read', 'lab.specimen.collect', 'lab.specimen.reject'])
    expect(within(card).getByText('Your role can’t register samples. Ask a colleague who can.')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /^(Register|Collect|Reject) sample$/ })).toBeNull()
    expect(card.textContent).not.toMatch(PERMISSION_NAMES)
  })
})

describe('the accession', () => {
  it('says it is loading, then shows its sample', async () => {
    const pending = deferred<LabAccession>()
    as(ACCESSION)
    api.labWorkItems.mockResolvedValue({ items: [accessioned] })
    api.labAccession.mockReturnValue(pending.promise)
    renderPage()
    await openRecord()
    expect(within(stageCard()).getByRole('status').textContent).toBe('Loading…')
    await act(async () => { pending.resolve(accession([specimen('required')])) })
    await waitFor(() => expect(within(stageCard()).queryByText('Loading…')).toBeNull())
    expect(requestFacts()['Sample number']).toBe('ACC-2026-000123')
  })

  it('shows a refusal, then recovers from Try again', async () => {
    as(CUSTODY)
    api.labWorkItems.mockResolvedValue({ items: [accessioned] })
    api.labAccession.mockRejectedValueOnce(problem(403, 'LAB_OPERATION_ACCESS_DENIED', 'Lab operation is not authorized'))
      .mockResolvedValue(accession([specimen('required')]))
    renderPage()
    await openRecord()
    const alert = (await screen.findByText('Couldn’t load this request')).closest('[role="alert"]') as HTMLElement
    expect(within(alert).getByText(SAID_REFUSED)).toBeTruthy()
    expect(document.body.textContent).not.toContain('Lab operation is not authorized')
    expect(screen.queryByRole('button', { name: 'Mark collected' })).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: 'Mark collected' })).toBeTruthy()
    expect(alertsIn(stageCard())).toEqual([])
  })

  it('is not read for a member without lab.accession.read', async () => {
    api.labWorkItems.mockResolvedValue({ items: [accessioned] })
    renderPage()
    await openRecord()
    expect(api.labAccession).not.toHaveBeenCalled()
  })
})

describe('sample custody', () => {
  /** A sample's own part of the step, named by its type and number. */
  const sampleGroup = (name: string) => within(stageCard()).getByRole('group', { name })

  it('collects a sample waiting on its accession, confirmed, reads the record again and says so', async () => {
    const required = specimen('required')
    await openAccession(CUSTODY, accession([required]))
    expect(within(stageCard()).getAllByRole('button').map(button => button.textContent)).toEqual(['Print label', 'Mark collected'])
    api.transitionSpecimen.mockResolvedValue(specimen('collected', { version: 3 }))
    api.labAccession.mockResolvedValue(accession([specimen('collected', { version: 3 })]))
    fireEvent.change(within(sampleGroup('Venous blood, SPC-000123')).getByRole('textbox', { name: /^Notes or condition/ }), { target: { value: 'Left arm' } })
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    const sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(within(sheet).getByRole('region', { name: `Patient: ${MASKED}` })).toBeTruthy()
    expect(within(sheet).getByText('Health ID didn’t send this person’s name. Before you take the sample, confirm who they are with the doctor or nurse who asked for the test.')).toBeTruthy()
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(api.labAccession).toHaveBeenCalledTimes(2))
    expect(api.createLabAccession).not.toHaveBeenCalled()
    expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', required, 'collect', 'Left arm')
    expect(await screen.findByText('Specimen marked collected.')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Mark received' })).toBeTruthy()
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(2))
  })

  it('records when a sample taken earlier was really taken, in Nigeria’s time, and refuses a time to come', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00.000Z') })
    const required = specimen('required')
    await openAccession(CUSTODY, accession([required]))
    const taken = screen.getByLabelText(/^When it was taken/)
    fireEvent.change(taken, { target: { value: '2999-01-01T09:00' } })
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    expect(screen.getByText('This time is still to come. Enter when the sample was taken. If it is right, check the date and time of this computer.')).toBeTruthy()
    expect(document.activeElement).toBe(taken)
    expect(screen.queryByRole('dialog')).toBeNull()
    // A year of five digits is no time, and a half-filled field reads as empty: neither may go as the time of the press.
    fireEvent.change(taken, { target: { value: '20261-01-01T09:00' } })
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.change(taken, { target: { value: '' } })
    const half = vi.spyOn(taken as HTMLInputElement, 'validity', 'get').mockReturnValue({ badInput: true } as ValidityState)
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    expect(screen.getByText('Enter the date and the time, or clear both.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    half.mockRestore()
    fireEvent.change(taken, { target: { value: '2026-09-01T09:10' } })
    api.transitionSpecimen.mockResolvedValue(specimen('collected', { version: 3 }))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    const sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(sheet.textContent).toContain('taken 1 Sep 2026, 09:10')
    // The name isn't shown here, which matters more for a sample that already lies in the lab.
    expect(within(sheet).getByText('Health ID didn’t send this person’s name. Before you use the sample, confirm who they are with the doctor or nurse who asked for the test. '
      + 'Use it only if you are sure that it is this person’s.')).toBeTruthy()
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', required, 'collect', '', '2026-09-01T08:10:00.000Z'))
  })

  it('asks whether the date is right from seven days back, and stops nobody', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00.000Z') })
    const required = specimen('required')
    await openAccession(CUSTODY, accession([required]))
    const taken = screen.getByLabelText(/^When it was taken/)
    for (const [value, days] of [['2026-12-23T10:01', null], ['2026-12-23T10:00', 7], ['2026-12-18T09:00', 12], ['2025-12-29T09:10', null], ['0026-09-01T09:10', null], ['', null], ['2026-11-30T10:00', 30]] as const) {
      fireEvent.change(taken, { target: { value } })
      const asked = screen.queryByText(/Is the date right\?$/)
      expect(asked?.textContent ?? null, value).toBe(days && `That is ${days} days ago. Is the date right?`)
      if (asked) expect(taken.getAttribute('aria-describedby')).toBe(asked.closest('p')!.id)
    }
    api.transitionSpecimen.mockResolvedValue(specimen('collected', { version: 3 }))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await screen.findByRole('dialog', { name: 'Collect the sample' })
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', required, 'collect', '', '2026-11-30T09:00:00.000Z'))
  })

  it('says what to check where Lab finds that the time typed can’t be right, and keeps it in its box', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00.000Z') })
    const required = specimen('required')
    await openAccession(CUSTODY, accession([required]))
    fireEvent.change(screen.getByLabelText(/^When it was taken/), { target: { value: '2026-12-29T09:10' } })
    api.transitionSpecimen.mockRejectedValueOnce(problem(422, 'SAMPLE_TIME_NOT_ALLOWED', 'A sample cannot be collected in the future.'))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    const said = await screen.findByText('The time of this sample can’t be right, so nothing was saved. Check the date you typed, and the date and time of this computer.')
    expect(said.closest('[role="alert"]')).toBeTruthy()
    expect((screen.getByLabelText(/^When it was taken/) as HTMLInputElement).value).toBe('2026-12-29T09:10')
    expect(within(stageCard()).getByRole('button', { name: 'Mark collected' })).toBeTruthy()
  })

  it('refuses a year typed with two digits, or the wrong one', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00.000Z') })
    await openAccession(CUSTODY, accession([specimen('required')]))
    const taken = screen.getByLabelText(/^When it was taken/)
    for (const value of ['0026-09-01T09:10', '2025-12-29T09:10']) {
      fireEvent.change(taken, { target: { value } })
      fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
      expect(screen.getByText('This is more than a year ago. Check the year.')).toBeTruthy()
      expect(document.activeElement).toBe(taken)
      expect(screen.queryByRole('dialog')).toBeNull()
    }
    expect([taken.getAttribute('min'), taken.getAttribute('max')]).toEqual(['2025-12-30T00:00', '2026-12-30T10:00'])
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
  })

  it('prints on the label when the sample was taken, and the time of printing only before that', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00.000Z') })
    await openAccession(CUSTODY, accession([specimen('collected', { collectedAt: '2026-09-01T08:10:00.000Z' }), specimen('required', { id: 'specimen-2', collectedAt: null })]))
    fireEvent.click(screen.getByRole('button', { name: 'Print labels' }))
    expect([...document.querySelectorAll('[data-lab-label]')].map(label => label.lastElementChild!.textContent))
      .toEqual(['ACC-2026-000123 · 1 Sep 2026, 09:10', 'ACC-2026-000123 · 30 Dec 2026, 10:00'])
  })

  it('says when the browser didn’t print a label', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('refused') })
    await openAccession(CUSTODY, accession([specimen('required')]))
    fireEvent.click(screen.getByRole('button', { name: 'Print label' }))
    expect(within(stageCard()).getByText('Not printed. Print it again.')).toBeTruthy()
    print.mockRestore()
  })

  it('sends nothing when the patient check is cancelled', async () => {
    await openAccession(CUSTODY, accession([specimen('required')]))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Cancel')
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
  })

  it('collects each waiting sample on its own, with its own note', async () => {
    const blood = specimen('required')
    const urine = specimen('required', { id: 'specimen-2', specimenIdentifier: 'SPC-000124', specimenType: 'Urine' })
    await openAccession(CUSTODY, accession([blood, urine]))
    const bloodNotes = within(sampleGroup('Venous blood, SPC-000123')).getByRole('textbox', { name: /^Notes or condition/ })
    const urineNotes = within(sampleGroup('Urine, SPC-000124')).getByRole('textbox', { name: /^Notes or condition/ })
    expect(bloodNotes.id).not.toBe(urineNotes.id)
    api.transitionSpecimen.mockResolvedValue({ ...urine, status: 'collected', version: 3 })
    fireEvent.change(bloodNotes, { target: { value: 'Left arm' } })
    fireEvent.change(urineNotes, { target: { value: ' Midstream ' } })
    fireEvent.click(within(sampleGroup('Urine, SPC-000124')).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledTimes(1))
    expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', urine, 'collect', 'Midstream')
    expect(await screen.findByText('Specimen marked collected.')).toBeTruthy()
  })

  it('keeps a sample still waiting beside one already collected, with its own collect (no reject until it is taken), naming it in the check', async () => {
    const urine = specimen('required', { id: 'specimen-2', specimenIdentifier: 'SPC-000124', specimenType: 'Urine' })
    await openAccession(CUSTODY, accession([specimen('collected'), urine]),
      workItem({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['collected', 'required'] }))
    expect(document.getElementById('lab-stage-title')?.textContent).toBe('Testing')
    expect(within(sampleGroup('Venous blood, SPC-000123')).getAllByRole('button').map(button => button.textContent)).toEqual(['Reject specimen', 'Mark received'])
    const waiting = sampleGroup('Urine, SPC-000124')
    expect(within(waiting).getAllByRole('button').map(button => button.textContent)).toEqual(['Mark collected'])
    api.transitionSpecimen.mockResolvedValue({ ...urine, status: 'collected', version: 3 })
    fireEvent.change(within(waiting).getByRole('textbox', { name: /^Notes or condition/ }), { target: { value: 'Midstream' } })
    fireEvent.click(within(waiting).getByRole('button', { name: 'Mark collected' }))
    const sheet = await screen.findByRole('dialog', { name: 'Collect the sample' })
    expect(sheet.textContent).toContain(`Collect the Haemoglobin sample (Urine) from ${MASKED}?`)
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', urine, 'collect', 'Midstream'))
    expect(api.transitionSpecimen).toHaveBeenCalledTimes(1)
  })

  it('is a form: Enter in its note or reason does what its main button does, and focus follows Reject sample and Cancel', async () => {
    // Only a sample already taken can be rejected (hid-system 0019:184-185), so the reject part is on the collected one.
    const urine = specimen('collected', { id: 'specimen-2', specimenIdentifier: 'SPC-000124', specimenType: 'Urine' })
    await openAccession(CUSTODY, accession([specimen('required'), urine]),
      workItem({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['required', 'collected'] }))
    fireEvent.submit(within(sampleGroup('Venous blood, SPC-000123')).getByRole('textbox', { name: /^Notes or condition/ }).closest('form')!)
    await answerSheet('Collect the sample', 'Cancel')
    const group = sampleGroup('Urine, SPC-000124')
    press(within(group).getByRole('button', { name: 'Reject specimen' }))
    const reason = within(group).getByRole('textbox', { name: 'Rejection reason' })
    await waitFor(() => expect(document.activeElement).toBe(reason))
    press(within(group).getByRole('button', { name: 'Cancel' }))
    const open = within(group).getByRole('button', { name: 'Reject specimen' })
    await waitFor(() => expect(document.activeElement).toBe(open))
    press(open)
    api.transitionSpecimen.mockResolvedValue(specimen('rejected', { version: 3 }))
    const again = within(group).getByRole('textbox', { name: 'Rejection reason' })
    fireEvent.change(again, { target: { value: ' Not labelled ' } })
    fireEvent.submit(again.closest('form')!)
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', urine, 'reject', 'Not labelled'))
    expect(api.transitionSpecimen).toHaveBeenCalledTimes(1)
  })

  it('offers no Reject on a sample not yet taken', async () => {
    // Lab rejects only a sample already taken (required to collected, then collected to rejected: hid-system 0019:184-185).
    await openAccession(CUSTODY, accession([specimen('required')]))
    expect(within(stageCard()).queryByRole('button', { name: 'Reject specimen' })).toBeNull()
    expect(within(stageCard()).getByRole('button', { name: 'Mark collected' })).toBeTruthy()
  })

  it.each([
    { granted: ['lab.specimen.collect'], buttons: ['Print label', 'Mark collected'], refused: false },
    { granted: ['lab.specimen.reject'], buttons: ['Print label'], refused: true },
    { granted: [], buttons: ['Print label'], refused: true },
  ])('offers collecting a waiting sample by its own permission and never rejecting it, refusing in plain words ($granted)', async ({ granted, buttons, refused }) => {
    await openAccession([...ACCESSION, ...granted], accession([specimen('required')]))
    expect(within(stageCard()).getAllByRole('button').map(button => button.textContent)).toEqual(buttons)
    expect(within(stageCard()).queryByText('Your role can’t collect samples. Ask a colleague who can.') !== null).toBe(refused)
    expect(stageCard().textContent).not.toMatch(PERMISSION_NAMES)
  })

  // Pressing again would fail the same way, so the request is read again at once; read unchanged, only the step says it.
  it('says a refused step in plain words, never the service’s, and reads the request again for a version conflict', async () => {
    await openAccession(CUSTODY, accession([specimen('required')]))
    api.transitionSpecimen.mockRejectedValue(problem(412, 'VERSION_CONFLICT', 'Specimen changed since it was loaded'))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(api.labAccession).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(alertsIn(stageCard())).toEqual([`Error: ${SAID_CHANGED}`]))
    expect(stageCard().textContent).not.toMatch(/Specimen changed|VERSION_CONFLICT/)
    expect(document.body.textContent).not.toContain('Specimen changed since it was loaded')
    for (const words of [CHANGED_FIRST, MOVED_ON]) expect(document.body.textContent).not.toContain(words)
    expect(api.transitionSpecimen).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['its version (412)', problem(412, 'VERSION_CONFLICT', 'Specimen version changed')],
    ['its step (409)', problem(409, 'SPECIMEN_STEP_NOT_ALLOWED', 'This sample has already been collected')],
  ])('shows the step a colleague did first, and says that the request changed, when Lab refuses it for %s', async (_, refusal) => {
    await openAccession(CUSTODY, accession([specimen('required')]))
    api.transitionSpecimen.mockRejectedValueOnce(refusal)
    api.labAccession.mockResolvedValue(accession([specimen('collected', { version: 3 })]))
    const lists = api.labWorkItems.mock.calls.length
    press(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    const said = await screen.findByText(CHANGED_FIRST)
    expect(said.closest('[role="alert"]')).toBeTruthy()
    expect(within(stageCard()).getByRole('button', { name: 'Mark received' })).toBeTruthy()
    expect(within(stageCard()).queryByRole('button', { name: 'Mark collected' })).toBeNull()
    // The pressed button is gone: focus is where the work goes on, not lost.
    await waitFor(() => expect(document.activeElement?.id).toBe('lab-label-print'))
    expect(document.body.textContent).not.toContain(refusal.message)
    // Its row on the work list moved on as well.
    expect(api.labWorkItems.mock.calls.length).toBe(lists + 1)
    // The words go once the next step is recorded.
    api.transitionSpecimen.mockResolvedValue(specimen('received', { version: 4 }))
    api.labAccession.mockResolvedValue(accession([specimen('received', { version: 4 })]))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark received' }))
    expect(await screen.findByText('Specimen marked received.')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText(CHANGED_FIRST)).toBeNull())
  })

  it('says that the request changed after a step whose answer never came, and never that it was not recorded', async () => {
    await openAccession(CUSTODY, accession([specimen('required')]))
    // A colleague collected it first; then this person's "Mark received" is recorded, but its answer is lost.
    api.transitionSpecimen.mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT', 'Specimen version changed'))
    api.labAccession.mockResolvedValue(accession([specimen('collected', { version: 3 })]))
    press(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
    const received = accession([specimen('received', { version: 4 })])
    const read = deferred<LabAccession>()
    api.labAccession.mockReturnValue(read.promise)
    api.transitionSpecimen.mockRejectedValueOnce(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
    press(within(stageCard()).getByRole('button', { name: 'Mark received' }))
    await waitFor(() => expect(api.labAccession).toHaveBeenCalledTimes(3))
    // Not said again before the request is read again.
    expect(screen.queryByText(/^This request/)).toBeNull()
    await act(async () => { read.resolve(received) })
    expect(await screen.findByText(MOVED_ON)).toBeTruthy()
    expect(within(stageCard()).queryByRole('button', { name: 'Mark received' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/not recorded|not saved/)
  })

  // The first press may be the step that is recorded: Lab then refuses the second, and nobody is told that it wasn't saved.
  it('never says that a step was not saved after an earlier press of it whose answer never came', async () => {
    await openAccession(CUSTODY, accession([specimen('required')]))
    const lists = api.labAccession.mock.calls.length
    api.transitionSpecimen.mockRejectedValueOnce(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(api.labAccession).toHaveBeenCalledTimes(lists + 1))
    api.transitionSpecimen.mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT', 'Specimen version changed'))
    api.labAccession.mockResolvedValue(accession([specimen('collected', { version: 3 })]))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    expect(await screen.findByText(MOVED_ON)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/not saved/)
  })

  // Its button stays until the request has been read again: the second press is refused because of the first.
  it('never says that a step was not saved when it was recorded and pressed again before the request was read', async () => {
    api.labExecutions.mockResolvedValue({ items: [] })
    await openAccession([...CUSTODY, ...PROCESSING], accession([specimen('collected', { version: 3 })]))
    const read = deferred<LabAccession>()
    api.labAccession.mockReturnValue(read.promise)
    api.transitionSpecimen.mockResolvedValueOnce(specimen('received', { version: 4 }))
      .mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT', 'Specimen version changed'))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark received' }))
    expect(await screen.findByText('Specimen marked received.')).toBeTruthy()
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark received' }))
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledTimes(2))
    await act(async () => { read.resolve(accession([specimen('received', { version: 4 })])) })
    expect(await screen.findByText(MOVED_ON)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/not saved/)
    // The next step, which a colleague did first, is one that was not saved.
    api.startLabExecution.mockRejectedValueOnce(problem(409, 'EXECUTION_ALREADY_STARTED', 'This test has already been started'))
    api.labExecutions.mockResolvedValue({ items: [execution({ status: 'in_progress', completedAt: null })] })
    fireEvent.change(within(stageCard()).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Routine' } })
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Start execution' }))
    expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
    expect(screen.queryByText(MOVED_ON)).toBeNull()
  })

  it('still says that a step was not saved after an earlier one was refused for want of access', async () => {
    await openAccession(CUSTODY, accession([specimen('required')]))
    api.transitionSpecimen.mockRejectedValueOnce(problem(403, 'FORBIDDEN', 'No access')).mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT', 'Specimen version changed'))
    const reads = api.labAccession.mock.calls.length
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(api.labAccession).toHaveBeenCalledTimes(reads + 1))
    api.labAccession.mockResolvedValue(accession([specimen('collected', { version: 3 })]))
    fireEvent.click(await within(stageCard()).findByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
  })

  describe('knows its own steps', () => {
    const a = (status: string) => specimen(status, { id: 'specimen-1', specimenIdentifier: 'SPC-A', version: status === 'collected' ? 3 : 4 })
    const b = (status: string) => specimen(status, { id: 'specimen-2', specimenIdentifier: 'SPC-B', version: status === 'collected' ? 3 : 4 })
    const stale = () => problem(412, 'VERSION_CONFLICT', 'Specimen version changed')
    const receive = (sample: string) => {
      fireEvent.click(within(within(stageCard()).getByRole('group', { name: `Venous blood, ${sample}` })).getByRole('button', { name: 'Mark received' }))
    }
    const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve) }) })
    const received = () => screen.findByText('Specimen marked received.')
    /** A colleague has just started the test: this person's own press is refused. */
    async function startToo() {
      api.startLabExecution.mockRejectedValueOnce(problem(409, 'EXECUTION_ALREADY_STARTED', 'This test has already been started'))
      api.labExecutions.mockImplementation(async (_: string, sample: string) => ({ items: sample === 'specimen-1' ? [execution({ status: 'in_progress', completedAt: null })] : [] }))
      fireEvent.change(within(stageCard()).getAllByRole('textbox', { name: 'Reason' })[0]!, { target: { value: 'Routine' } })
      fireEvent.click(within(stageCard()).getAllByRole('button', { name: 'Start execution' })[0]!)
      expect(await screen.findByRole('button', { name: 'Complete execution' })).toBeTruthy()
    }

    it('on two samples, each pressed again while the other was being read', async () => {
      await openAccession(CUSTODY, accession([a('collected'), b('collected')]))
      const reads = [deferred<LabAccession>(), deferred<LabAccession>()]
      for (const read of reads) api.labAccession.mockReturnValueOnce(read.promise)
      const second = deferred<LabSpecimen>()
      api.transitionSpecimen.mockResolvedValueOnce(a('received')).mockReturnValueOnce(second.promise).mockRejectedValueOnce(stale())
      receive('SPC-A')
      expect(await received()).toBeTruthy()
      receive('SPC-B')
      await act(async () => { reads[0]!.resolve(accession([a('received'), b('collected')])) })
      await act(async () => { second.resolve(b('received')) })
      api.labAccession.mockResolvedValue(accession([a('received'), b('received')]))
      receive('SPC-B')
      await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledTimes(3))
      await act(async () => { reads[1]!.resolve(accession([a('received'), b('received')])) })
      expect(await screen.findByText(MOVED_ON)).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/not saved/)
    })

    it('where one recorded late is pressed again after another sample’s', async () => {
      await openAccession(CUSTODY, accession([a('collected'), b('collected')]))
      api.transitionSpecimen.mockRejectedValueOnce(problem(504, 'GATEWAY_TIMEOUT', 'Timeout')).mockResolvedValueOnce(b('received')).mockRejectedValueOnce(stale())
      receive('SPC-A')
      await settle()
      api.labAccession.mockResolvedValue(accession([a('collected'), b('received')]))
      receive('SPC-B')
      expect(await received()).toBeTruthy()
      await settle()
      api.labAccession.mockResolvedValue(accession([a('received'), b('received')]))
      receive('SPC-A')
      expect(await screen.findByText(MOVED_ON)).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/not saved/)
    })

    it('from a colleague’s, after a step whose answer never came was seen recorded', async () => {
      await openAccession([...CUSTODY, ...PROCESSING], accession([a('collected')]))
      api.transitionSpecimen.mockRejectedValueOnce(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
      api.labAccession.mockResolvedValue(accession([a('received')]))
      receive('SPC-A')
      expect(await screen.findByText(MOVED_ON)).toBeTruthy()
      await startToo()
      expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
    })

    it('from a colleague’s, after a read that came before its own answer', async () => {
      await openAccession([...CUSTODY, ...PROCESSING], accession([a('collected'), b('collected')]))
      const read = deferred<LabAccession>()
      const answer = deferred<LabSpecimen>()
      api.transitionSpecimen.mockResolvedValueOnce(a('received')).mockReturnValueOnce(answer.promise)
      api.labAccession.mockReturnValueOnce(read.promise).mockResolvedValue(accession([a('received'), b('received')]))
      receive('SPC-A')
      expect(await received()).toBeTruthy()
      receive('SPC-B')
      await act(async () => { read.resolve(accession([a('received'), b('received')])) })
      await act(async () => { answer.resolve(b('received')) })
      await settle()
      await startToo()
      expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
    })

    it('from a colleague’s on the other sample, pressed before its own was read', async () => {
      await openAccession(CUSTODY, accession([a('collected'), b('collected')]))
      const read = deferred<LabAccession>()
      api.transitionSpecimen.mockResolvedValueOnce(a('received')).mockRejectedValueOnce(stale())
      api.labAccession.mockReturnValueOnce(read.promise).mockResolvedValue(accession([a('received'), b('received')]))
      receive('SPC-A')
      expect(await received()).toBeTruthy()
      receive('SPC-B')
      expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
    })
  })

  it.each([
    ['a refusal of what was typed (400)', problem(400, 'VALIDATION_FAILED', 'reason must be longer')],
    ['a busy moment (429)', problem(429, 'RATE_LIMITED', 'Too many requests')],
  ])('stops saying that the request changed once the next step gets %s', async (_, refusal) => {
    await openAccession(CUSTODY, accession([specimen('required')]))
    api.transitionSpecimen.mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT', 'Specimen version changed')).mockRejectedValueOnce(refusal)
    api.labAccession.mockResolvedValue(accession([specimen('collected', { version: 3 })]))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark received' }))
    await waitFor(() => expect(alertsIn(stageCard())).toHaveLength(1))
    expect(screen.queryByText(/^This request/)).toBeNull()
    expect(api.labAccession).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['PAYMENT_REQUIRED', 'Error: This bill must be paid first.'],
    ['PAYMENT_PENDING_CHECK', 'Error: A transfer on this bill is waiting to be checked.'],
  ])('says a sample step refused for its bill (%s) as every page says it, not as a change', async (code, said) => {
    await openAccession(CUSTODY, accession([specimen('required')]))
    api.transitionSpecimen.mockRejectedValue(problem(409, code, 'The bill of this work item is open'))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(alertsIn(stageCard())).toEqual([said]))
    expect(screen.queryByText(/^This request/)).toBeNull()
  })

  it('keeps the condition of a sample received, however short, and asks for 3 characters where Lab needs them', async () => {
    await openAccession(CUSTODY, accession([specimen('collected')]))
    api.transitionSpecimen.mockResolvedValue(specimen('received', { version: 3 }))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Reject specimen' }))
    const reason = await within(stageCard()).findByRole('textbox', { name: 'Rejection reason' })
    fireEvent.change(reason, { target: { value: ' Hb ' } })
    fireEvent.submit(reason.closest('form')!)
    expect(await refusalOf(reason)).toBe('Write at least 3 characters.')
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Cancel' }))
    fireEvent.change(screen.getByRole('textbox', { name: /^Notes or condition/ }), { target: { value: 'OK' } })
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark received' }))
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', specimen('collected'), 'receive', 'OK'))
  })

  it('receives a collected sample with its condition, and offers rejecting it, as granted', async () => {
    const collected = specimen('collected')
    await openAccession(CUSTODY, accession([collected]))
    expect(within(stageCard()).getAllByRole('button').map(button => button.textContent)).toEqual(['Print label', 'Reject specimen', 'Mark received'])
    api.transitionSpecimen.mockResolvedValue(specimen('received', { version: 3 }))
    fireEvent.change(screen.getByRole('textbox', { name: /^Notes or condition/ }), { target: { value: ' Good ' } })
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Mark received' }))
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', collected, 'receive', 'Good'))
    expect(await screen.findByText('Specimen marked received.')).toBeTruthy()
  })

  it('keeps Receive sample focusable while it runs, and sends it once', async () => {
    const pending = deferred<LabSpecimen>()
    api.transitionSpecimen.mockReturnValue(pending.promise)
    await openAccession(CUSTODY, accession([specimen('collected')]))
    const receive = within(stageCard()).getByRole('button', { name: 'Mark received' })
    press(receive)
    await waitFor(() => expect(receive.getAttribute('aria-disabled')).toBe('true'))
    // Classic's busy words on its Record step (Operations.tsx, parity 12).
    expect(receive.textContent).toBe('Saving…')
    expect((receive as HTMLButtonElement).disabled).toBe(false)
    expect(document.activeElement).toBe(receive)
    press(receive)
    expect(api.transitionSpecimen).toHaveBeenCalledTimes(1)
    await act(async () => { pending.reject(problem(503, 'SERVICE_UNAVAILABLE', 'Upstream lab-service timed out')) })
    await waitFor(() => expect(alertsIn(stageCard())).toEqual([`Error: ${SAID_UNAVAILABLE}`]))
    expect(stageCard().textContent).not.toMatch(/Upstream|SERVICE_/)
    expect(receive.textContent).toBe('Mark received')
    expect(document.activeElement).toBe(receive)
  })

  it('offers receipt only with lab.specimen.receive', async () => {
    await openAccession([...ACCESSION, 'lab.specimen.collect', 'lab.specimen.reject'], accession([specimen('collected')]))
    expect(within(stageCard()).queryByRole('button', { name: 'Mark received' })).toBeNull()
    expect(within(stageCard()).getByRole('button', { name: 'Reject specimen' })).toBeTruthy()
  })

  it('offers no step without lab.specimen permissions', async () => {
    await openAccession(ACCESSION, accession([specimen('collected')]))
    expect(within(stageCard()).getByText('Your role can’t receive samples. Ask a colleague who can.')).toBeTruthy()
    expect(within(stageCard()).queryByRole('button', { name: /sample$/ })).toBeNull()
  })

  it('asks why before rejecting a sample', async () => {
    const collected = specimen('collected')
    await openAccession(CUSTODY, accession([collected]))
    api.transitionSpecimen.mockResolvedValue(specimen('rejected', { version: 3 }))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Reject specimen' }))
    const reason = screen.getByRole('textbox', { name: 'Rejection reason' })
    expect(reason.id).toBe('lab-reject-specimen-1')
    fireEvent.change(reason, { target: { value: '   ' } })
    fireEvent.click(within(stageCard()).getAllByRole('button', { name: 'Reject specimen' }).at(-1)!)
    expect(await refusalOf(reason)).toBe('Enter a rejection reason.')
    expect(document.activeElement).toBe(reason)
    expect(api.transitionSpecimen).not.toHaveBeenCalled()
    fireEvent.change(reason, { target: { value: ' Haemolysed ' } })
    fireEvent.click(within(stageCard()).getAllByRole('button', { name: 'Reject specimen' }).at(-1)!)
    await waitFor(() => expect(api.transitionSpecimen).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'accession-1', collected, 'reject', 'Haemolysed'))
    expect(await screen.findByText('Specimen rejected.')).toBeTruthy()
  })
})

describe('testing and results', () => {
  async function openReceived(permissions: string[] = PROCESSING) {
    await openAccession(permissions, accession([specimen('received')]), workItem({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['received'] }))
    if (permissions.includes('lab.execution.read')) await waitFor(() => expect(api.labExecutions).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'specimen-1'))
    return stageCard()
  }

  // Classic's words (staff/routes/Operations.tsx, AnalyticalExecution: start form; parity row 3.3-67).
  it('starts the test on a received sample, asking for a reason first, in classic’s words', async () => {
    const received = specimen('received')
    const started = execution({ status: 'in_progress', completedAt: null, version: 1 })
    api.labExecutions.mockResolvedValueOnce({ items: [] }).mockResolvedValue({ items: [started] })
    api.startLabExecution.mockResolvedValue(started)
    const card = await openReceived()
    expect(within(card).getByText('Begin analysis for this received specimen. Health ID checks the exact specimen version and patient authorization.')).toBeTruthy()
    expect(within(card).queryByPlaceholderText('Analyser, microscopy…')).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Start execution' }))
    const details = screen.getByRole('textbox', { name: 'Reason' })
    expect(await refusalOf(details)).toBe('Enter a reason to begin execution.')
    expect(document.activeElement).toBe(details)
    expect([screen.getByRole('textbox', { name: /^Method/ }).id, details.id]).toEqual(['lab-method-specimen-1', 'lab-start-specimen-1'])
    expect(api.startLabExecution).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('textbox', { name: /^Method/ }), { target: { value: 'Analyser' } })
    fireEvent.change(details, { target: { value: ' Routine count ' } })
    const starting = deferred<LabExecution>()
    api.startLabExecution.mockReturnValueOnce(starting.promise)
    fireEvent.click(within(card).getByRole('button', { name: 'Start execution' }))
    expect(await within(card).findByRole('button', { name: 'Starting…' })).toBeTruthy()
    await act(async () => { starting.resolve(started) })
    expect(await screen.findByText('Analytical execution started.')).toBeTruthy()
    expect(api.startLabExecution).toHaveBeenCalledWith(DEMO_LABORATORY_ID, received, 'Routine count', 'Analyser')
    expect(await screen.findByRole('button', { name: 'Complete execution' })).toBeTruthy()
  })

  it('tells a member who may only read that they can’t start tests', async () => {
    await openReceived([...ACCESSION, 'lab.execution.read'])
    expect(await within(stageCard()).findByText('Your role can’t start tests.')).toBeTruthy()
  })

  it('completes the test running, in classic’s words', async () => {
    const running = execution({ status: 'in_progress', completedAt: null, version: 1 })
    api.labExecutions.mockResolvedValueOnce({ items: [running] }).mockResolvedValue({ items: [execution()] })
    api.completeLabExecution.mockResolvedValue(execution())
    const card = await openReceived()
    const notes = screen.getByRole('textbox', { name: /^Completion notes/ })
    expect(notes.id).toBe('lab-finish-execution-1')
    fireEvent.change(notes, { target: { value: 'Run passed QC' } })
    const completing = deferred<LabExecution>()
    api.completeLabExecution.mockReturnValueOnce(completing.promise)
    fireEvent.click(within(card).getByRole('button', { name: 'Complete execution' }))
    expect(await within(card).findByRole('button', { name: 'Completing…' })).toBeTruthy()
    await act(async () => { completing.resolve(execution()) })
    expect(await screen.findByText('Analytical execution was completed.')).toBeTruthy()
    expect(api.completeLabExecution).toHaveBeenCalledWith(DEMO_LABORATORY_ID, running, 'Run passed QC')
  })

  it('enters a result: a number with its unit, its flag from the range, confirmed against the patient', async () => {
    const completed = execution()
    api.labExecutions.mockResolvedValue({ items: [completed] })
    api.enterLabResult.mockResolvedValue(draftResult())
    await openReceived()
    expect(document.getElementById('lab-stage-title')?.textContent).toBe('Enter results')
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    const value = within(form).getByRole('textbox', { name: 'Numeric value' })
    expect([value, within(form).getByRole('textbox', { name: 'Unit' }), within(form).getByRole('textbox', { name: /^Reference range/ }),
      within(form).getByRole('combobox', { name: 'Abnormal flag' })].map(control => control.id))
      .toEqual(['lab-value-execution-1', 'lab-unit-execution-1', 'lab-range-execution-1', 'lab-flag-execution-1'])
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    expect(await refusalOf(value)).toBe('Enter a valid numeric result.')
    expect(document.activeElement).toBe(value)
    fireEvent.change(value, { target: { value: '7.1' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    // A number without its unit can't be read safely: nothing is sent.
    expect(await refusalOf(within(form).getByRole('textbox', { name: 'Unit' }))).toBe('Enter the unit, like g/dL or mmol/L.')
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.change(within(form).getByRole('textbox', { name: 'Unit' }), { target: { value: 'g/dL' } })
    fireEvent.change(within(form).getByRole('textbox', { name: /^Reference range/ }), { target: { value: '12.0-15.5' } })
    expect((within(form).getByRole('combobox', { name: 'Abnormal flag' }) as HTMLSelectElement).value).toBe('low')
    expect(within(form).getByText('Set from the reference range. You can change it.')).toBeTruthy()
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    const sheet = await screen.findByRole('dialog', { name: 'Record result, not yet verified' })
    expect(within(sheet).getByRole('region', { name: `Patient: ${MASKED}` })).toBeTruthy()
    expect(api.enterLabResult).not.toHaveBeenCalled()
    await answerSheet('Record result, not yet verified', 'Record result, not yet verified')
    expect(await screen.findByText('A result was recorded, not yet verified.')).toBeTruthy()
    expect(api.enterLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, completed,
      { resultType: 'numeric', numericValue: 7.1, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low' })
  })

  it('keeps the number as typed, asks about a comma that can mean thousands, and shows what will be saved', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    api.enterLabResult.mockResolvedValue(draftResult())
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    const value = within(form).getByRole('textbox', { name: 'Numeric value' }) as HTMLInputElement
    expect([value.type, value.inputMode]).toEqual(['text', 'decimal'])
    fireEvent.change(within(form).getByRole('textbox', { name: 'Unit' }), { target: { value: 'g/dL' } })
    const save = () => fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    for (const [typed, said] of [
      ['150,000', 'Use a point for decimals, like 4.1, and no comma for thousands, like 150000.'],
      ['1,500,000', 'Use a point for decimals, like 4.1, and no comma for thousands, like 150000.'],
      ['150 000', 'Type only the number, without spaces or the unit, like 4.1 or 150000.'],
      ['7.1 g/dL', 'Type only the number, without spaces or the unit, like 4.1 or 150000.'],
      ['Negative', 'This isn’t a number. To write words, or a result like <0.1 or 1:80, choose “Text” above.'],
      ['<0.1', 'This isn’t a number. To write words, or a result like <0.1 or 1:80, choose “Text” above.'],
      ['7,1 g/dL', 'Type only the number, without spaces or the unit, like 4.1 or 150000.'], ['150,000 /uL', 'Type only the number, without spaces or the unit, like 4.1 or 150000.'], ['1.5 x 10^9', 'Type only the number, without spaces or the unit, like 4.1 or 150000.'],
      ...['7.1.2', '1:80', '1/80', '2+', '5-10', 'less than 5', 'up to 5', '10^5'].map(typed => [typed, 'This isn’t a number. To write words, or a result like <0.1 or 1:80, choose “Text” above.'] as const),
    ] as const) {
      fireEvent.change(value, { target: { value: typed } })
      save()
      expect(await refusalOf(value), typed).toBe(said)
      expect(value.value).toBe(typed)
      expect(screen.queryByRole('dialog')).toBeNull()
    }
    fireEvent.change(within(form).getByRole('textbox', { name: /^Reference range/ }), { target: { value: '12,0-15,5' } })
    fireEvent.change(value, { target: { value: '7,1' } })
    expect((within(form).getByRole('combobox', { name: 'Abnormal flag' }) as HTMLSelectElement).value).toBe('low')
    save()
    expect(within(await screen.findByRole('dialog', { name: 'Record result, not yet verified' })).getByText('7.1 g/dL')).toBeTruthy()
    await answerSheet('Record result, not yet verified', 'Record result, not yet verified')
    expect(api.enterLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, expect.anything(),
      { resultType: 'numeric', numericValue: 7.1, unit: 'g/dL', referenceRange: '12,0-15,5', abnormalFlag: 'low' })
  })

  /** Types a text key by key, as a person does. */
  const keys = (box: HTMLElement, text: string) => {
    fireEvent.focus(box)
    for (let end = 1; end <= text.length; end += 1) fireEvent.change(box, { target: { value: text.slice(0, end) } })
    fireEvent.blur(box)
  }
  const flagSaved = async (form: HTMLElement, action = 'Record result, not yet verified') => {
    fireEvent.click(within(form).getByRole('button', { name: action }))
    await answerSheet(action, action)
    const calls = [...api.enterLabResult.mock.calls.map(call => call[2]), ...api.correctLabResult.mock.calls.map(call => call[3])] as Array<{ abnormalFlag: string }>
    return calls.at(-1)!.abnormalFlag
  }

  it.each([
    ['800', '500-1,500'], ['90000', '>150,000'], ['250000', '< 400,000'], ['600', '200-1,100'], ['250000', '150,000-400,000'],
    ['90000', '> 150 000'], ['250000', '0 - 400 000'], ['800', '500-1\u00a0500'], ['4.2', 'Up to 5'],
  ])('%s, then the range %s typed key by key: no flag is left from its first figures, and it is said', async (number, range) => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    api.enterLabResult.mockResolvedValue(draftResult())
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    keys(within(form).getByRole('textbox', { name: 'Numeric value' }), number)
    keys(within(form).getByRole('textbox', { name: 'Unit' }), '/uL')
    keys(within(form).getByRole('textbox', { name: /^Reference range/ }), range)
    const flag = within(form).getByRole('combobox', { name: 'Abnormal flag' }) as HTMLSelectElement
    expect(flag.value).toBe('unknown')
    expect(within(form).getByText('This reference range can’t be read as numbers, so no flag was set. Choose one.')).toBeTruthy()
    expect(await flagSaved(form)).toBe('unknown')
  })

  it('a flag set from the range goes when the result is written in words; one chosen by hand stays', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    api.enterLabResult.mockResolvedValue(draftResult())
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    const flag = () => (within(form).getByRole('combobox', { name: 'Abnormal flag' }) as HTMLSelectElement).value
    keys(within(form).getByRole('textbox', { name: 'Numeric value' }), '7.1')
    keys(within(form).getByRole('textbox', { name: /^Reference range/ }), '12-16')
    expect(flag()).toBe('low')
    fireEvent.click(within(within(form).getByRole('radiogroup', { name: 'Result type' })).getByRole('radio', { name: 'Text' }))
    expect(flag()).toBe('unknown')
    fireEvent.click(within(within(form).getByRole('radiogroup', { name: 'Result type' })).getByRole('radio', { name: 'Numeric' }))
    expect(flag()).toBe('low')
    fireEvent.change(within(form).getByRole('combobox', { name: 'Abnormal flag' }), { target: { value: 'critical_candidate' } })
    fireEvent.click(within(within(form).getByRole('radiogroup', { name: 'Result type' })).getByRole('radio', { name: 'Text' }))
    expect(flag()).toBe('critical_candidate')
  })

  it('sets no flag from a range whose commas can mean thousands', () => {
    // Read as 150 to 400, a normal count of 250000 was flagged High.
    expect(parseRange('150,000-400,000')).toBeNull()
    expect(flagFromRange('250000', '150,000-400,000')).toBeNull()
    expect(flagFromRange('250000', '< 400,000')).toBeNull()
    for (const range of ['150 000 - 400 000', '0-400 000', '> 150\u202f000', "<400'000", '500-1 500 /uL']) expect(parseRange(range), range).toBeNull()
    expect(parseRange('4.0 - 11.0 x10^9/L')).toEqual({ low: 4, high: 11 })
    for (const range of ['12-16 13-17', '70-110 (FBS), 70-140 (RBS)', '<6.1 FBG, <7.8 2HPP', '40-54 ♂ 36-48 ♀', '13-17 g/dL, 12-16 g/dL', '36-48,40-54',
      '3.5-12.5 (FP), 4.7-21.5 (Ov)', '16-12', '3.500-11.000', '<1 x 10^5', '<1x10^5 cfu/ml']) expect(parseRange(range), range).toBeNull()
    expect(parseRange('0.270-4.200')).toEqual({ low: 0.27, high: 4.2 })
    expect(parseRange('150-400 10^3/uL')).toEqual({ low: 150, high: 400 })
    expect(flagFromRange('250000', '150000-400000')).toBe('normal')
    expect(parseRange('0,125 to 0,5')).toEqual({ low: 0.125, high: 0.5 })
    expect(parseRange('12 – 16')).toEqual({ low: 12, high: 16 })
    expect(parseRange('≤ 5,5')).toEqual({ high: 5.5 })
    expect(parseRange('>10')).toEqual({ low: 10 })
    expect(flagFromRange('5,6', '3.5-5.1')).toBe('high')
  })

  it.each([
    '<10^5 CFU/ml', '<10⁵ CFU/ml', '< 10 ^5', '<10*5', '<1e5', '<1:80', '< 1/80', '13-17 (M), 12-16 (F)', '13-17 men / 12-16 women', '13-17/12-16', '<15 M, <20 F',
    '4-11 (adult), 5-15 (child)', '150.000-400.000', '<100.000', '3.9-5.5 (fasting) 3.9-7.8 (random)', '3.9-5.5 fasting, <7.8 after food', '<0.9 negative, 0.9-1.1 equivocal',
    '0-5 non-smokers, <10 smokers', '2-10 follicular 10-20 luteal', '10-20 (1-5 years) 12-18 (over 5 years)', '9-30 post-menopausal, 3-10 pre-menopausal', '<5 not pregnant, 5-50 at 4 weeks',
  ])('sets no flag from %s: its first figures aren’t its limits', range => {
    expect(parseRange(range)).toBeNull()
  })

  it.each<[string, { low?: number; high?: number }]>([
    ['150-400 109/L', { low: 150, high: 400 }], ['4.0-11.0 109/L', { low: 4, high: 11 }], ['4-11 103/uL', { low: 4, high: 11 }], ['150-400*10^9/L', { low: 150, high: 400 }],
    ['4.0 – 11.0 x 10⁹/L', { low: 4, high: 11 }], ['3.8-5.8 1012/L', { low: 3.8, high: 5.8 }], ['0-1/100 WBC', { low: 0, high: 1 }], ['0-5/HPF', { low: 0, high: 5 }],
    ['13-17 (M)', { low: 13, high: 17 }], ['<5 mg/L (adults)', { high: 5 }], ['1.000-1.030', { low: 1, high: 1.03 }], ['1.005-1.030', { low: 1.005, high: 1.03 }], ['70-110mg/dl', { low: 70, high: 110 }],
    ['3.9-5.5 (fasting)', { low: 3.9, high: 5.5 }], ['<5 (negative)', { high: 5 }], ['2.0-7.0 (40-75%)', { low: 2, high: 7 }], ['12-16 g/dL (120-160 g/L)', { low: 12, high: 16 }], ['30-300 mg/day', { low: 30, high: 300 }],
  ])('reads %s as the lab means it', (range, limits) => {
    expect(parseRange(range)).toEqual(limits)
  })

  const COUNTED = 'This number and its range look counted differently, like 250000 and 150-400 x10^3, so no flag was set. Check both, then choose one.'
  it.each([
    ['250000', 'x10^3/uL', '150-400'], ['250000', '/uL', '150-400 x10³/uL'], ['90000', 'K/uL', '>150'], ['7500', '/mm3', '4-11'], ['7500', 'cells/uL', '4.0-11.0 x 10⁹/L'],
    ['7.5', '/uL', '4000-11000'], ['250', 'x10^3/uL', '150000-400000'],
  ])('%s %s against %s: one is in full, the other in thousands, so no flag is given, and it is said', async (number, unit, range) => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    api.enterLabResult.mockResolvedValue(draftResult())
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    keys(within(form).getByRole('textbox', { name: 'Numeric value' }), number)
    keys(within(form).getByRole('textbox', { name: /^Reference range/ }), range)
    keys(within(form).getByRole('textbox', { name: 'Unit' }), unit)
    expect((within(form).getByRole('combobox', { name: 'Abnormal flag' }) as HTMLSelectElement).value).toBe('unknown')
    expect(within(form).getByText(COUNTED).className).toBe('')
    expect(await flagSaved(form)).toBe('unknown')
  })

  // A flag is left out only for cells counted in a volume, and only where counting them the other way gives another one.
  it.each<[number, string, string]>([
    // One in full, the other in thousands or millions.
    [7500, '/mm3', '4.0-11.0 x10^9/L'], [7500, '/mm3', '4-11'], [7500, 'x10^3/uL', '4.0-11.0'], [7.5, 'x10^9/L', '4000-11000'], [7.5, '/uL', '4000-11000'],
    [800, '/uL', '4.0-11.0 x10^9/L'], [900, 'cells/uL', '4-11 x10^3/uL'], [7200, 'x109/L', '4-11'], [250000, 'x10^3/uL', '150-400'], [250000, '/mm3', '150-400'],
    [250000, 'K/uL', '150-400'], [250000, '10*3/uL', '150-400'], [250000, 'x10e9/L', '150-400'], [250000, 'x10 3/uL', '150-400'], [250000, '/uL', '150-400 x10^3/uL'],
    [250, 'x10^3/uL', '150000-400000'], [12000, '/uL', '150-400 x10^9/L'], [90000, '/uL', '>150 x10^9/L'], [4800000, '/uL', '4.5-5.5 x10^6/uL'],
    [3100000, '/uL', '4.5-5.5 x10^12/L'], [4800000, '/uL', '4.5-5.5'], [4.8, 'x10^6/uL', '4500000-5500000'], [80000, '/uL', '25-125 x10^9/L'],
    [45000000, '/mL', '15-200 million/mL'], [5000000, '/mL', '>15 million/mL'], [45, 'million/mL', '15000000-200000000'], [90, '/uL', '4.0-11.0 x10^9/L'],
    [150, '/uL', '4.0-11.0 x10^9/L'], [250, '/uL', '4-11'], [900, '/uL', '150-400 x10^9/L'], [5000, '/mm3', '150-400'], [5000, '/uL', '150-400 x1000/uL'],
    [100, '/uL', '2.0-7.5 x10^9/L'], [250000, 'K/mcL', '150-450'], [1200, 'x10^3/uL', '150000-400000'], [2500, '/uL', '1.0-4.8'], [300, '/uL', '0.02-0.5'],
    [4.8, '/uL', '4500000-5500000'], [5000, '', '150-400 109/L'], [250000, '', '150-400 thousand/uL'], [4800000, 'x10^12/L', '4.5-5.5'],
    // Both can be true: far too high, or far too low. The laboratory chooses.
    [150, 'x10^3/uL', '4000-11000'], [250, 'x10^3/uL', '4000-11000'], [450, 'x10^3/uL', '4000-11000'], [180, '', '4.0-11.0 /uL'],
    // One limit only, and the number would look normal.
    [300, '/uL', '>1.5 x10^9/L'], [900, '/mm3', '>4 x10^9/L'], [200, 'cells/uL', '>0.5 x10^9/L'],
    // More than any patient has.
    [1200, 'x10^9/L', '4-11'], [800, 'x10^9/L', '4.0-11.0'], [2500, 'x10^9/L', '150-400'],
    [200, 'x10^9/L', '0.5-1.5'], [300, 'x10^9/L', '0.02-0.5'], [500, 'x10^9/L', '2.0-7.5'], [300, 'x10^9/L', '>1.5'],
  ])('%d %s against %s: counted differently, so no flag', (number, unit, range) => {
    expect(noFlagBecause(number, range, unit)).toBe('counted')
    expect(flagFromRange(String(number), range, unit)).toBeNull()
  })
  it.each<[number, string, string]>([
    [0, '/uL', '4000-11000'], [0, '/uL', '2000-7500'], [0, '/uL', '150000-400000'], [0, 'mL', '1000-2000'], [0, '/mL', '15000000-200000000'], [0, 'x10^9/L', '4-11'],
    [200, 'U/L', '5320-12920'], [150, 'U/L', '4000-11000'], [20, 'mL/24h', '1000-2000'], [40, 'mg/24h', '1000-2000'], [100, 'pg/mL', '2800-8000'],
    [40, 'mIU/mL', '1080-56500'], [300, 'mg/L', '7000-16000'], [0.3, 'x10^3/uL', '4000-11000'], [5, 'x10^3/uL', '150000-400000'], [12, 'x10^3/uL', '150000-400000'],
    [90, 'x10^3/uL', '150000-400000'], [1.6, 'x10^6/uL', '4500000-5500000'], [60, 'cells/uL', '1500-5500'], [40, 'cells/uL', '>=1500'], [50, '/uL', '2000-7500'],
    [80, '/uL', '2000-7500'], [40, '/uL', '1000-4800'], [500, '/uL', '25000-125000'], [150, '/uL', '4000-11000'], [60, 'cells/uL', '500-1500'], [2, 'x10^9/L', '4-11'],
    [90000, '/uL', '150000-400000'], [7.5, '', '4000-11000'], [3000, 'x10^3/uL', '4000-11000'],
    // Dangerously low, all in full with a unit that says thousands: as many thousands no patient has.
    [20000, 'x10^3/uL', '150000-400000'], [8000, 'x10^9/L', '150000-400000'], [10000, 'x10^3/uL', '>150000'], [90000, 'x10^3/uL', '150000-400000'],
    [800, 'x10^3/uL', '4000-11000'], [600, 'x10^3/uL', '2000-7500'],
    [300, 'x10^3/uL', '>1500'],
  ])('%d %s against %s: Low', (number, unit, range) => expect(flagFromRange(String(number), range, unit)).toBe('low'))
  it.each<[number, string, string]>([
    [85000, '/mm3', '4.0-11.0 x10^9/L'], [250000, '/uL', '4.0-11.0 x10^3/uL'], [45000, 'x10^3/uL', '4-11'], [18500, '/cumm', '4-11'], [12000, '/uL', '4-11 x10^3/uL'],
    [450000, '/uL', '150-400 x10^3/uL'], [900000, '/uL', '150-400 x10^3/uL'], [1200000, '/uL', '150-400 x10^3/uL'], [8000, 'cells/cumm', '40-440'],
    [12000, '/uL', '50-500'], [14000, '/uL', '200-800'], [2500, '/uL', '20-100'], [9000, '/uL', '200-600'], [1800, '/mm3', '1-5'], [1800, '/mm3', '0-5'],
    [2000, 'x10^6 cells/L', '0-5'], [2000, '10^6/litre', '0-5'], [2000, 'x10^6/L', '0-5'], [2000, 'x 10^6 WBC/L', '0-5'], [2000, '10(6)/L', '0-5'],
    [250, 'x10^3/uL', '0-0'], [15, '/uL', '4-11 x10^9/L'], [15, 'x10^9/L', '4-11'], [60, 'x10^9/L', '4-11'], [450, '/uL', '150-400'], [600, 'x10^9/L', '150-400'],
    [13000, '/uL', '4000-11000'], [2500, 'U/L', '10-40'], [7500, '', '4-11'], [4800, 'g/L', '4-11'], [7500, '', '4-11 G/L'],
    // Very high, all in thousands: leukaemia, and far too many platelets.
    [120, 'x10^9/L', '4-11'], [180, 'x10^9/L', '4.0-11.0'], [250, 'x10^9/L', '4.0-11.0'], [400, 'x10^3/uL', '4-11'], [250, '', '4-11 x10^9/L'], [180, 'x10^9/L', '4.0-11.0 x10^9/L'],
    [115, 'x10^9/L', '2.0-7.5'], [200, 'x10^9/L', '1.0-4.8'], [1000, 'x10^9/L', '150-400'], [1200, 'x10^9/L', '150-400'], [1500, 'x10^3/uL', '150-450'],
    [48, 'x10^12/L', '4.5-5.5'], [8, 'x10^9/L', '0.02-0.5'], [100000, 'mIU/mL', '<5'], [50000, 'U/L', '30-200'], [4000, 'ng/mL', '20-200'], [4000, 'kU/L', '20-200'],
  ])('%d %s against %s: High', (number, unit, range) => expect(flagFromRange(String(number), range, unit)).toBe('high'))
  it.each<[number, string, string]>([
    [250, 'million/mL', '>15'], [250, 'x10^6/mL', '>=16'], [320, 'million/ml', '>20'], [640, 'million', '>39'], [7.5, 'x10^9/L', '4-11'], [7500, '/uL', '4000-11000'],
    [250, 'x10^3/uL', '150-400'], [250000, '/uL', '150000-400000'], [300, '/uL', '150-400 x10^9/L'], [4.8, 'x10^12/L', '4.5-5.5'], [45000000, '/mL', '>15 million/mL'],
    [700, 'cells/uL', '500-1500'], [45, 'million/mL', '15-200'], [5000, 'x10^3/uL', '4000-11000'], [120, 'G/L', '110-160'], [2, '/uL', '0-5'],
    [4800, '', '4500-5500 x10^3/uL'],
  ])('%d %s against %s: Normal', (number, unit, range) => expect(flagFromRange(String(number), range, unit)).toBe('normal'))

  it('keeps the place of the line about the range while it is typed, so that Save doesn’t move away from the finger', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    const said = () => within(form).queryByText('This reference range can’t be read as numbers, so no flag was set. Choose one.')
    keys(within(form).getByRole('textbox', { name: 'Numeric value' }), '4.2')
    const range = within(form).getByRole('textbox', { name: /^Reference range/ })
    fireEvent.focus(range)
    fireEvent.change(range, { target: { value: 'Up to 5' } })
    expect(said()!.className).toBe('invisible')
    fireEvent.blur(range)
    expect(said()!.className).toBe('')
    const number = within(form).getByRole('textbox', { name: 'Numeric value' })
    fireEvent.focus(number)
    expect(said()!.className).toBe('invisible')
    fireEvent.blur(number)
    expect(said()!.className).toBe('')
  })

  it('says so when a flag chosen by hand is not the one the range gives', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    const against = 'The reference range gives Low. Check this flag.'
    const value = within(form).getByRole('textbox', { name: 'Numeric value' })
    const flag = within(form).getByRole('combobox', { name: 'Abnormal flag' })
    keys(value, '17.1')
    keys(within(form).getByRole('textbox', { name: /^Reference range/ }), '12-16')
    fireEvent.change(flag, { target: { value: 'high' } })
    expect(within(form).queryByText(/The reference range gives/)).toBeNull()
    keys(value, '7.1')
    expect(within(form).getByText(against)).toBeTruthy()
    expect((flag as HTMLSelectElement).value).toBe('high')
    fireEvent.change(flag, { target: { value: 'low' } })
    expect(within(form).queryByText(against)).toBeNull()
  })

  it('says the flag in the confirmation', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    keys(within(form).getByRole('textbox', { name: 'Numeric value' }), '7.1')
    keys(within(form).getByRole('textbox', { name: 'Unit' }), 'g/dL')
    keys(within(form).getByRole('textbox', { name: /^Reference range/ }), '12-16')
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    expect((await screen.findByRole('dialog', { name: 'Record result, not yet verified' })).textContent).toContain('? Flag: Low.')
  })
  // The line in the form is out of sight while the range or the unit is typed, and they are the last boxes.
  it.each([['7.5', '4000-11000', '/uL', COUNTED], ['7.1', 'see note', 'g/dL', 'This reference range can’t be read as numbers, so no flag was set. Choose one.']])('says there why %s against %s gets no flag', async (number, range, unit, why) => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    keys(within(form).getByRole('textbox', { name: 'Numeric value' }), number)
    keys(within(form).getByRole('textbox', { name: /^Reference range/ }), range)
    keys(within(form).getByRole('textbox', { name: 'Unit' }), unit)
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    const name = 'Record result, not yet verified'
    expect((await screen.findByRole('dialog', { name })).textContent).toContain(`? Flag: Not set. ${why}`)
    fireEvent.click(within(screen.getByRole('dialog', { name })).getByRole('button', { name: 'Cancel' }))
    fireEvent.change(within(form).getByRole('combobox', { name: 'Abnormal flag' }), { target: { value: 'low' } })
    fireEvent.click(within(form).getByRole('button', { name }))
    const text = (await screen.findByRole('dialog', { name })).textContent
    expect(text).toContain('? Flag: Low.')
    expect(text).not.toContain(why)
  })

  it('a text of two lines, taken for a number, is shown as it is refused', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    const pick = (name: string) => fireEvent.click(within(within(form).getByRole('radiogroup', { name: 'Result type' })).getByRole('radio', { name }))
    pick('Text')
    fireEvent.change(within(form).getByRole('textbox', { name: 'Text value' }), { target: { value: '7\n1' } })
    pick('Numeric')
    expect((within(form).getByRole('textbox', { name: 'Numeric value' }) as HTMLInputElement).value).toBe('7 1')
    pick('Text')
    expect((within(form).getByRole('textbox', { name: 'Text value' }) as HTMLTextAreaElement).value).toBe('7\n1')
  })

  it('asks for a text result before saving it', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    fireEvent.click(within(within(form).getByRole('radiogroup', { name: 'Result type' })).getByRole('radio', { name: 'Text' }))
    const value = within(form).getByRole('textbox', { name: 'Text value' })
    expect(value.id).toBe('lab-value-execution-1')
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    expect(await refusalOf(value)).toBe('Enter the text result.')
    expect(document.activeElement).toBe(value)
    expect(api.enterLabResult).not.toHaveBeenCalled()
  })

  it('confirms a text result typed one value per line as it was typed, one line per break', async () => {
    const counted = 'Haemoglobin 12.1 g/dL\nWBC 6.2 x10^9/L'
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    api.enterLabResult.mockResolvedValue(draftResult())
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    fireEvent.click(within(within(form).getByRole('radiogroup', { name: 'Result type' })).getByRole('radio', { name: 'Text' }))
    fireEvent.change(within(form).getByRole('textbox', { name: 'Text value' }), { target: { value: counted } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    const sheet = await screen.findByRole('dialog', { name: 'Record result, not yet verified' })
    const shown = within(sheet).getByText(text => text === counted, { normalizer: text => text })
    expect(shown.className).toMatch(/\bwhitespace-pre-line\b/)
    await answerSheet('Record result, not yet verified', 'Record result, not yet verified')
    expect(api.enterLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, expect.anything(), expect.objectContaining({ resultType: 'text', textValue: counted }))
  })

  it('confirms a number as before', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: '7.1' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Unit' }), { target: { value: 'g/dL' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    const sheet = await screen.findByRole('dialog', { name: 'Record result, not yet verified' })
    expect(within(sheet).getByText('7.1 g/dL').className).not.toMatch(/whitespace-pre/)
  })

  // Parity 3.3-68: classic's labels (Operations.tsx ResultEntry), with the confirm and the required unit kept (Q142 B).
  it('parity 3.3-68: the save step says what classic says, and keeps the confirm and the required unit', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    api.enterLabResult.mockResolvedValue(draftResult())
    await openReceived()
    const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
    const kinds = within(form).getByRole('radiogroup', { name: 'Result type' })
    expect(within(kinds).getAllByRole('radio').map(radio => radio.textContent)).toEqual(['Numeric', 'Text'])
    for (const name of ['Numeric value', 'Unit', 'Abnormal flag']) expect(within(form).getByLabelText(name)).toBeTruthy()
    expect(within(form).getByRole('textbox', { name: /^Reference range/ })).toBeTruthy()
    for (const old of [/^Result$/, /^Normal range/, /^Flag$/, 'Save result', 'Kind of result']) expect(within(form).queryByText(old)).toBeNull()
    expect(form.textContent).not.toMatch(/unverified/i)
    fireEvent.click(within(kinds).getByRole('radio', { name: 'Text' }))
    expect(within(form).getByRole('textbox', { name: 'Text value' })).toBeTruthy()
    fireEvent.click(within(kinds).getByRole('radio', { name: 'Numeric' }))
    fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: '7.1' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    // Q142 B: a number still needs its unit, and the save is still confirmed against the patient.
    expect(await refusalOf(within(form).getByRole('textbox', { name: 'Unit' }))).toBe('Enter the unit, like g/dL or mmol/L.')
    fireEvent.change(within(form).getByRole('textbox', { name: 'Unit' }), { target: { value: 'g/dL' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record result, not yet verified' }))
    const sheet = await screen.findByRole('dialog', { name: 'Record result, not yet verified' })
    expect(within(sheet).getByRole('region', { name: `Patient: ${MASKED}` })).toBeTruthy()
    expect(api.enterLabResult).not.toHaveBeenCalled()
    await answerSheet('Record result, not yet verified', 'Record result, not yet verified')
    expect(api.enterLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, expect.anything(),
      { resultType: 'numeric', numericValue: 7.1, unit: 'g/dL', abnormalFlag: 'unknown' })
  })

  it('waits for someone who can enter results', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await openReceived(PROCESSING.filter(permission => permission !== 'lab.result.enter'))
    expect(within(stageCard()).getByText('Waiting for someone who can enter results.')).toBeTruthy()
  })

  // Verify and release are two actions, as on today's Laboratory page: each its own request, its own permission and
  // its own typed reason, so the audit says why each was done.
  it('verifies a draft result on its own, with its own typed reason, confirmed, and releases nothing with it', async () => {
    const result = draftResult()
    api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
    api.verifyLabResult.mockResolvedValue(verifiedResult())
    const card = await openReceived()
    // Classic's status words (result.status with '_' as a space), saying "not verified", never "unverified" (parity row 10).
    expect(within(card).getByText('Entered, not verified')).toBeTruthy()
    expect(within(card).getByText('7.1')).toBeTruthy()
    // The saved value uses the form's word, classic's 'Reference range', so the screen names the field one way.
    expect(within(card).getByText('Reference range 12.0-15.5')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Normal range/)
    // Even to a member who may also release, a draft offers only Verify.
    expect(within(card).queryByRole('button', { name: /release/i })).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
    expect(within(sheet).getByRole('region', { name: `Patient: ${MASKED}` })).toBeTruthy()
    // Classic's sentences (Operations.tsx ResultGovernance), with nothing added (parity row 10).
    expect(within(sheet).getByText(/^Verify version 1 /).textContent).toBe('Verify version 1 after independent review.')
    expect(within(sheet).getByText(/^The person who entered it cannot verify it\./).textContent).toBe('The person who entered it cannot verify it.')
    expect(within(sheet).queryByText(/separate step/)).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' }))
    const reason = within(sheet).getByRole('textbox', { name: 'Verification reason' })
    expect(await refusalOf(reason)).toBe('Enter a reason for this decision.')
    expect(document.activeElement).toBe(reason)
    expect(reason.id).toBe('lab-verify-reason-execution-1')
    expect(api.verifyLabResult).not.toHaveBeenCalled()
    fireEvent.change(reason, { target: { value: ' Independent review ' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
    expect(await screen.findByText('This exact result version was verified.')).toBeTruthy()
    expect(api.verifyLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, result, 'Independent review')
    expect(api.releaseLabResult).not.toHaveBeenCalled()
  })

  it('releases a verified result on its own, with its own typed reason, confirmed, and says it was released, in classic’s words', async () => {
    const result = verifiedResult()
    api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
    api.releaseLabResult.mockResolvedValue(publishedResult())
    const card = await openReceived()
    expect(within(card).getByText('Verified, not released')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /verify/i })).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Release result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Release result version' })
    expect(within(sheet).getByRole('region', { name: `Patient: ${MASKED}` })).toBeTruthy()
    // Classic's sentence (Operations.tsx ResultGovernance), and no line of its own under it (parity row 10).
    expect(within(sheet).getByText(/^Release verified version 1 /).textContent).toBe('Release verified version 1 to authorized readers.')
    expect(within(sheet).queryByText('A wrong result can be corrected; every version is kept.')).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Release result version' }))
    const reason = within(sheet).getByRole('textbox', { name: 'Release reason' })
    expect(await refusalOf(reason)).toBe('Enter a reason for this decision.')
    expect(document.activeElement).toBe(reason)
    expect(reason.id).toBe('lab-release-reason-execution-1')
    expect(api.releaseLabResult).not.toHaveBeenCalled()
    fireEvent.change(reason, { target: { value: ' Reviewed for release ' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Release result version' })) })
    expect(await screen.findByText('This exact verified result version was released.')).toBeTruthy()
    expect(api.verifyLabResult).not.toHaveBeenCalled()
    expect(api.releaseLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, result, 'Reviewed for release')
  })

  it('releases in a second action once verified, with a reason typed for the release, not the verification’s', async () => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution({ result: draftResult() })] })
      .mockResolvedValue({ items: [execution({ result: verifiedResult() })] })
    api.verifyLabResult.mockResolvedValue(verifiedResult())
    api.releaseLabResult.mockResolvedValue(publishedResult())
    await openReceived()
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Verify result version' }))
    const verifying = await screen.findByRole('dialog', { name: 'Verify result version' })
    fireEvent.change(within(verifying).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Independent review' } })
    await act(async () => { fireEvent.click(within(verifying).getByRole('button', { name: 'Verify result version' })) })
    // The record is read again, and the verified result waits for its own release.
    const release = await within(stageCard()).findByRole('button', { name: 'Release result version' })
    expect(api.releaseLabResult).not.toHaveBeenCalled()
    fireEvent.click(release)
    const releasing = await screen.findByRole('dialog', { name: 'Release result version' })
    const reason = within(releasing).getByRole('textbox', { name: 'Release reason' }) as HTMLTextAreaElement
    expect(reason.value).toBe('')
    fireEvent.change(reason, { target: { value: 'Ready for the clinic' } })
    await act(async () => { fireEvent.click(within(releasing).getByRole('button', { name: 'Release result version' })) })
    expect(await screen.findByText('This exact verified result version was released.')).toBeTruthy()
    expect(api.verifyLabResult.mock.calls).toEqual([[DEMO_LABORATORY_ID, draftResult(), 'Independent review']])
    expect(api.releaseLabResult.mock.calls).toEqual([[DEMO_LABORATORY_ID, verifiedResult(), 'Ready for the clinic']])
  })

  it('verifies without lab.result.release, and leaves the release to someone who can', async () => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution({ result: draftResult() })] })
      .mockResolvedValue({ items: [execution({ result: verifiedResult() })] })
    api.verifyLabResult.mockResolvedValue(verifiedResult())
    await openReceived(PROCESSING.filter(permission => permission !== 'lab.result.release'))
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Verify result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Review' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
    expect(await screen.findByText('This exact result version was verified.')).toBeTruthy()
    expect(await within(stageCard()).findByText('Waiting for someone who can release results.')).toBeTruthy()
    expect(within(stageCard()).queryByRole('button', { name: /release/i })).toBeNull()
    expect(api.releaseLabResult).not.toHaveBeenCalled()
  })

  it('waits for someone who can verify a draft result, even for a member who may release', async () => {
    const canRelease = PROCESSING.filter(permission => permission !== 'lab.result.verify')
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    const card = await openReceived(canRelease)
    expect(within(card).getByText('Waiting for someone who can verify results.')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /verify|release/i })).toBeNull()
  })

  it('offers Release with lab.result.release alone, without lab.result.verify', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: verifiedResult() })] })
    const card = await openReceived(PROCESSING.filter(permission => permission !== 'lab.result.verify'))
    expect(within(card).getByRole('button', { name: 'Release result version' })).toBeTruthy()
  })

  it('waits for someone who can release a verified result', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: verifiedResult() })] })
    const card = await openReceived(PROCESSING.filter(permission => permission !== 'lab.result.release'))
    expect(within(card).getByText('Waiting for someone who can release results.')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /release/i })).toBeNull()
  })

  it.each([
    // Classic's words (Operations.tsx ResultGovernance, errorText): the words every page shares for the status, else its sentence.
    ['a version conflict', problem(409, 'LAB_RESULT_VERSION_CONFLICT', 'Lab result version 1 is stale for result-1'),
      'Error: This was changed somewhere else. Refresh the page and try again.'],
    ['a closed order from another facility', problem(409, 'ORDER_ROUTE_CLOSED', 'Order route 9C1B2D3E is closed'),
      'Error: This order from another facility is closed: it was cancelled, or its time for work has ended, so nothing more can be '
      + 'recorded on it. Refresh the list.'],
    // Only on an order from another facility does a 404 for writing mean the order closed (see 'work from another facility').
    ['a missing result on this laboratory’s own work', problem(404, 'LAB_RESULT_NOT_FOUND', 'Lab result result-1 was not found'),
      'Error: We couldn’t find what you were looking for. It may have been moved or removed.'],
    // No answer came: classic's offline and timeout words.
    ['a lost connection', new HidApiError(0, 'We could not reach the service. Check your connection and try again.', { code: 'NETWORK_ERROR' }),
      'Error: We couldn’t reach Health ID. Check your connection and try again.'],
    ['a timeout', new HidApiError(408, 'The request timed out.', { code: 'REQUEST_TIMEOUT' }),
      'Error: This is taking too long. Check your connection and try again.'],
  ])('says a refused release (%s) in the page’s own words, never the service’s', async (_, refusal, said) => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: verifiedResult() })] })
    api.releaseLabResult.mockRejectedValue(refusal)
    const card = await openReceived()
    fireEvent.click(within(card).getByRole('button', { name: 'Release result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Release result version' })
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Release reason' }), { target: { value: 'Reviewed' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Release result version' })) })
    await waitFor(() => expect(alertsIn(card)).toEqual([said]))
    expect(document.body.textContent).not.toContain(refusal.message)
    expect(document.body.textContent).not.toContain(refusal.code)
  })

  it('offers to correct a released result only with lab.result.revise-released', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: publishedResult() })] })
    const card = await openReceived()
    expect(document.getElementById('lab-stage-title')?.textContent).toBe('Done')
    expect(within(card).queryByRole('button', { name: /^Correct/ })).toBeNull()
    expect(within(card).getByRole('link', { name: 'Give result' }).getAttribute('href')).toBe('/provider/laboratory/results/work-item-1')
  })

  it('records a correction of a released result as a new version, with its kind and reason, confirmed', async () => {
    const result = publishedResult()
    const done = execution({ result })
    api.labExecutions.mockResolvedValue({ items: [done] })
    api.correctLabResult.mockResolvedValue(draftResult({ currentVersion: 2 }))
    const card = await openReceived([...PROCESSING, 'lab.result.revise-released'])
    fireEvent.click(within(card).getByRole('button', { name: 'Correct: Hemoglobin' }))
    const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
    expect((within(form).getByRole('textbox', { name: 'Numeric value' }) as HTMLInputElement).value).toBe('7.1')
    fireEvent.click(within(form).getByRole('button', { name: 'Record new revision' }))
    const reason = within(form).getByRole('textbox', { name: 'Reason' })
    expect(await refusalOf(reason)).toBe('Explain the correction or amendment.')
    expect(document.activeElement).toBe(reason)
    expect(reason.id).toBe('lab-reason-execution-1')
    fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: '7.4' } })
    fireEvent.click(within(within(form).getByRole('radiogroup', { name: 'Revision type' })).getByRole('radio', { name: 'Amendment' }))
    fireEvent.change(reason, { target: { value: ' Transcription error ' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Record new revision' }))
    await answerSheet('Record new revision', 'Record new revision')
    expect(await screen.findByText('A new result revision was recorded, not yet verified.')).toBeTruthy()
    expect(api.correctLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, done, result,
      { resultType: 'numeric', numericValue: 7.4, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low' }, 'Transcription error', 'amendment')
  })

  /** Opens Correct on the result shown, types 7.4 and a reason, and records it. */
  async function correctTo74(card: HTMLElement) {
    press(within(card).getByRole('button', { name: 'Correct: Hemoglobin' }))
    const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: '7.4' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: ' Wrong tube read ' } })
    press(within(form).getByRole('button', { name: 'Record new revision' }))
    await answerSheet('Record new revision', 'Record new revision')
  }
  const TYPED = 'You typed: 7.4 g/dL\nReason: Wrong tube read'
  /** The same result once somebody else corrected it to 9.9. */
  const theirs = (result: LabResult): LabResult => ({ ...result, currentVersion: 2,
    revisions: [...result.revisions, revision({ version: 2, numericValue: 9.9, correctionReason: 'Recalibrated analyser' })] })

  it.each([
    ['at Check & release', draftResult(), theirs(draftResult())],
    ['at Done', publishedResult(), theirs({ ...publishedResult(), status: 'entered_unverified', verificationStatus: 'unverified' })],
  ])('closes a correction refused because a colleague corrected first, and keeps what was typed on the screen (%s)', async (_, before, after) => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution({ result: before })] }).mockResolvedValue({ items: [execution({ result: after })] })
    api.correctLabResult.mockRejectedValue(problem(412, 'VERSION_CONFLICT', 'Lab result version 1 is stale'))
    await correctTo74(await openReceived([...PROCESSING, 'lab.result.revise-released']))
    const said = await screen.findByText(CHANGED_FIRST)
    expect(said.closest('[role="alert"]')?.textContent).toContain(TYPED)
    // No form is left to record 7.4, or the first value, over the colleague's correction.
    expect(screen.queryByRole('form', { name: 'Correct result: Hemoglobin' })).toBeNull()
    expect(within(stageCard()).getByText('9.9')).toBeTruthy()
    // Correct opens it on what is recorded now.
    press(within(stageCard()).getByRole('button', { name: 'Correct: Hemoglobin' }))
    expect((screen.getByRole('textbox', { name: 'Numeric value' }) as HTMLInputElement).value).toBe('9.9')
    expect(api.correctLabResult).toHaveBeenCalledTimes(1)
  })

  it('keeps the correction open, with its words, when it is refused and nothing changed', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    api.correctLabResult.mockRejectedValue(problem(412, 'VERSION_CONFLICT', 'Lab result version 1 is stale'))
    await correctTo74(await openReceived([...PROCESSING, 'lab.result.revise-released']))
    await waitFor(() => expect(api.labExecutions).toHaveBeenCalledTimes(2))
    const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
    expect((within(form).getByRole('textbox', { name: 'Numeric value' }) as HTMLInputElement).value).toBe('7.4')
    expect(alertsIn(form)).toEqual([`Error: ${SAID_CHANGED}`])
    expect(screen.queryByText(/^This request/)).toBeNull()
  })

  it('keeps on the screen a first result that a colleague entered before', async () => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution()] }).mockResolvedValue({ items: [execution({ result: draftResult() })] })
    api.enterLabResult.mockRejectedValue(problem(412, 'VERSION_CONFLICT', 'This test already has a result'))
    const card = await openReceived()
    const form = within(card).getByRole('form', { name: /Hemoglobin/ })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: '7.4' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Unit' }), { target: { value: 'g/dL' } })
    fireEvent.change(within(form).getByRole('textbox', { name: /^Reference range/ }), { target: { value: '12-16' } })
    fireEvent.change(within(form).getByRole('combobox', { name: 'Abnormal flag' }), { target: { value: 'critical_candidate' } })
    fireEvent.submit(form)
    const sheet = await screen.findByRole('dialog')
    await act(async () => { fireEvent.click(within(sheet).getAllByRole('button').at(-1)!) })
    const said = await screen.findByText(CHANGED_FIRST)
    const words = () => screen.queryByText(/^You typed: /)?.textContent
    const ALL = 'You typed: 7.4 g/dL\nReference range: 12-16\nFlag: Possibly critical'
    expect(said.closest('[role="alert"]')?.textContent).toContain(ALL)
    expect(within(stageCard()).getByText('7.1')).toBeTruthy()
    // It stays while other steps are refused, for whatever reason, and goes once one is recorded.
    for (const refusal of [problem(429, 'RATE_LIMITED', 'Too many requests'), problem(412, 'VERSION_CONFLICT', 'Stale'), null]) {
      if (refusal) api.verifyLabResult.mockRejectedValueOnce(refusal)
      else api.verifyLabResult.mockResolvedValue(verifiedResult())
      fireEvent.click(within(stageCard()).getByRole('button', { name: 'Verify result version' }))
      const check = await screen.findByRole('dialog', { name: 'Verify result version' })
      expect(words()).toBe(ALL)
      fireEvent.change(within(check).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Review' } })
      await act(async () => { fireEvent.click(within(check).getByRole('button', { name: 'Verify result version' })) })
    }
    await waitFor(() => expect(words()).toBeUndefined())
  })

  it.each([
    ['the request', () => { api.labAccession.mockRejectedValueOnce(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })) }, 'Try again'],
    ['its results', () => { api.labExecutions.mockRejectedValueOnce(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })) }, 'Refresh'],
  ])('keeps on the screen a correction whose answer never came, when %s couldn’t be read just after either', async (_, down, button) => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    api.correctLabResult.mockImplementation(async () => { down(); throw new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }) })
    await correctTo74(await openReceived([...PROCESSING, 'lab.result.revise-released']))
    const again = await screen.findByRole('button', { name: button })
    // Nothing of a result is shown while access to it can't be checked.
    expect(document.body.textContent).not.toMatch(/You typed|7\.4|7\.1/)
    await act(async () => { fireEvent.click(again) })
    expect((await screen.findByText(/^You typed: /)).textContent).toBe(TYPED)
    // The request reads as it was, so nothing says that it changed; only that this may not be saved.
    expect(screen.getByRole('alert').textContent).toContain(TYPED_BEFORE)
    expect(screen.queryByText(/^This request/)).toBeNull()
    expect(within(stageCard()).getAllByText('7.1').length).toBeGreaterThan(0)
  })

  it('says of a correction only what was typed, and nothing where the saved value was only emptied', async () => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution({ result: draftResult() })] })
      .mockResolvedValue({ items: [execution({ result: theirs(draftResult()) })] })
    const card = await openReceived([...PROCESSING, 'lab.result.revise-released'])
    const verify = async () => {
      press(within(stageCard()).getByRole('button', { name: 'Verify result version' }))
      const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
      fireEvent.change(within(sheet).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Review' } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
    }
    // Only a reason was typed: the saved 7.1 isn't said to have been.
    press(within(card).getByRole('button', { name: 'Correct: Hemoglobin' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason' }), { target: { value: 'Wrong tube' } })
    api.verifyLabResult.mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT', 'Stale'))
    await verify()
    expect((await screen.findByText(/^You typed: /)).textContent).toBe('You typed:\nReason: Wrong tube')
    // Nothing was typed: the value only emptied, another result type opened and left, the saved flag chosen again.
    press(within(stageCard()).getByRole('button', { name: 'Correct: Hemoglobin' }))
    const flag = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Abnormal flag' })
    const savedFlag = flag.value
    for (const value of ['critical_candidate', savedFlag]) fireEvent.change(flag, { target: { value } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Numeric value' }), { target: { value: '' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Text' }))
    api.verifyLabResult.mockResolvedValue(verifiedResult())
    api.labExecutions.mockResolvedValue({ items: [execution({ result: verifiedResult() })] })
    await verify()
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Correct result: Hemoglobin' })).toBeNull())
    expect(screen.queryByText(/You typed/)).toBeNull()
  })

  it('keeps an earlier correction in words beside what was typed after it', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    const down = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })
    api.correctLabResult.mockImplementation(async () => { api.labExecutions.mockRejectedValueOnce(down()); throw down() })
    await correctTo74(await openReceived([...PROCESSING, 'lab.result.revise-released']))
    const refresh = async () => { await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Refresh' })) }) }
    await refresh()
    expect((await screen.findByText(/^You typed: /)).textContent).toBe(TYPED)
    // The form opens again on the saved result. The same words are said once, others below them.
    for (const [value, said] of [['7.4', TYPED], ['7.5', `${TYPED}\nYou typed: 7.5 g/dL\nReason: Wrong tube read`]] as const) {
      const form = screen.queryByRole('form', { name: 'Correct result: Hemoglobin' })
        ?? (press(within(stageCard()).getByRole('button', { name: 'Correct: Hemoglobin' })), screen.getByRole('form', { name: 'Correct result: Hemoglobin' }))
      fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value } })
      fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Wrong tube read' } })
      press(within(form).getByRole('button', { name: 'Record new revision' }))
      await answerSheet('Record new revision', 'Record new revision')
      await refresh()
      expect((await screen.findByText(/^You typed: /)).textContent).toBe(said)
    }
  })

  it('keeps a first result whose second save was under way as the first one’s read failed', async () => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution()] })
    const second = deferred<never>()
    const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })
    const read = deferred<never>()
    api.enterLabResult.mockImplementationOnce(async () => { api.labExecutions.mockReturnValueOnce(read.promise); throw lost() }).mockReturnValueOnce(second.promise)
    const card = await openReceived()
    const form = within(card).getByRole('form', { name: 'Enter result: Hemoglobin' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: '7.4' } })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Unit' }), { target: { value: 'g/dL' } })
    for (let press = 0; press < 2; press += 1) {
      fireEvent.submit(form)
      const sheet = await screen.findByRole('dialog')
      await act(async () => { fireEvent.click(within(sheet).getAllByRole('button').at(-1)!) })
    }
    api.labExecutions.mockResolvedValue({ items: [execution()] })
    await act(async () => { read.reject(lost()) })
    await act(async () => { second.reject(lost()) })
    const refresh = screen.queryByRole('button', { name: 'Refresh' })
    if (refresh) await act(async () => { fireEvent.click(refresh) })
    expect((await screen.findByText(/^You typed: /)).textContent).toBe('You typed: 7.4 g/dL')
    expect(within(stageCard()).getByRole('form', { name: 'Enter result: Hemoglobin' })).toBeTruthy()
  })

  it('keeps what was typed for one test when another test of the request takes its form away, and names the test', async () => {
    const glucose = (fields: Record<string, unknown> = {}) => execution({ id: 'execution-2', test: { ...execution().test, name: 'Glucose' }, ...fields })
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() }), glucose({ result: { ...draftResult(), id: 'result-2' } })] })
    api.correctLabResult.mockRejectedValueOnce(problem(429, 'RATE_LIMITED', 'Too many requests'))
    const card = await openReceived([...PROCESSING, 'lab.result.revise-released'])
    await correctTo74(card)
    expect(screen.queryByText(/You typed: /)).toBeNull()
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Correct: Glucose' }))
    expect(screen.getByText(/You typed: /).textContent).toBe(`Hemoglobin\n${TYPED}`)
    // A step on the other test leaves it; a correction given up says nothing of its own.
    fireEvent.click(within(screen.getByRole('form', { name: 'Correct result: Glucose' })).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText(/You typed: /).textContent).toBe(`Hemoglobin\n${TYPED}`)
  })

  it('says nothing more of a correction that was refused and then given up', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    api.correctLabResult.mockRejectedValue(problem(429, 'RATE_LIMITED', 'Too many requests'))
    const card = await openReceived([...PROCESSING, 'lab.result.revise-released'])
    await correctTo74(card)
    fireEvent.click(within(screen.getByRole('form', { name: 'Correct result: Hemoglobin' })).getByRole('button', { name: 'Cancel' }))
    api.labExecutions.mockResolvedValue({ items: [execution({ result: theirs(draftResult()) })] })
    api.verifyLabResult.mockRejectedValue(problem(412, 'VERSION_CONFLICT', 'Stale'))
    fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
    const check = await screen.findByRole('dialog', { name: 'Verify result version' })
    fireEvent.change(within(check).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Review' } })
    await act(async () => { fireEvent.click(within(check).getByRole('button', { name: 'Verify result version' })) })
    expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
    expect(screen.queryByText(/^You typed: /)).toBeNull()
  })

  it.each([
    ['Start execution', [], 'startLabExecution'],
    ['Complete execution', [execution({ status: 'in_progress', completedAt: null, version: 1 })], 'completeLabExecution'],
  ] as const)('keeps focus on “%s” when it is refused and nothing changed, so that pressing again doesn’t print a label', async (name, items, call) => {
    api.labExecutions.mockResolvedValue({ items: [...items] })
    const answered = deferred<never>()
    api[call].mockReturnValue(answered.promise)
    const card = await openReceived()
    if (name === 'Start execution') fireEvent.change(within(card).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Routine' } })
    const button = within(card).getByRole('button', { name }) as HTMLButtonElement
    press(button)
    await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'))
    // Disabled, a browser would take focus away from it.
    expect(button.disabled).toBe(false)
    await act(async () => { answered.reject(problem(412, 'VERSION_CONFLICT', 'Stale')) })
    await waitFor(() => expect(api.labExecutions).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(alertsIn(stageCard())).toEqual([`Error: ${SAID_CHANGED}`]))
    expect(document.activeElement).toBe(button)
  })

  it('a correction works the flag out again where the number and its range gave it, and keeps one chosen by hand', async () => {
    const corrected = async (stored: Partial<LabResultRevision>, number: string, range?: string) => {
      const result = publishedResult()
      const [first] = result.revisions
      api.labExecutions.mockResolvedValue({ items: [execution({ result: { ...result, revisions: [{ ...first!, referenceRange: '12.0-15.5', ...stored }] } })] })
      api.correctLabResult.mockClear()
      api.correctLabResult.mockResolvedValue(draftResult({ currentVersion: 2 }))
      const card = await openReceived([...PROCESSING, 'lab.result.revise-released'])
      fireEvent.click(within(card).getByRole('button', { name: 'Correct: Hemoglobin' }))
      const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
      fireEvent.change(within(form).getByRole('textbox', { name: 'Numeric value' }), { target: { value: number } })
      if (range) fireEvent.change(within(form).getByRole('textbox', { name: /^Reference range/ }), { target: { value: range } })
      fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Typed wrongly' } })
      fireEvent.click(within(form).getByRole('button', { name: 'Record new revision' }))
      await answerSheet('Record new revision', 'Record new revision')
      const { abnormalFlag } = api.correctLabResult.mock.calls.at(-1)![3] as { abnormalFlag: string }
      cleanup()
      return abnormalFlag
    }
    expect(await corrected({ numericValue: 71, abnormalFlag: 'high' }, '7.1')).toBe('low')
    expect(await corrected({ numericValue: 7.1, abnormalFlag: 'low' }, '13')).toBe('normal')
    expect(await corrected({ numericValue: 7.1, abnormalFlag: 'critical_candidate' }, '7.2')).toBe('critical_candidate')
    expect(await corrected({ numericValue: 7.1, abnormalFlag: 'normal' }, '7.2')).toBe('normal')
    expect(await corrected({ numericValue: 7.1, referenceRange: '12,000-15,000', abnormalFlag: 'unknown' }, '7.1', '12-15')).toBe('low')
  })

  const UNCHECKED = 'This reference range can’t be read as numbers. Check that this flag is right.'
  const COUNTED_SAVED = 'This number and its range look counted differently, like 250000 and 150-400 x10^3. Check that this flag is right.'
  const EARLIER = 'This flag was saved with the earlier result. Check that it is still right.'
  const GONE = 'The earlier flag was taken off. Choose one if the result is abnormal.'
  const UNREAD = 'This reference range can’t be read as numbers, so no flag was set. Choose one.'
  it.each<[string, Partial<LabResultRevision>, { number?: string; range?: string; text?: string; unit?: string }, string, string | null]>([
    ['not opened further, its range unreadable', { numericValue: 250000, referenceRange: '150,000-400,000', abnormalFlag: 'high' }, {}, 'high', UNCHECKED],
    ['the number changed, its range unreadable', { numericValue: 90000, referenceRange: '>150,000', abnormalFlag: 'normal' }, { number: '95000' }, 'unknown', UNREAD],
    ['its range put right', { numericValue: 250000, referenceRange: '150,000-400,000', abnormalFlag: 'high' }, { range: '150000-400000' }, 'normal', 'Set from the reference range. You can change it.'],
    ['the number changed, the small figure of its range lost', { numericValue: 250, referenceRange: '150-400 109/L', abnormalFlag: 'normal' }, { number: '25' }, 'low', 'Set from the reference range. You can change it.'],
    ['typed in full, its range in thousands', { numericValue: 250000, unit: 'x10^3/uL', referenceRange: '150-400', abnormalFlag: 'high' }, {}, 'high', COUNTED_SAVED],
    ['typed in full, its range in thousands, then put right', { numericValue: 250000, unit: 'x10^3/uL', referenceRange: '150-400', abnormalFlag: 'high' }, { number: '250' }, 'normal', 'Set from the reference range. You can change it.'],
    ['typed in full, its range in thousands, only the unit put right', { numericValue: 90000, unit: '/ul', referenceRange: '150-400 x10^3', abnormalFlag: 'low' }, { unit: '/uL' }, 'low', COUNTED_SAVED],
    ['its range unreadable, only the unit put right', { numericValue: 90000, unit: '/ul', referenceRange: '150,000-400,000', abnormalFlag: 'low' }, { unit: '/uL' }, 'low', UNCHECKED],
    ['chosen by hand, its range unreadable', { numericValue: 90000, referenceRange: '>150,000', abnormalFlag: 'critical_candidate' }, { number: '95000' }, 'critical_candidate', UNCHECKED],
    ['chosen by hand, the number changed', { numericValue: 7.1, abnormalFlag: 'critical_candidate' }, { number: '9.1' }, 'critical_candidate', EARLIER],
    ['chosen by hand, nothing changed', { numericValue: 7.1, abnormalFlag: 'critical_candidate' }, {}, 'critical_candidate', null],
    ['chosen by hand without a range, the number changed', { numericValue: 7.1, referenceRange: null, abnormalFlag: 'low' }, { number: '17.1' }, 'low', EARLIER],
    ['given by its range, then written in words', { numericValue: 7.1, abnormalFlag: 'low' }, { text: 'Clotted' }, 'unknown', GONE],
    ['given by its range, which is taken out', { numericValue: 7.1, abnormalFlag: 'low' }, { range: '' }, 'unknown', GONE],
    ['no flag, then written in words', { numericValue: 7.1, referenceRange: null, abnormalFlag: 'unknown' }, { text: 'Clotted' }, 'unknown', null],
  ])('a saved flag never stays, or goes, without a word: %s', async (_, stored, change, flag, words) => {
    const result = publishedResult()
    api.labExecutions.mockResolvedValue({ items: [execution({ result: { ...result, revisions: [{ ...result.revisions[0]!, referenceRange: '12.0-15.5', ...stored }] } })] })
    const card = await openReceived([...PROCESSING, 'lab.result.revise-released'])
    fireEvent.click(within(card).getByRole('button', { name: 'Correct: Hemoglobin' }))
    const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
    if (change.number !== undefined) keys(within(form).getByRole('textbox', { name: 'Numeric value' }), change.number)
    if (change.unit !== undefined) keys(within(form).getByRole('textbox', { name: 'Unit' }), change.unit)
    if (change.range !== undefined) { const range = within(form).getByRole('textbox', { name: /^Reference range/ }); fireEvent.change(range, { target: { value: change.range } }); fireEvent.blur(range) }
    if (change.text !== undefined) {
      fireEvent.click(within(within(form).getByRole('radiogroup', { name: 'Result type' })).getByRole('radio', { name: 'Text' }))
      fireEvent.change(within(form).getByRole('textbox', { name: 'Text value' }), { target: { value: change.text } })
    }
    const box = within(form).getByRole('combobox', { name: 'Abnormal flag' }) as HTMLSelectElement
    expect(box.value).toBe(flag)
    expect(document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent ?? null).toBe(words)
  })

  it('reads the result history only when asked, under Preserved versions & amendments', async () => {
    const result = publishedResult()
    api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
    api.labResultHistory.mockResolvedValue({ ...result, revisions: [...result.revisions,
      revision({ version: 2, numericValue: 7.4, correctionReason: 'Transcription error' }),
      revision({ version: 3, numericValue: 7.5, verificationStatus: 'verified', releaseStatus: 'verified_not_released', correctionReason: 'Recalibrated analyser' })] })
    await openReceived()
    const history = cardOf(/^Preserved versions & amendments/)
    expect(within(history).getByText('Every version of this result is kept. View the history to read them.')).toBeTruthy()
    expect(api.labResultHistory).not.toHaveBeenCalled()
    const toggle = within(history).getByRole('button', { name: 'View result history' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('Hide result history')
    expect(await within(history).findByText('Version 1 · released')).toBeTruthy()
    expect(within(history).getByText('Version 2 · not released · Transcription error')).toBeTruthy()
    // Classic's RevisionList words ('verified not released', 'verified', 'unverified'), the same words as the check
    // badge above ('Verified, not released'), with 'Not verified' kept in place of 'unverified'.
    expect(within(history).getByText('Version 3 · verified, not released · Recalibrated analyser')).toBeTruthy()
    expect(within(history).getAllByText('Verification')).toHaveLength(3)
    expect(history.textContent).not.toMatch(/Normal range/)
    expect(within(history).getAllByText('Verified')).toHaveLength(2)
    expect(within(history).getByText('Not verified')).toBeTruthy()
    expect(within(history).queryByText(/checked/i)).toBeNull()
    expect(within(history).queryByText(/unverified/i)).toBeNull()
    expect(api.labResultHistory).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'result-1')
    fireEvent.click(within(history).getByRole('button', { name: 'Refresh history' }))
    await waitFor(() => expect(api.labResultHistory).toHaveBeenCalledTimes(2))
  })

  // Today's Laboratory page offers the history only with lab.result.released.read (the server refuses it otherwise).
  it('reads and shows the result history with lab.result.released.read alone, no step permission needed', async () => {
    const result = publishedResult()
    api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
    api.labResultHistory.mockResolvedValue(result)
    await openReceived([...ACCESSION, 'lab.execution.read', 'lab.result.released.read'])
    const history = cardOf(/^Preserved versions & amendments/)
    fireEvent.click(within(history).getByRole('button', { name: 'View result history' }))
    expect(await within(history).findByText('Version 1 · released')).toBeTruthy()
    expect(api.labResultHistory).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'result-1')
  })

  it('offers no result history, and never reads it, without lab.result.released.read', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: publishedResult() })] })
    api.labResultHistory.mockResolvedValue(publishedResult())
    const card = await openReceived(PROCESSING.filter(permission => permission !== 'lab.result.released.read'))
    // The result itself is still there to read: only its history is left out.
    expect(within(card).getByText('Hemoglobin')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /^Preserved versions & amendments/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'View result history' })).toBeNull()
    expect(screen.queryByText('Every version of this result is kept. View the history to read them.')).toBeNull()
    expect(screen.queryByText(/result history/i)).toBeNull()
    expect(api.labResultHistory).not.toHaveBeenCalled()
  })

  it('reads the record again when the history read is refused', async () => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution({ result: publishedResult() })] })
      .mockRejectedValue(problem(403, 'LAB_EXECUTION_ACCESS_DENIED', 'Lab execution/result access is not authorized'))
    api.labResultHistory.mockRejectedValue(problem(403, 'LAB_RESULT_ACCESS_DENIED', 'Lab result access is not authorized'))
    await openReceived()
    fireEvent.click(within(cardOf(/^Preserved versions & amendments/)).getByRole('button', { name: 'View result history' }))
    expect(await screen.findByText(DENIED)).toBeTruthy()
    expect(api.labExecutions).toHaveBeenCalledTimes(2)
  })

  it('hides every result and says access was denied when the tests’ read is refused', async () => {
    api.labExecutions.mockRejectedValue(problem(403, 'LAB_EXECUTION_ACCESS_DENIED', 'Lab execution/result access is not authorized'))
    await openReceived()
    expect(await screen.findByText(DENIED)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start execution' })).toBeNull()
    expect(within(stageCard()).getByRole('button', { name: 'Refresh' })).toBeTruthy()
  })

  it('says it is loading while the tests are read, and offers the step once they are', async () => {
    const pending = deferred<{ items: LabExecution[] }>()
    api.labExecutions.mockReturnValue(pending.promise)
    as(PROCESSING)
    api.labWorkItems.mockResolvedValue({ items: [workItem({ accessionId: 'accession-1', specimenStatuses: ['received'] })] })
    api.labAccession.mockResolvedValue(accession([specimen('received')]))
    renderPage()
    await openRecord()
    await waitFor(() => expect(api.labExecutions).toHaveBeenCalled())
    expect(within(stageCard()).getByRole('status').textContent).toBe('Loading…')
    expect(within(stageCard()).queryByRole('button', { name: 'Start execution' })).toBeNull()
    await act(async () => { pending.resolve({ items: [] }) })
    expect(await within(stageCard()).findByRole('button', { name: 'Start execution' })).toBeTruthy()
  })

  it('hides the values when a refused verify is followed by a refused re-read', async () => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution({ result: draftResult() })] })
      .mockRejectedValue(problem(403, 'LAB_EXECUTION_ACCESS_DENIED', 'Lab execution/result access is not authorized'))
    api.verifyLabResult.mockRejectedValue(problem(403, 'LAB_OPERATION_ACCESS_DENIED', 'Lab operation is not authorized'))
    const card = await openReceived()
    expect(within(card).getByText('7.1')).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Review' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
    expect(await screen.findByText(DENIED)).toBeTruthy()
    expect(screen.queryByText('7.1')).toBeNull()
    expect(api.labExecutions).toHaveBeenCalledTimes(2)
    expect(api.releaseLabResult).not.toHaveBeenCalled()
  })

  // The verify by the person who entered the result: refreshing never helps, so it says why and what does.
  it('does not read again for a check by the person who entered it (409), and says why and what to do', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    api.verifyLabResult.mockRejectedValue(problem(409, 'LAB_RESULT_VERIFIER_NOT_INDEPENDENT', 'Result verifier must be independent'))
    const card = await openReceived()
    fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Review' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
    await waitFor(() => expect(alertsIn(card)).toEqual(['Error: You entered this result, so someone else at your lab must check it. '
      + 'If you work alone, ask your administrator to add another laboratory person.']))
    expect(document.body.textContent).not.toContain('Result verifier must be independent')
    expect(document.body.textContent).not.toContain('LAB_RESULT_VERIFIER_NOT_INDEPENDENT')
    expect(api.labExecutions).toHaveBeenCalledTimes(1)
    expect(api.releaseLabResult).not.toHaveBeenCalled()
    expect(within(card).getByText('7.1')).toBeTruthy()
  })

  it('shows the check a colleague did first instead of the values as they were, and says so', async () => {
    api.labExecutions.mockResolvedValueOnce({ items: [execution({ result: draftResult() })] })
      .mockResolvedValue({ items: [execution({ result: verifiedResult() })] })
    api.verifyLabResult.mockRejectedValue(problem(412, 'VERSION_CONFLICT', 'This result is already checked'))
    const card = await openReceived()
    fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Review' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
    expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
    expect(within(stageCard()).queryByRole('button', { name: 'Verify result version' })).toBeNull()
    expect(document.body.textContent).not.toContain('This result is already checked')
    expect(api.labExecutions).toHaveBeenCalledTimes(2)
    expect(api.releaseLabResult).not.toHaveBeenCalled()
  })

  it('asks for a check’s reason of 3 characters or more, which Lab keeps, before sending it', async () => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    const card = await openReceived()
    fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
    const reason = within(sheet).getByRole('textbox', { name: 'Verification reason' })
    fireEvent.change(reason, { target: { value: ' OK ' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' }))
    expect(await refusalOf(reason)).toBe('Write at least 3 characters.')
    expect(api.verifyLabResult).not.toHaveBeenCalled()
  })

  it.each([
    ['one that covers both the person who entered it and a result no longer waiting (409)',
      problem(409, 'LAB_RESULT_NOT_VERIFIABLE', 'Result verifier must be independent and result must be eligible'),
      'Error: Decision could not be recorded. Refresh before retrying.'],
    // Lab's answer today for the person who entered it (docs/BACKEND_OWNER_HANDOFF.md A12): classic's words for a 500.
    ['a server error (500)', problem(500, 'INTERNAL_SERVER_ERROR', 'Result verifier must be independent and result must be eligible'),
      'Error: Health ID isn’t available right now. Please try again in a few minutes.'],
  ])('says a refused verify (%s) in the page’s own words, never the service’s', async (_, refusal, said) => {
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    api.verifyLabResult.mockRejectedValue(refusal)
    const card = await openReceived()
    fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Verification reason' }), { target: { value: 'Review' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
    await waitFor(() => expect(alertsIn(stageCard())).toEqual([said]))
    expect(document.body.textContent).not.toContain(refusal.message)
    expect(document.body.textContent).not.toContain(refusal.code)
    expect(api.releaseLabResult).not.toHaveBeenCalled()
  })

  // One-person lab (owner decision 33.3, hid-system 0187): Lab's result reads say whether the facility is a one-person lab
  // and whether the reader entered the version. With neither key, the step is today's.
  describe('one-person lab', () => {
    const SELF_HINT = 'You entered this result. Your lab works as a one-person lab, so you can check it yourself. Say why.'
    const mine = (onePersonLab: boolean | undefined, enteredByYou = true) => draftResult({
      ...(onePersonLab === undefined ? {} : { onePersonLab }), revisions: [revision({ enteredByYou })] })

    async function openSelfCheck() {
      const result = mine(true)
      api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
      const card = await openReceived()
      press(within(card).getByRole('button', { name: 'Check it yourself' }))
      const sheet = await screen.findByRole('dialog', { name: 'Check it yourself' })
      return { result, card, sheet, reason: within(sheet).getByRole('textbox', { name: 'Why you are checking it yourself' }) as HTMLTextAreaElement }
    }

    it('offers the person who entered it to check it themselves, with a reason of 10 to 500 characters sent exactly as typed', async () => {
      api.verifyLabResult.mockResolvedValue(verifiedResult())
      const { result, card, sheet, reason } = await openSelfCheck()
      expect(within(card).getByText(SELF_HINT)).toBeTruthy()
      expect(within(card).queryByRole('button', { name: 'Verify result version' })).toBeNull()
      expect(within(sheet).getByText(/^Check version 1 /).textContent).toBe(`Check version 1 of the Hemoglobin result for ${MASKED} yourself?`)
      // Classic's verify says nothing of the release step; neither does a self-check (parity row 10).
      expect(within(sheet).getByText(/^Your reason is kept with the check/).textContent)
        .toBe('Your reason is kept with the check, and the result’s history shows it was checked by the same scientist who entered it.')
      expect(reason.id).toBe('lab-self-check-reason-execution-1')
      expect(document.getElementById(reason.getAttribute('aria-describedby') ?? '')?.textContent)
        .toBe(`${SELF_HINT} 0 of 500 characters; at least 10.`)
      fireEvent.change(reason, { target: { value: '  Too short ' } })
      expect(document.getElementById('lab-self-check-reason-execution-1-hint')?.textContent).toContain('9 of 500 characters')
      fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' }))
      expect(await refusalOf(reason)).toBe('Enter a reason of 10 to 500 characters.')
      expect(api.verifyLabResult).not.toHaveBeenCalled()
      fireEvent.change(reason, { target: { value: ' Only scientist on duty tonight ' } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
      expect(await screen.findByText('You checked this result yourself. Your reason is recorded with it. Release it in the next step.')).toBeTruthy()
      expect(api.verifyLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, result, ' Only scientist on duty tonight ', { selfCheck: true })
      expect(api.releaseLabResult).not.toHaveBeenCalled()
    })

    it('tells the person who entered it, before they try, that a second person must check it at a two-person lab', async () => {
      api.labExecutions.mockResolvedValue({ items: [execution({ result: mine(false) })] })
      const card = await openReceived()
      expect(within(card).getByText(/^A second person must check this result\./).textContent)
        .toBe('A second person must check this result. You entered it, so a colleague who can verify results checks it.')
      expect(within(card).queryByRole('button', { name: /verify|check it yourself/i })).toBeNull()
      expect(within(card).queryByText(SELF_HINT)).toBeNull()
    })

    it.each([
      ['someone else entered it at a one-person lab', mine(true, false)],
      ['someone else entered it at a two-person lab', mine(false, false)],
      ['Lab sends neither key (an older image)', draftResult()],
    ])('keeps today’s verify when %s', async (_, result) => {
      api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
      api.verifyLabResult.mockResolvedValue(verifiedResult())
      const card = await openReceived()
      expect(within(card).queryByRole('button', { name: 'Check it yourself' })).toBeNull()
      expect(within(card).queryByText(/second person/)).toBeNull()
      fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
      const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
      fireEvent.change(within(sheet).getByRole('textbox', { name: 'Verification reason' }), { target: { value: ' Review ' } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
      expect(await screen.findByText('This exact result version was verified.')).toBeTruthy()
      // No self-check is asked: an image before 0187 would refuse the field.
      expect(api.verifyLabResult.mock.calls).toEqual([[DEMO_LABORATORY_ID, result, 'Review']])
    })

    it('treats an absent onePersonLab as off even when the version says the reader entered it', async () => {
      api.labExecutions.mockResolvedValue({ items: [execution({ result: mine(undefined) })] })
      const card = await openReceived()
      expect(within(card).getByRole('button', { name: 'Verify result version' })).toBeTruthy()
      expect(within(card).queryByText(/second person/)).toBeNull()
    })

    it.each([
      ['LAB_RESULT_SECOND_CHECK_REQUIRED', 409, 'Error: A second person must check this result.'],
      ['LAB_RESULT_SELF_CHECK_NOT_YOURS', 409, 'Error: Someone else entered this result; check it normally.'],
    ])('says a refused self-check (%s) in plain words on the step', async (code, status, said) => {
      api.verifyLabResult.mockRejectedValue(problem(status, code, 'Service words that are never shown'))
      const { card, sheet, reason } = await openSelfCheck()
      fireEvent.change(reason, { target: { value: 'Only scientist on duty tonight' } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
      await waitFor(() => expect(alertsIn(card)).toEqual([said]))
      expect(document.body.textContent).not.toContain('Service words that are never shown')
      expect(document.body.textContent).not.toContain(code)
    })

    it.each([
      ['LAB_RESULT_SELF_CHECK_REASON_REQUIRED', 409, 'You entered this result. Type why you are checking it yourself.'],
      ['LAB_RESULT_SELF_CHECK_REASON_INVALID', 400, 'The reason must be 10 to 500 characters.'],
    ])('says a refused reason (%s) at the reason, with the sheet still open', async (code, status, said) => {
      api.verifyLabResult.mockRejectedValue(problem(status, code, 'Service words that are never shown'))
      const { sheet, reason } = await openSelfCheck()
      fireEvent.change(reason, { target: { value: 'Only scientist on duty tonight' } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
      expect(await refusalOf(reason)).toBe(said)
      expect(screen.getByRole('dialog', { name: 'Check it yourself' })).toBeTruthy()
      expect(document.body.textContent).not.toContain(code)
    })

    it('says on the release step that the same scientist checked it', async () => {
      const result = draftResult({ status: 'verified_not_released', verificationStatus: 'verified', onePersonLab: true,
        revisions: [revision({ verificationStatus: 'verified', releaseStatus: 'verified_not_released', enteredByYou: true,
          checkedBySamePerson: true, selfCheckReason: 'Only scientist on duty tonight' })] })
      api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
      const card = await openReceived()
      expect(within(card).getByText('Checked by the same scientist who entered it.')).toBeTruthy()
      expect(within(card).getByRole('button', { name: 'Release result version' })).toBeTruthy()
    })

    it('does not say the person who entered it cannot verify it at a one-person lab, where they can', async () => {
      api.labExecutions.mockResolvedValue({ items: [execution({ result: mine(true, false) })] })
      const card = await openReceived()
      fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
      const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
      expect(within(sheet).getByText('Verify version 1 after independent review.')).toBeTruthy()
      expect(within(sheet).queryByText(/cannot verify it/)).toBeNull()
    })

    it.each([['off', mine(false, false)], ['not sent (an older image)', draftResult()]])('says it as today when the switch is %s', async (_, result) => {
      api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
      const card = await openReceived()
      fireEvent.click(within(card).getByRole('button', { name: 'Verify result version' }))
      expect(within(await screen.findByRole('dialog', { name: 'Verify result version' })).getByText('The person who entered it cannot verify it.')).toBeTruthy()
    })

    const TYPED = 'Only scientist on duty tonight'
    /** A result this person entered and checked, waiting to be released. */
    const checkedMyself = (onePersonLab: boolean | undefined, overrides: Partial<LabResultRevision> = {}, of: Partial<LabResult> = {}) => draftResult({
      status: 'verified_not_released', verificationStatus: 'verified', ...(onePersonLab === undefined ? {} : { onePersonLab }),
      revisions: [revision({ verificationStatus: 'verified', releaseStatus: 'verified_not_released', enteredByYou: true, checkedBySamePerson: true,
        selfCheckReason: TYPED, ...overrides })], ...of })
    const SECOND_REFUSED = 'One-person lab is switched off here. Someone else must release this result, because you entered and checked it.'
    const SECOND_RELEASE = `${SECOND_REFUSED} If you work alone, ask your administrator to turn One-person lab on again.`
    const RELEASE = { name: 'Release result version' }
    const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })
    /** How often a sentence is on the page. */
    const times = (words: string) => document.body.textContent!.split(words).length - 1
    const read = (result: LabResult) => ({ items: [execution({ result })] })

    async function checkMyself() {
      const opened = await openSelfCheck()
      fireEvent.change(opened.reason, { target: { value: TYPED } })
      await act(async () => { fireEvent.click(within(opened.sheet).getByRole('button', { name: 'Check it yourself' })) })
      return opened
    }
    async function openRelease(result: LabResult) {
      api.labExecutions.mockResolvedValueOnce(read(result))
      const card = await openReceived()
      return { card, release: async () => {
        press(within(card).getByRole('button', RELEASE))
        const sheet = await screen.findByRole('dialog', RELEASE)
        fireEvent.change(within(sheet).getByRole('textbox', { name: 'Release reason' }), { target: { value: 'Seen and right' } })
        await act(async () => { fireEvent.click(within(sheet).getByRole('button', RELEASE)) })
      } }
    }

    // The switch can change after the read: what may be done now is read again, and is not said as another person's step.
    it('reads the record again when a second person must check after all, so the self-check goes away', async () => {
      api.verifyLabResult.mockRejectedValue(problem(409, 'LAB_RESULT_SECOND_CHECK_REQUIRED', 'Service words that are never shown'))
      const { card, sheet, reason } = await openSelfCheck()
      api.labExecutions.mockResolvedValue(read(mine(false)))
      fireEvent.change(reason, { target: { value: TYPED } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
      expect((await within(card).findByText(/You entered it, so a colleague/)).textContent)
        .toBe('A second person must check this result. You entered it, so a colleague who can verify results checks it.')
      expect(within(card).queryByRole('button', { name: /verify|check it yourself/i })).toBeNull()
      expect(within(card).queryByText(SELF_HINT)).toBeNull()
      expect(times('A second person must check this result')).toBe(1)
      expect(times(CHANGED_FIRST)).toBe(0)
      expect(api.labExecutions).toHaveBeenCalledTimes(2)
      // The button that opened the sheet is gone: focus is where the work goes on, not lost.
      await waitFor(() => expect(document.activeElement?.id).toBe('lab-label-print'))
    })

    it('offers the ordinary check, once read again, when someone else entered the result', async () => {
      api.verifyLabResult.mockRejectedValue(problem(409, 'LAB_RESULT_SELF_CHECK_NOT_YOURS', 'Service words that are never shown'))
      const { card, sheet, reason } = await openSelfCheck()
      api.labExecutions.mockResolvedValue(read(mine(true, false)))
      fireEvent.change(reason, { target: { value: TYPED } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
      expect(await within(card).findByRole('button', { name: 'Verify result version' })).toBeTruthy()
      expect(alertsIn(card)).toEqual(['Error: Someone else entered this result; check it normally.'])
    })

    it('says that somebody else’s step came first when a refused self-check reads as checked', async () => {
      api.verifyLabResult.mockRejectedValue(problem(409, 'LAB_RESULT_SECOND_CHECK_REQUIRED', 'x'))
      const { sheet, reason } = await openSelfCheck()
      api.labExecutions.mockResolvedValue(read(checkedMyself(false, { checkedBySamePerson: false, selfCheckReason: null })))
      fireEvent.change(reason, { target: { value: TYPED } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
      expect(await screen.findByText(CHANGED_FIRST)).toBeTruthy()
      expect(within(stageCard()).getByRole('button', RELEASE)).toBeTruthy()
    })

    describe('a self-check whose answer never came', () => {
      it('says neither that it worked nor that it failed while the result is read again, and offers no second press', async () => {
        const pending = deferred<{ items: LabExecution[] }>()
        api.verifyLabResult.mockRejectedValue(lost())
        const { card, sheet, reason } = await openSelfCheck()
        api.labExecutions.mockReturnValue(pending.promise)
        fireEvent.change(reason, { target: { value: TYPED } })
        await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
        expect(within(card).getByText('Health ID did not confirm the check. Reading the result again…')).toBeTruthy()
        expect(within(card).queryByRole('button', { name: 'Check it yourself' })).toBeNull()
        expect(alertsIn(card)).toEqual([])
        expect(document.body.textContent).not.toMatch(/could not be recorded|not saved|You checked this result yourself/)
        await act(async () => { pending.resolve(read(checkedMyself(true))) })
        expect(await screen.findByText(MOVED_ON)).toBeTruthy()
        expect(within(stageCard()).getByText('Checked by the same scientist who entered it.')).toBeTruthy()
        expect(within(stageCard()).getByRole('button', RELEASE)).toBeTruthy()
        expect(document.body.textContent).not.toMatch(/did not confirm/)
      })

      it.each([
        ['no connection', lost()],
        ['a server error', problem(500, 'INTERNAL_ERROR', 'x')],
        ['the service down', problem(503, 'UPSTREAM_UNAVAILABLE', 'x')],
        ['an answer that can’t be read', new TypeError('x')],
      ])('says the result is still not checked once it reads so (%s), and keeps the reason typed for the next press', async (_, refusal) => {
        api.verifyLabResult.mockRejectedValueOnce(refusal).mockResolvedValue(checkedMyself(true))
        const { card } = await checkMyself()
        await waitFor(() => expect(alertsIn(card)).toEqual(['Error: Health ID did not confirm the check, and this result is still not checked. Check it again.']))
        expect(api.labExecutions).toHaveBeenCalledTimes(2)
        fireEvent.click(within(card).getByRole('button', { name: 'Check it yourself' }))
        const sheet = await screen.findByRole('dialog', { name: 'Check it yourself' })
        expect((within(sheet).getByRole('textbox') as HTMLTextAreaElement).value).toBe(TYPED)
        await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
        expect(api.verifyLabResult).toHaveBeenCalledTimes(2)
        expect(await screen.findByText(/^You checked this result yourself\./)).toBeTruthy()
        expect(document.body.textContent).not.toMatch(/did not confirm/)
      })

      it('says that it isn’t known when the result can’t be read again, until it is', async () => {
        const UNKNOWN = 'Health ID did not confirm the check of Hemoglobin, so it isn’t known whether it was recorded.'
        api.verifyLabResult.mockRejectedValue(lost())
        const { sheet, reason } = await openSelfCheck()
        api.labExecutions.mockRejectedValue(problem(503, 'UPSTREAM_UNAVAILABLE', 'x'))
        fireEvent.change(reason, { target: { value: TYPED } })
        await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
        expect(await screen.findByText(UNKNOWN)).toBeTruthy()
        expect(document.body.textContent).not.toMatch(/not checked|could not be recorded/)
        api.labExecutions.mockResolvedValue(read(mine(true)))
        fireEvent.click(within(stageCard()).getByRole('button', { name: 'Refresh' }))
        expect(await within(stageCard()).findByRole('button', { name: 'Check it yourself' })).toBeTruthy()
        expect(screen.queryByText(UNKNOWN)).toBeNull()
      })
    })

    describe('the release of a result the same person entered and checked', () => {
      it('is somebody else’s while the switch is off: said, with no release button', async () => {
        const { card } = await openRelease(checkedMyself(false))
        expect(within(card).getByText(SECOND_RELEASE)).toBeTruthy()
        expect(within(card).getByText('Checked by the same scientist who entered it.')).toBeTruthy()
        expect(within(card).queryByRole('button', RELEASE)).toBeNull()
        // It can still be corrected, which makes a version for someone else to check.
        expect(within(card).getByRole('button', { name: 'Correct: Hemoglobin' })).toBeTruthy()
      })

      it.each([
        ['the switch is on', checkedMyself(true)],
        ['Lab sends no switch', checkedMyself(undefined)],
        ['a second person checked it', checkedMyself(false, { checkedBySamePerson: false, selfCheckReason: null })],
        ['someone else entered and checked it', checkedMyself(false, { enteredByYou: false })],
        ['Lab says nothing of who (an older image)', verifiedResult()],
      ])('is offered as before when %s', async (_, result) => {
        const { card } = await openRelease(result)
        expect(within(card).getByRole('button', RELEASE)).toBeTruthy()
        expect(card.textContent).not.toContain('switched off')
      })

      it('says beside a correction that waits what the clinician still sees', async () => {
        const { card } = await openRelease(checkedMyself(false, { version: 2 }, { currentVersion: 2, currentReleasedVersion: 1 }))
        expect(within(card).getByText(SECOND_RELEASE)).toBeTruthy()
        expect(within(card).getByText('This corrects a result that was already released. Until this one is released, the clinician still sees the earlier result.')).toBeTruthy()
      })

      it('says it once, and offers no release, when the switch went off after the read', async () => {
        const { card, release } = await openRelease(checkedMyself(true))
        const pending = deferred<{ items: LabExecution[] }>()
        api.labExecutions.mockReturnValue(pending.promise)
        api.releaseLabResult.mockRejectedValue(problem(409, 'LAB_RESULT_SECOND_PERSON_RELEASE_REQUIRED', 'Service words that are never shown'))
        await release()
        expect(times(SECOND_REFUSED)).toBe(1)
        expect(within(card).queryByRole('button', RELEASE)).toBeNull()
        await act(async () => { pending.resolve(read(checkedMyself(false))) })
        await waitFor(() => expect(within(card).queryByText('Reading the result again…')).toBeNull())
        expect(times(SECOND_REFUSED)).toBe(1)
        expect(times(SECOND_RELEASE)).toBe(1)
        expect(within(card).queryByRole('button', RELEASE)).toBeNull()
        expect(alertsIn(card).join()).not.toContain('Error')
        expect(document.body.textContent).not.toMatch(/Service words|SECOND_PERSON|not saved/)
        expect(api.releaseLabResult).toHaveBeenCalledTimes(1)
      })

      // Lab: after any release that was refused or failed, the result is read again before the button is offered.
      it.each([
        ['refused as changed (412)', problem(412, 'VERSION_CONFLICT', 'x'), SAID_CHANGED],
        ['refused as it was sent (400)', problem(400, 'VALIDATION_FAILED', 'x'), 'Decision could not be recorded. Refresh before retrying.'],
        ['refused as too many (429)', problem(429, 'RATE_LIMITED', 'x'), SAID_TOO_MANY],
      ])('is offered again only once the result has been read again, when it was %s', async (_, refusal, said) => {
        const { card, release } = await openRelease(checkedMyself(true))
        const pending = deferred<{ items: LabExecution[] }>()
        api.labExecutions.mockReturnValue(pending.promise)
        api.releaseLabResult.mockRejectedValue(refusal)
        await release()
        expect(alertsIn(card)).toEqual([`Error: ${said}`])
        expect(within(card).getByText('Reading the result again…')).toBeTruthy()
        expect(within(card).queryByRole('button', RELEASE)).toBeNull()
        await act(async () => { pending.resolve(read(checkedMyself(true))) })
        expect(await within(card).findByRole('button', RELEASE)).toBeTruthy()
        expect(within(card).queryByText('Reading the result again…')).toBeNull()
        expect(api.labExecutions).toHaveBeenCalledTimes(2)
      })

      it('is as today where Lab sends no switch: a refusal about what was sent reads nothing again', async () => {
        const { card, release } = await openRelease(verifiedResult())
        api.releaseLabResult.mockRejectedValue(problem(429, 'RATE_LIMITED', 'x'))
        await release()
        expect(alertsIn(card)).toEqual([`Error: ${SAID_TOO_MANY}`])
        expect(within(card).getByRole('button', RELEASE)).toBeTruthy()
        expect(api.labExecutions).toHaveBeenCalledTimes(1)
      })

      describe('whose answer never came', () => {
        it('says neither that it was released nor that it wasn’t until the result is read again', async () => {
          const { card, release } = await openRelease(checkedMyself(true))
          const pending = deferred<{ items: LabExecution[] }>()
          api.labExecutions.mockReturnValue(pending.promise)
          api.releaseLabResult.mockRejectedValue(problem(500, 'INTERNAL_ERROR', 'x'))
          await release()
          expect(within(card).getByText('Health ID did not confirm the release. Reading the result again…')).toBeTruthy()
          expect(within(card).queryByRole('button', RELEASE)).toBeNull()
          expect(alertsIn(card)).toEqual([])
          await act(async () => { pending.resolve(read({ ...publishedResult(), onePersonLab: true })) })
          expect(await screen.findByText(MOVED_ON)).toBeTruthy()
          expect(within(stageCard()).queryByRole('button', RELEASE)).toBeNull()
          expect(within(stageCard()).getByRole('link', { name: 'Give result' })).toBeTruthy()
        })

        it('says it is still not released once it reads so, and offers the release again', async () => {
          const { card, release } = await openRelease(checkedMyself(true))
          api.labExecutions.mockResolvedValue(read(checkedMyself(true)))
          api.releaseLabResult.mockRejectedValue(lost())
          await release()
          await waitFor(() => expect(alertsIn(card)).toEqual(['Error: Health ID did not confirm the release, and this result is still not released. Release it again.']))
          expect(within(card).getByRole('button', RELEASE)).toBeTruthy()
        })

        it('says that it isn’t known when the result can’t be read again', async () => {
          const { release } = await openRelease(checkedMyself(true))
          api.labExecutions.mockRejectedValue(lost())
          api.releaseLabResult.mockRejectedValue(lost())
          await release()
          expect(await screen.findByText('Health ID did not confirm the release of Hemoglobin, so it isn’t known whether it was released.')).toBeTruthy()
          expect(document.body.textContent).not.toMatch(/still not released|could not be recorded/)
          expect(screen.queryByRole('button', RELEASE)).toBeNull()
        })
      })
    })

    // A withdrawn result, and a sample that was rejected: neither has a check of its own, whoever entered it.
    it('offers no check and no release of a version saved over a withdrawn one, whoever entered it', async () => {
      const result = draftResult({ onePersonLab: true, currentVersion: 2, revisions: [revision({ verificationStatus: 'entered_in_error', enteredByYou: true }),
        revision({ version: 2, enteredByYou: true })] })
      api.labExecutions.mockResolvedValue(read(result))
      const card = await openReceived()
      expect(within(card).getByText('An earlier version of this result was withdrawn, so this one can’t be checked or released. Withdraw it too.')).toBeTruthy()
      expect(within(card).queryByText(SELF_HINT)).toBeNull()
      expect(within(card).queryByRole('button', { name: /check it yourself|verify|release/i })).toBeNull()
    })

    it('says only that it was withdrawn when the result was withdrawn before the self-check', async () => {
      api.verifyLabResult.mockRejectedValue(problem(409, 'LAB_RESULT_WITHDRAWN', 'x'))
      const { sheet, reason } = await openSelfCheck()
      api.labExecutions.mockResolvedValue(read(draftResult({ onePersonLab: true, status: 'entered_in_error', verificationStatus: 'entered_in_error',
        revisions: [revision({ verificationStatus: 'entered_in_error', enteredByYou: true })] })))
      fireEvent.change(reason, { target: { value: TYPED } })
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Check it yourself' })) })
      expect(await screen.findByText('This result was withdrawn, so this was not saved.')).toBeTruthy()
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Check it yourself' })).toBeNull())
      expect(document.body.textContent).not.toMatch(/did not confirm|check it yourself\. Say why/)
    })

    it('offers the self-check of the sample that was tested beside one that was rejected', async () => {
      api.labExecutions.mockResolvedValue({ items: [execution({ specimenId: 'specimen-2', result: mine(true) })] })
      await openAccession(PROCESSING, accession([specimen('rejected'), specimen('received', { id: 'specimen-2', specimenIdentifier: 'SPC-000124' })]),
        workItem({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['rejected', 'received'] }))
      expect(await within(stageCard()).findByRole('button', { name: 'Check it yourself' })).toBeTruthy()
      expect(api.labExecutions.mock.calls.map(call => call[1])).toEqual(['specimen-2'])
      expect(times(SELF_HINT)).toBe(1)
    })

    /** A sibling test in the same request, already released: Lab carries the switch on its result, as it really sends it. */
    const sibling = (onePersonLab?: boolean) => execution({ id: 'execution-2', requestedTestId: 'requested-test-2',
      test: { codeSystem: 'LOINC', code: '789-8', name: 'Red cell count' },
      result: { ...publishedResult(), id: 'result-2', executionId: 'execution-2', ...(onePersonLab === undefined ? {} : { onePersonLab }) } })

    it('tells staff before they enter a first result at a two-person lab, read from a sibling result', async () => {
      api.labExecutions.mockResolvedValue({ items: [execution(), sibling(false)] })
      await openReceived()
      const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
      expect(within(form).getByText('A second person must check this result after it is saved.')).toBeTruthy()
    })

    it.each([['on', true], ['absent', undefined]])('says nothing of a second person on the enter step when a sibling result says the switch is %s', async (_, onePersonLab) => {
      api.labExecutions.mockResolvedValue({ items: [execution(), sibling(onePersonLab)] })
      await openReceived()
      const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
      expect(within(form).queryByText(/second person/)).toBeNull()
    })

    it('keeps today\'s enter step for a first entry when no result in the request says anything yet', async () => {
      api.labExecutions.mockResolvedValue({ items: [execution()] })
      await openReceived()
      const form = screen.getByRole('form', { name: 'Enter result: Hemoglobin' })
      expect(within(form).queryByText(/second person/)).toBeNull()
    })

    it('shows in the history which version the same scientist checked, and why', async () => {
      const result = publishedResult()
      api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
      api.labResultHistory.mockResolvedValue({ ...result, onePersonLab: true, revisions: [
        revision({ verificationStatus: 'verified', releaseStatus: 'released', enteredByYou: true, checkedBySamePerson: true,
          selfCheckReason: 'Only scientist on duty tonight' }),
        revision({ version: 2, numericValue: 7.4, correctionReason: 'Transcription error', enteredByYou: false, checkedBySamePerson: null,
          selfCheckReason: null }),
      ] })
      await openReceived()
      const history = cardOf(/^Preserved versions & amendments/)
      fireEvent.click(within(history).getByRole('button', { name: 'View result history' }))
      await within(history).findByText('Version 1 · released')
      expect(within(history).getAllByText('Checked by the same scientist who entered it')).toHaveLength(1)
      expect(within(history).getByText('Their reason: Only scientist on duty tonight')).toBeTruthy()
    })
  })
})

/* Work from orders other facilities sent here. */
const ROUTE_ID = '9c1b2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e'
const routeCard = (overrides: Record<string, unknown> = {}) => ({ id: ROUTE_ID, reference: '9C1B2D3E', effectiveState: 'accepted',
  access: 'work', orderingFacilityName: 'Demo Hospital', ordererName: 'Dr Demo Clinician', version: 3, endedKind: null, ...overrides })
const PERSON = { fullName: 'Patient One', sex: 'female', dateOfBirth: '1990-01-01', healthIdLast4: 'AAA2' }
const routed = (overrides: Partial<LabWorkItem> & Record<string, unknown> = {}) => workItem({ id: 'w-routed', priority: 'routine',
  specimenStatuses: [], orderRoute: routeCard() as LabWorkItem['orderRoute'], patient: PERSON, ...overrides })
const local = workItem({ id: 'w-local', patientId: 'a0000000-0000-4000-8000-000000aa11bb', testName: 'Malaria parasite' })
const answer = (items: LabWorkItem[], fields: Record<string, unknown> = {}) => ({ items, crossFacilityOrders: true, crossFacilityWork: true,
  receives: true, routesHere: { waiting: false, held: true }, lateCorrection: true, ...fields })
const RECEIVE = [...ACCESSION, 'lab.order-route.receive']
const FROM = 'From Demo Hospital · Ref 9C1B2D3E · Ordered by Dr Demo Clinician'
const WP = 'This isn’t the order’s patient'
const SAMPLE_CHECK = 'Check that the person is Patient One before you take a sample.'
const CC = 'We can’t complete this order'

describe('work from another facility', () => {
  beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1') })

  it('names the ordering facility and the patient on that card and in the request only', async () => {
    as(ACCESSION)
    api.labWorkItems.mockResolvedValue(answer([routed(), local]))
    renderPage()
    const card = (await findCard('Haemoglobin')).closest('li')!
    expect(within(card).getByText('Patient One')).toBeTruthy()
    expect(within(card).getByText(FROM)).toBeTruthy()
    expect(cardButton('Malaria parasite').closest('li')!.textContent).not.toMatch(/From |Patient One/)
    await openRecord()
    expect(within(routedLines()).getByText(FROM)).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Patient: Patient One' }).textContent).toContain('Health ID ending AAA2')
    expect(requestFacts()['Ordered by']).toBe('Dr Demo Clinician')
  })

  it.each([
    { sent: 'the patient without a Health ID', patient: { ...PERSON, healthIdLast4: null }, region: 'Patient: Patient One' },
    { sent: 'no patient', patient: undefined, region: `Patient: ${MASKED}` },
  ])('says the Health ID was not sent when the ordering facility sent $sent', async ({ patient, region }) => {
    as(ACCESSION)
    api.labWorkItems.mockResolvedValue(answer([routed({ patient })]))
    renderPage()
    await openRecord()
    const banner = screen.getByRole('region', { name: region })
    expect(banner.textContent).toContain('Health ID not sent')
    expect(banner.textContent).not.toContain('Health ID not shown')
  })

  it('asks to check the person before a sample is registered, above Register sample', async () => {
    as([...ACCESSION, 'lab.specimen.collect'])
    api.labWorkItems.mockResolvedValue(answer([routed()]))
    renderPage()
    await openRecord()
    const check = within(stageCard()).getByText('Check that the person is Patient One before you take a sample.')
    const register = within(stageCard()).getByRole('button', { name: 'Create accession' })
    expect(check.compareDocumentPosition(register) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('asks to check the person again before the sample is taken, above Collect sample', async () => {
    as(CUSTODY)
    api.labWorkItems.mockResolvedValue(answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['required'] })]))
    api.labAccession.mockResolvedValue(accession([specimen('required')]))
    renderPage()
    await openRecord()
    const collect = await within(stageCard()).findByRole('button', { name: 'Mark collected' })
    const check = within(stageCard()).getByText('Check that the person is Patient One before you take a sample.')
    expect(check.compareDocumentPosition(collect) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('says to stop work on a cancelled order, and offers no collection on it', async () => {
    as([...ACCESSION, 'lab.specimen.collect'])
    api.labWorkItems.mockResolvedValue(answer([routed({ orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read',
      endedKind: 'order_changed' }) as LabWorkItem['orderRoute'] })]))
    renderPage()
    expect(await screen.findByText('Cancelled by Demo Hospital: stop work.')).toBeTruthy()
    await openRecord()
    expect(within(routedLines()).getByText('Cancelled by Demo Hospital: stop work.')).toBeTruthy()
    expect(screen.getByText('This order from another facility has ended, so nothing more can be recorded on it. You can still read what was recorded.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^(Register|Collect) sample$/ })).toBeNull()
    // Nothing can be recorded on it, so no step is offered: no check of the person, and no blame on the role.
    expect(within(stageCard()).queryByText(SAMPLE_CHECK)).toBeNull()
    expect(stageCard().textContent).not.toMatch(/Your role can’t/)
  })

  it.each([
    { role: 'can’t register samples', permissions: [...WORK, 'lab.accession.read', 'lab.specimen.collect'], registered: false,
      says: 'Your role can’t register samples. Ask a colleague who can.' },
    { role: 'can only reject samples', permissions: [...ACCESSION, 'lab.specimen.reject'], registered: true,
      says: 'Your role can’t collect samples. Ask a colleague who can.' },
  ])('asks no check of the person from a role that $role, as it takes nothing from them', async ({ permissions, registered, says }) => {
    as(permissions)
    api.labWorkItems.mockResolvedValue(answer([registered
      ? routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['required'] }) : routed()]))
    api.labAccession.mockResolvedValue(accession([specimen('required')]))
    renderPage()
    await openRecord()
    expect(await within(stageCard()).findByText(says)).toBeTruthy()
    expect(within(stageCard()).queryByText(SAMPLE_CHECK)).toBeNull()
  })

  it('says a closed order when making the accession is refused as closed', async () => {
    as([...ACCESSION, 'lab.specimen.collect'])
    api.labWorkItems.mockResolvedValue(answer([routed()]))
    api.createLabAccession.mockRejectedValue(problem(409, 'ORDER_ROUTE_CLOSED', 'Closed'))
    renderPage()
    await openRecord()
    fireEvent.change(screen.getByRole('textbox', { name: 'Specimen type' }), { target: { value: 'Venous blood' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason' }), { target: { value: 'At the counter' } })
    fireEvent.click(within(stageCard()).getByRole('button', { name: 'Create accession' }))
    await waitFor(() => expect(alertsIn(stageCard())).toContain('Error: This order from another facility is closed: it was '
      + 'cancelled, or its time for work has ended, so nothing more can be recorded on it. Refresh the list.'))
  })

  it('says a step on an order that no longer lets this laboratory record is closed, not missing', async () => {
    as(CUSTODY)
    api.labWorkItems.mockResolvedValue(answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['required'] })]))
    api.labAccession.mockResolvedValue(accession([specimen('required')]))
    api.transitionSpecimen.mockRejectedValue(problem(404, 'LAB_SPECIMEN_NOT_FOUND', 'Lab specimen was not found'))
    renderPage()
    await openRecord()
    fireEvent.click(await within(stageCard()).findByRole('button', { name: 'Mark collected' }))
    await answerSheet('Collect the sample', 'Mark collected')
    await waitFor(() => expect(alertsIn(stageCard())).toContain('Error: This order from another facility no longer lets you '
      + 'record on it: it has ended, or its time for work is over. You can still read what was recorded. Refresh the list.'))
  })

  // A 404 for writing on such an order means it closed, and the release says so in the page's words, not as a failed
  // decision (on this laboratory's own work the same 404 says today's sentence: see 'testing and results').
  it('says a release on an order that no longer lets this laboratory record is closed, never the service’s words', async () => {
    as(PROCESSING)
    api.labWorkItems.mockResolvedValue(answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['received'] })]))
    api.labAccession.mockResolvedValue(accession([specimen('received')]))
    api.labExecutions.mockResolvedValue({ items: [execution({ result: verifiedResult() })] })
    api.releaseLabResult.mockRejectedValue(problem(404, 'LAB_RESULT_NOT_FOUND', 'Lab result result-1 was not found'))
    renderPage()
    await openRecord()
    fireEvent.click(await within(stageCard()).findByRole('button', { name: 'Release result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Release result version' })
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Release reason' }), { target: { value: 'Reviewed' } })
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Release result version' })) })
    await waitFor(() => expect(alertsIn(stageCard())).toEqual(['Error: This order from another facility no longer lets you '
      + 'record on it: it has ended, or its time for work is over. You can still read what was recorded. Refresh the list.']))
    expect(api.releaseLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, verifiedResult(), 'Reviewed')
    expect(document.body.textContent).not.toContain('Lab result result-1 was not found')
    expect(document.body.textContent).not.toContain('LAB_RESULT_NOT_FOUND')
  })

  it('closes a correction, and keeps focus on the request, once the list says that its order has ended', async () => {
    as([...PROCESSING, 'lab.result.revise-released'])
    const shown = (fields = {}) => answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['received'], ...fields })])
    const ended = deferred<ReturnType<typeof answer>>()
    api.labWorkItems.mockResolvedValueOnce(shown())
    api.labAccession.mockResolvedValue(accession([specimen('received')]))
    api.labExecutions.mockResolvedValue({ items: [execution({ result: draftResult() })] })
    api.correctLabResult.mockRejectedValue(problem(409, 'ORDER_ROUTE_CLOSED', 'Closed'))
    renderPage()
    await openRecord()
    api.labWorkItems.mockReturnValue(ended.promise)
    press(await within(stageCard()).findByRole('button', { name: 'Correct: Hemoglobin' }))
    const form = screen.getByRole('form', { name: 'Correct result: Hemoglobin' })
    fireEvent.change(within(form).getByRole('textbox', { name: 'Reason' }), { target: { value: 'Wrong tube read' } })
    press(within(form).getByRole('button', { name: 'Record new revision' }))
    await answerSheet('Record new revision', 'Record new revision')
    await waitFor(() => expect(api.labExecutions).toHaveBeenCalledTimes(2))
    within(form).getByRole('button', { name: 'Record new revision' }).focus()
    await act(async () => { ended.resolve(shown({ orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'order_changed' }) })) })
    expect(await screen.findByText('This order from another facility has ended, so nothing more can be recorded on it. You can still read what was recorded.')).toBeTruthy()
    expect(screen.queryByRole('form', { name: 'Correct result: Hemoglobin' })).toBeNull()
    // What was typed may still have to be told to the other facility.
    expect(screen.getByText(/^You typed: /).textContent).toBe('You typed:\nReason: Wrong tube read')
    await waitFor(() => expect(document.activeElement?.id).toBe('lab-stage-title'))
  })

  it('shows an accession on an ended order to be read only', async () => {
    as(CUSTODY)
    api.labWorkItems.mockResolvedValue(answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['required'],
      orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'order_changed' }) as LabWorkItem['orderRoute'] })]))
    api.labAccession.mockResolvedValue(accession([specimen('required')]))
    renderPage()
    await openRecord()
    await waitFor(() => expect(api.labAccession).toHaveBeenCalled())
    // Read: its label is offered once the sample is shown.
    expect(await within(stageCard()).findByRole('button', { name: 'Print label' })).toBeTruthy()
    expect(screen.getByText('This order from another facility has ended, so nothing more can be recorded on it. You can still read what was recorded.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^(Collect|Reject) sample$/ })).toBeNull()
    expect(within(stageCard()).queryByText(SAMPLE_CHECK)).toBeNull()
    expect(stageCard().textContent).not.toMatch(/Your role can’t/)
  })

  // An ended order takes away only the permissions that write; reading a result's history is not one of them, so it
  // stays, as on today's Laboratory page.
  it('still offers and reads the result history on an ended order, with lab.result.released.read', async () => {
    as(PROCESSING)
    const result = publishedResult()
    api.labWorkItems.mockResolvedValue(answer([routed({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['received'],
      orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'order_changed' }) as LabWorkItem['orderRoute'] })]))
    api.labAccession.mockResolvedValue(accession([specimen('received')]))
    api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
    api.labResultHistory.mockResolvedValue(result)
    renderPage()
    await openRecord()
    expect(screen.getByText('This order from another facility has ended, so nothing more can be recorded on it. You can still read what was recorded.')).toBeTruthy()
    const history = (await screen.findByRole('heading', { name: /^Preserved versions & amendments/ })).closest('section') as HTMLElement
    fireEvent.click(within(history).getByRole('button', { name: 'View result history' }))
    expect(await within(history).findByText('Version 1 · released')).toBeTruthy()
    expect(api.labResultHistory).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'result-1')
  })

  it('says work on orders from other facilities is paused', async () => {
    api.labWorkItems.mockResolvedValue(answer([routed()], { crossFacilityWork: false }))
    renderPage()
    expect(await screen.findByText('Work on orders from other facilities is paused by Health ID.')).toBeTruthy()
  })

  it('shows Incoming at a laboratory that receives orders, and reads it', async () => {
    as(RECEIVE)
    api.labWorkItems.mockResolvedValue(answer([local]))
    renderPage()
    expect(await screen.findByRole('heading', { name: /^Incoming/ })).toBeTruthy()
    // Incoming asks once it is on the page, in an effect after the heading is drawn.
    await waitFor(() => expect(routes.incoming).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'lab', undefined))
  })

  it('shows Incoming to nobody without the receive permission', async () => {
    as(ACCESSION)
    api.labWorkItems.mockResolvedValue(answer([local]))
    renderPage()
    await findCard('Malaria parasite')
    expect(screen.queryByRole('heading', { name: /^Incoming/ })).toBeNull()
    expect(routes.incoming).not.toHaveBeenCalled()
  })

  it('offers “Correct an order that has ended” once the work list says it is served', async () => {
    as(RECEIVE)
    api.labWorkItems.mockResolvedValue(answer([local]))
    renderPage()
    expect(await screen.findByText('Correct an order that has ended')).toBeTruthy()
  })
})

describe('ending an order from its request', () => {
  beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1') })

  it('offers “This isn’t the order’s patient” to a member who receives, and nothing to others', async () => {
    as(ACCESSION)
    api.labWorkItems.mockResolvedValue(answer([routed()]))
    const { unmount } = renderPage()
    await openRecord()
    expect(screen.queryByRole('button', { name: new RegExp(`^${WP}`) })).toBeNull()
    unmount()
    as(RECEIVE)
    renderPage()
    await openRecord()
    const button = await screen.findByRole('button', { name: WP })
    expect(button.closest('.hid-ehr-dept-embedded')).toBeTruthy()
    expect(screen.queryByRole('button', { name: new RegExp(`^${CC}`) })).toBeNull()
  })

  it('ends an order it can’t complete, then says so above the list with focus on it', async () => {
    as(RECEIVE)
    api.labWorkItems.mockResolvedValueOnce(answer([routed(), local], { cannotComplete: true }))
      .mockResolvedValue(answer([local], { cannotComplete: true }))
    routes.cannotComplete.mockResolvedValue({ route: { id: ROUTE_ID, version: 4, effectiveState: 'cancelled', endedKind: 'receiving_unable' },
      reason: 'supplies_unavailable', readUntil: new Date(Date.now() - 1000).toISOString(), specimensCollected: 0, resultsRecorded: 0,
      criticalCandidates: 0, replayed: false })
    renderPage()
    await openRecord()
    fireEvent.click(await screen.findByRole('button', { name: `${CC}: Haemoglobin, Ref 9C1B2D3E` }))
    const form = screen.getByRole('form', { name: 'End this order: we can’t complete it' })
    fireEvent.click(within(form).getByRole('radio', { name: 'Reagents or test kits have run out' }))
    fireEvent.click(within(form).getByRole('checkbox', { name: /^The person we accepted this/ }))
    fireEvent.click(within(form).getByRole('button', { name: 'End it: we can’t complete it' }))
    const ended = await screen.findByText(/^Ended: Haemoglobin, reference 9C1B2D3E\./)
    expect(await screen.findByRole('heading', { level: 1, name: 'Work list' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(ended))
    expect(routes.cannotComplete).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'lab', { id: ROUTE_ID, version: 3 },
      { reason: 'supplies_unavailable', confirmedPatient: true }, expect.any(String))
    await waitFor(() => expect(screen.queryByRole('button', { name: /, Haemoglobin$/ })).toBeNull())
  })

  it('keeps the request open, read only, after an ending that kept its reads, as today, and says the ending on it with focus', async () => {
    as(RECEIVE)
    // After the ending, the list still holds the work (its reads are kept for 7 days), closed for work.
    const kept = routed({ orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'receiving_unable', version: 4 }) as LabWorkItem['orderRoute'] })
    api.labWorkItems.mockResolvedValueOnce(answer([routed(), local], { cannotComplete: true }))
      .mockResolvedValue(answer([kept, local], { cannotComplete: true }))
    routes.cannotComplete.mockResolvedValue({ route: { id: ROUTE_ID, version: 4, effectiveState: 'cancelled', endedKind: 'receiving_unable' },
      reason: 'supplies_unavailable', readUntil: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(), specimensCollected: 0,
      resultsRecorded: 0, criticalCandidates: 0, replayed: false })
    renderPage()
    await openRecord()
    fireEvent.click(await screen.findByRole('button', { name: `${CC}: Haemoglobin, Ref 9C1B2D3E` }))
    const form = screen.getByRole('form', { name: 'End this order: we can’t complete it' })
    fireEvent.click(within(form).getByRole('radio', { name: 'Reagents or test kits have run out' }))
    fireEvent.click(within(form).getByRole('checkbox', { name: /^The person we accepted this/ }))
    fireEvent.click(within(form).getByRole('button', { name: 'End it: we can’t complete it' }))
    const ended = await screen.findByText(/^Ended: Haemoglobin, reference 9C1B2D3E\./)
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(2))
    // Today's Operations.tsx:959-964: the request stays open; its address and its one heading stay.
    expect(where()).toBe(`${WORK_LIST}/w-routed`)
    expect(screen.getAllByRole('heading', { level: 1 }).map(heading => heading.textContent)).toEqual(['Haemoglobin'])
    // What was said is on the page shown, not in the hidden list, and has focus.
    expect(ended.closest('[hidden]')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(ended))
    // Read only now: nothing more can be recorded, and no ending is offered again.
    expect(await screen.findByText('This order from another facility has ended, so nothing more can be recorded on it. You can still read what was recorded.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: new RegExp(`^${CC}`) })).toBeNull()
    expect(screen.queryByRole('button', { name: new RegExp(`^${WP}`) })).toBeNull()
  })

  /** "We can’t complete this order" on the open Haemoglobin request: a reason, the patient confirmed, End it. */
  async function endItCantComplete(test = 'Haemoglobin', reference = '9C1B2D3E') {
    fireEvent.click(await screen.findByRole('button', { name: `${CC}: ${test}, Ref ${reference}` }))
    const form = screen.getByRole('form', { name: 'End this order: we can’t complete it' })
    fireEvent.click(within(form).getByRole('radio', { name: 'Reagents or test kits have run out' }))
    fireEvent.click(within(form).getByRole('checkbox', { name: /^The person we accepted this/ }))
    fireEvent.click(within(form).getByRole('button', { name: 'End it: we can’t complete it' }))
    return screen.findByText(new RegExp(`^Ended: ${test}, reference ${reference}\\.`))
  }
  const endedAnswer = (readUntil: string, id = ROUTE_ID) => ({ route: { id, version: 4, effectiveState: 'cancelled', endedKind: 'receiving_unable' },
    reason: 'supplies_unavailable', readUntil, specimensCollected: 0, resultsRecorded: 0, criticalCandidates: 0, replayed: false })
  const IN_7_DAYS = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
  const READ_ONLY = 'This order from another facility has ended, so nothing more can be recorded on it. You can still read what was recorded.'
  const keptRoute = () => routed({ orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'receiving_unable', version: 4 }) as LabWorkItem['orderRoute'] })

  it('closes the request at once after an ending whose reads ended, before the list is read again', async () => {
    as(RECEIVE)
    const refreshed = deferred<ReturnType<typeof answer>>()
    api.labWorkItems.mockResolvedValueOnce(answer([routed(), local], { cannotComplete: true })).mockReturnValue(refreshed.promise)
    routes.cannotComplete.mockResolvedValue(endedAnswer(new Date(Date.now() - 1000).toISOString()))
    renderPage()
    await openRecord()
    await endItCantComplete()
    // The list is being read again, and has not answered: the request has already gone.
    expect(await screen.findByRole('heading', { level: 1, name: 'Work list' })).toBeTruthy()
    expect(api.labWorkItems).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeNull()
    expect(where()).toBe(`${WORK_LIST}?stage=collect`)
    refreshed.resolve(answer([local], { cannotComplete: true }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /, Haemoglobin$/ })).toBeNull())
    // Closed on the list, focus goes back to the list's heading.
    fireEvent.click(screen.getByRole('button', { name: 'Close: Haemoglobin, Ref 9C1B2D3E' }))
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('lab-work-title')))
  })

  it('is read only at once after an ending that kept its reads, before the list is read again, and if that read fails', async () => {
    as(RECEIVE)
    const refreshed = deferred<ReturnType<typeof answer>>()
    api.labWorkItems.mockResolvedValueOnce(answer([routed(), local], { cannotComplete: true })).mockReturnValue(refreshed.promise)
    routes.cannotComplete.mockResolvedValue(endedAnswer(IN_7_DAYS()))
    renderPage()
    await openRecord()
    const ended = await endItCantComplete()
    expect(api.labWorkItems).toHaveBeenCalledTimes(2)
    // The list still says the order is open for work, but this page has ended it: nothing more is offered on it.
    expect(where()).toBe(`${WORK_LIST}/w-routed`)
    expect(screen.getByText(READ_ONLY)).toBeTruthy()
    expect(screen.queryByRole('button', { name: new RegExp(`^${CC}`) })).toBeNull()
    expect(screen.queryByRole('button', { name: new RegExp(`^${WP}`) })).toBeNull()
    expect(screen.queryByRole('form', { name: 'End this order: we can’t complete it' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(ended))
    refreshed.reject(new Error('offline'))
    expect(await screen.findByText(READ_ONLY)).toBeTruthy()
    expect(screen.queryByRole('button', { name: new RegExp(`^${CC}`) })).toBeNull()
  })

  it('says an ending only on its own request: another request leaves it hidden, and the list shows it again', async () => {
    as(RECEIVE)
    api.labWorkItems.mockResolvedValueOnce(answer([routed(), local], { cannotComplete: true }))
      .mockResolvedValue(answer([keptRoute(), local], { cannotComplete: true }))
    routes.cannotComplete.mockResolvedValue(endedAnswer(IN_7_DAYS()))
    renderPage()
    await openRecord()
    const ended = await endItCantComplete()
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(2))
    expect(ended.closest('[hidden]')).toBeNull()
    // Over the request, in the request's own column.
    expect(ended.closest('.hid-ehr-dept-laboratory-said-on-request')).not.toBeNull()
    fireEvent.click(screen.getByRole('link', { name: 'Back to the work list' }))
    await screen.findByRole('heading', { level: 1, name: 'Work list' })
    expect(ended.closest('[hidden]')).toBeNull()
    expect(ended.closest('.hid-ehr-dept-laboratory-said-on-request')).toBeNull()
    // Another patient's request: the ending stays mounted (it is not said again) but is not shown on it.
    await openRecord('Malaria parasite')
    expect(ended.isConnected).toBe(true)
    expect(ended.closest('[hidden]')).not.toBeNull()
    // With no ending of its own to say, nothing of the endings' box is left above it.
    expect(ended.closest('.hid-ehr-dept-embedded')!.closest('[hidden]')).not.toBeNull()
    expect(document.activeElement).not.toBe(ended)
    fireEvent.click(screen.getByRole('link', { name: 'Back to the work list' }))
    await screen.findByRole('heading', { level: 1, name: 'Work list' })
    expect(ended.closest('[hidden]')).toBeNull()
    expect(document.activeElement).not.toBe(ended)
  })

  it('on a request it ended, says only that request’s ending, not another order’s', async () => {
    as(RECEIVE)
    const ROUTE_2 = '7a1b2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5f'
    const second = (overrides: Record<string, unknown> = {}) => routed({ id: 'w-routed-2', testName: 'Full blood count',
      patientId: 'a0000000-0000-4000-8000-000000cc22dd', orderRoute: routeCard({ id: ROUTE_2, reference: '7A1B2D3E', ...overrides }) as LabWorkItem['orderRoute'] })
    const keptSecond = second({ effectiveState: 'cancelled', access: 'read', endedKind: 'receiving_unable', version: 4 })
    api.labWorkItems.mockResolvedValueOnce(answer([routed(), second(), local], { cannotComplete: true }))
      .mockResolvedValueOnce(answer([keptRoute(), second(), local], { cannotComplete: true }))
      .mockResolvedValue(answer([keptRoute(), keptSecond, local], { cannotComplete: true }))
    routes.cannotComplete.mockResolvedValueOnce(endedAnswer(IN_7_DAYS())).mockResolvedValueOnce(endedAnswer(IN_7_DAYS(), ROUTE_2))
    renderPage()
    await openRecord()
    const first = await endItCantComplete()
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('link', { name: 'Back to the work list' }))
    await screen.findByRole('heading', { level: 1, name: 'Work list' })
    await openRecord('Full blood count')
    const other = await endItCantComplete('Full blood count', '7A1B2D3E')
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(3))
    expect(other.closest('[hidden]')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(other))
    // Haemoglobin's ending, about Patient One, stays mounted but is not shown on this request.
    expect(first.isConnected).toBe(true)
    expect(first.closest('[hidden]')).not.toBeNull()
    fireEvent.click(screen.getByRole('link', { name: 'Back to the work list' }))
    await screen.findByRole('heading', { level: 1, name: 'Work list' })
    expect(first.closest('[hidden]')).toBeNull()
    expect(other.closest('[hidden]')).toBeNull()
  })

  it('puts focus back on the request’s heading when its ending is closed', async () => {
    as(RECEIVE)
    api.labWorkItems.mockResolvedValueOnce(answer([routed(), local], { cannotComplete: true }))
      .mockResolvedValue(answer([keptRoute(), local], { cannotComplete: true }))
    routes.cannotComplete.mockResolvedValue(endedAnswer(IN_7_DAYS()))
    renderPage()
    await openRecord()
    const ended = await endItCantComplete()
    await waitFor(() => expect(document.activeElement).toBe(ended))
    fireEvent.click(screen.getByRole('button', { name: 'Close: Haemoglobin, Ref 9C1B2D3E' }))
    await waitFor(() => expect(screen.queryByText(/^Ended: Haemoglobin/)).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('lab-record-title')))
  })

  it('ends an order accepted for the wrong person, then says so above the list', async () => {
    as(RECEIVE)
    api.labWorkItems.mockResolvedValueOnce(answer([routed(), local])).mockResolvedValue(answer([local]))
    routes.reportWrongPatient.mockResolvedValue({ route: { id: ROUTE_ID, version: 4, effectiveState: 'cancelled', endedKind: 'wrong_patient' },
      resultsVoided: 0, resultReportsMarked: 0, dispensingReversed: false, replayed: false })
    renderPage()
    await openRecord()
    fireEvent.click(await screen.findByRole('button', { name: WP }))
    fireEvent.click(screen.getByRole('radio', { name: 'I picked another patient’s order from the list' }))
    fireEvent.change(screen.getByLabelText('What happened, for Health ID support'), { target: { value: 'Wrong order picked' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'The person I accepted this order for is not Patient One.' }))
    fireEvent.click(screen.getByRole('button', { name: 'End this order' }))
    const ended = await screen.findByText(/^Ended: Haemoglobin, reference 9C1B2D3E\. Patient One is told in the Health ID app\./)
    expect(await screen.findByRole('heading', { level: 1, name: 'Work list' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(ended))
    expect(routes.reportWrongPatient).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'lab', { id: ROUTE_ID, version: 3 },
      { reason: 'wrong_order_chosen', note: 'Wrong order picked' }, expect.any(String))
  })

  it('keeps a refusal in the request, with focus, when the list read again no longer offers the form', async () => {
    as(RECEIVE)
    api.labWorkItems.mockResolvedValueOnce(answer([routed()]))
      .mockResolvedValue(answer([routed({ orderRoute: routeCard({ effectiveState: 'cancelled', access: 'read', endedKind: 'order_changed',
        version: 4 }) as LabWorkItem['orderRoute'] })]))
    routes.reportWrongPatient.mockRejectedValueOnce(problem(409, 'ORDER_ROUTE_ALREADY_ENDED', 'Ended'))
    renderPage()
    await openRecord()
    fireEvent.click(await screen.findByRole('button', { name: WP }))
    fireEvent.click(screen.getByRole('radio', { name: 'I picked another patient’s order from the list' }))
    fireEvent.change(screen.getByLabelText('What happened, for Health ID support'), { target: { value: 'Wrong order picked' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'The person I accepted this order for is not Patient One.' }))
    fireEvent.click(screen.getByRole('button', { name: 'End this order' }))
    const said = await waitFor(() => {
      const element = document.getElementById('lab-w-routed-said')
      if (!element) throw new Error('Not said yet')
      return element
    })
    expect(said.getAttribute('role')).toBe('alert')
    expect(said.textContent).toMatch(/This order has already ended, so it can’t be ended here\./)
    await waitFor(() => expect(document.activeElement).toBe(said))
    expect(within(routedLines()).getByText('Cancelled by Demo Hospital: stop work.')).toBeTruthy()
  })
})

/*
 * The Accepted panel is today's, embedded unchanged. Its "This isn't the order's patient" form sends a laboratory that just
 * can't do the work to "We can't complete this order": here that is on the request opened from the list below, as the
 * list's cards only open it (area 8, row 36).
 */
describe('the Accepted panel, once “We can’t complete this order” is served', () => {
  beforeEach(() => { vi.stubEnv('VITE_HID_BACKEND_CONTRACT', 'novu-v1') })

  const incoming = { id: ROUTE_ID, reference: '9C1B2D3E', version: 1, effectiveState: 'sent', orderingFacilityName: 'Demo Hospital',
    orderer: { name: 'Dr Demo Clinician', licenceBody: 'MDCN' }, test: { codeSystem: null, code: null, name: 'Haemoglobin' },
    priority: 'routine', specimenTypeCode: null, sentAt: '2026-10-20T09:00:00.000Z', respondBy: '2026-10-27T09:00:00.000Z',
    acceptLocked: false, attemptsLeft: 5 }
  const OPENED = 'If you can’t complete it for another reason, don’t use this: close this, open the order from the list below, '
    + 'and use “We can’t complete this order” there.'

  it('says to open the order from the list below and use “We can’t complete this order” there, which the request offers', async () => {
    as(RECEIVE)
    api.labWorkItems.mockResolvedValueOnce(answer([local], { cannotComplete: true }))
      .mockResolvedValue(answer([routed(), local], { cannotComplete: true }))
    routes.incoming.mockResolvedValueOnce({ items: [incoming], crossFacilityOrders: true, crossFacilityWork: true, receives: true })
    routes.accept.mockResolvedValue({ route: { id: ROUTE_ID, version: 3, effectiveState: 'accepted' }, workItemId: 'w-routed',
      patient: PERSON, clinicalInformation: null, orderer: { licenceBody: 'MDCN', licenceNumber: 'MDCN/12345' }, replayed: false })
    renderPage()
    const area = (await screen.findByRole('heading', { name: 'Incoming (1)' })).closest('section') as HTMLElement
    fireEvent.click(within(area).getByRole('button', { name: 'Accept' }))
    fireEvent.change(within(area).getByLabelText(/^Patient’s Health ID/), { target: { value: 'HID-7KQ2M9' } })
    fireEvent.click(within(area).getByRole('button', { name: 'Accept order' }))
    await within(area).findByText('Accepted: Haemoglobin.')
    const card = await findCard('Haemoglobin')
    fireEvent.click(within(area).getByRole('button', { name: WP }))
    expect(within(area).getByText(OPENED)).toBeTruthy()
    expect(within(area).queryByText(/on its row in the work list below/)).toBeNull()
    // The words are true here: the order's card is below the panel, opens the request, and the request offers the action.
    expect(area.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await openRecord()
    expect(await screen.findByRole('button', { name: `${CC}: Haemoglobin, Ref 9C1B2D3E` })).toBeTruthy()
  })
})

/*
 * The patient card on this facility's own work (proposed hid-system 0106; not served today) and the priority Lab already
 * sends: each used when present, and today's screens when absent (the work list's and request's tests above).
 */
describe('the patient and the priority on this facility\'s own work', () => {
  it('names the patient Lab sends on own work, on its card and request, and asks to check them before a sample is taken', async () => {
    as([...ACCESSION, 'lab.specimen.collect'])
    api.labWorkItems.mockResolvedValue({ items: [workItem({ patient: PERSON }), local] })
    renderPage()
    const card = (await findCard('Haemoglobin')).closest('li')!
    expect(within(card).getByText('Patient One')).toBeTruthy()
    expect(card.textContent).not.toContain(MASKED)
    // Work without the card is masked as today.
    expect(cardButton('Malaria parasite').textContent).toMatch(/Patient \(name not shown\)/)
    await openRecord()
    expect(screen.getByRole('region', { name: 'Patient: Patient One' }).textContent).toContain('Health ID ending AAA2')
    expect(within(stageCard()).getByText('Check that the person is Patient One before you take a sample.')).toBeTruthy()
  })

  it('asks no check on own work Lab sends no patient for, as today', async () => {
    as([...ACCESSION, 'lab.specimen.collect'])
    api.labWorkItems.mockResolvedValue({ items: [workItem()] })
    renderPage()
    await openRecord()
    expect(within(stageCard()).queryByText(/^Check that the person is/)).toBeNull()
  })

  it('puts an as-soon-as-possible request first and marks it urgent, as it does stat and urgent ones', async () => {
    api.labWorkItems.mockResolvedValue({ items: [workItem({ id: 'w-old', testName: 'Old', acceptedAt: '2026-10-09T07:00:00.000Z', priority: 'routine' }),
      workItem({ id: 'w-asap', testName: 'Soon one', priority: 'asap', acceptedAt: '2026-10-09T10:00:00.000Z' })] })
    renderPage()
    await findCard('Old')
    const list = screen.getByRole('list', { name: 'Waiting for sample' })
    expect(within(list).getAllByRole('listitem').map(item => within(item).getByRole('button').textContent?.split(', ').at(-1))).toEqual(['Soon one', 'Old'])
    expect(within(cardButton('Soon one').closest('li')!).getByText('Urgent')).toBeTruthy()
    await openRecord('Soon one')
    expect(requestFacts().Priority).toBe('Urgent')
  })
})

/*
 * Audit rank 3: payment setup is BILL-1's (commerce/served.ts). The work list reads it only where billing shows (the demo
 * facilities, or once billing has answered here; LabBilling.test.tsx), as Pharmacy does, so a lab where billing has not
 * answered sends no request that fails and no test waits for payment. The real facility here is fictional.
 */
describe('payment settings', () => {
  const REAL_LAB = 'a1000000-0000-4000-8000-0000000000aa'
  const SETTINGS = { wherePaid: 'cashier', methods: ['cash'], payBefore: { pharmacy: false, lab: true }, allowDeferredFor: [], hmos: [],
    dayCloseBy: 'facility', tills: [], version: 1 }
  const owed = workItem({ bill: { billId: 'bill-1', status: 'unpaid', dueKobo: 250_000, receiptNumber: null } } as Partial<LabWorkItem>)

  it('are not read at a real lab, so an unpaid test is not held for payment', async () => {
    as(WORK, { id: REAL_LAB, name: 'Riverside Lab (fictional)' })
    api.labWorkItems.mockResolvedValue({ items: [owed] })
    const paymentSettings = vi.fn(async () => ({ ok: true, data: SETTINGS }))
    commerceApi.paymentSettings = paymentSettings
    renderPage()
    expect(await findCard('Haemoglobin')).toBeTruthy()
    await act(async () => {})
    expect(paymentSettings).not.toHaveBeenCalled()
    expect(cardButton('Haemoglobin').textContent).not.toMatch(/Take payment/)
  })

  it('are read at a demo lab by a role that reads bills, where an unpaid test waits for payment first', async () => {
    as([...WORK, 'billing.bill.read'])
    api.labWorkItems.mockResolvedValue({ items: [owed] })
    const paymentSettings = vi.fn(async () => ({ ok: true, data: SETTINGS }))
    commerceApi.paymentSettings = paymentSettings
    renderPage()
    await waitFor(() => expect(paymentSettings).toHaveBeenCalled())
    await waitFor(() => expect(cardButton('Haemoglobin').textContent).toMatch(/Take payment/))
  })

  // A nurse or doctor reads the work list (lab.work-item.read) but holds no billing.bill.read (hid-system 0157 gives
  // them billing.bill.defer only), which the payment setup's read needs: never asked, so no refusal is recorded.
  it('are not read by a role that can’t read bills, even where billing shows', async () => {
    as([...WORK, 'billing.bill.defer'])
    api.labWorkItems.mockResolvedValue({ items: [owed] })
    const paymentSettings = vi.fn(async () => ({ ok: true, data: SETTINGS }))
    commerceApi.paymentSettings = paymentSettings
    renderPage()
    expect(await findCard('Haemoglobin')).toBeTruthy()
    await act(async () => {})
    expect(paymentSettings).not.toHaveBeenCalled()
  })
})

describe('Visit rehearsal (11 Nov): the doctor’s clinical information reaches the lab', () => {
  // As the rehearsal's doctor wrote it on the request; Lab keeps it on the work item (clinical_indication).
  const WHY = 'Fever 3 days, 38.6 °C. No antimalarial taken yet.'
  const withIndication = (clinicalIndication: unknown) => ({ ...workItem(), clinicalIndication }) as LabWorkItem

  async function openWith(item: LabWorkItem, permissions = ACCESSION) {
    as(permissions)
    api.labWorkItems.mockResolvedValue({ items: [item] })
    renderPage()
    await openRecord()
    return stageCard()
  }

  it('shows it under the request, and leaves the accession’s reason empty for the scientist to type, as classic (parity row 12)', async () => {
    const created = { ...accession([specimen('required')]) }
    api.createLabAccession.mockResolvedValue(created)
    api.labAccession.mockResolvedValue(created)
    const card = await openWith(withIndication(`  ${WHY} `))
    expect(requestFacts()['Clinical information']).toBe(WHY)
    // Nothing is filled in: the reason box is there, empty, and an empty one is refused in classic's words.
    const reason = within(card).getByRole('textbox', { name: 'Reason' }) as HTMLTextAreaElement
    expect(reason.value).toBe('')
    expect(within(card).queryByText('From the request, as it was written.')).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: 'Specimen type' }), { target: { value: 'Venous blood (EDTA)' } })
    press(within(card).getByRole('button', { name: 'Create accession' }))
    expect(await refusalOf(reason)).toBe('Enter a specimen type and clinical reason.')
    expect(api.createLabAccession).not.toHaveBeenCalled()
    fireEvent.change(reason, { target: { value: ' Suspected malaria ' } })
    press(within(card).getByRole('button', { name: 'Create accession' }))
    await waitFor(() => expect(api.createLabAccession).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'work-item-1', 'Venous blood (EDTA)', 'Suspected malaria'))
  })

  it.each([['sends none (today’s Lab)', undefined], ['sends null', null], ['sends it blank', '   ']])(
    'asks as before when Lab %s', async (_case, clinicalIndication) => {
      const card = await openWith(clinicalIndication === undefined ? workItem() : withIndication(clinicalIndication))
      expect(Object.keys(requestFacts())).not.toContain('Clinical information')
      expect(within(card).getByRole('textbox', { name: 'Reason' })).toBeTruthy()
    })

  it('still asks for a short reason when the clinical information is longer than Lab takes for a sample (500 characters)', async () => {
    const long = `${'Fever and rigors for three days. '.repeat(16)}`.trim()
    expect(long.length).toBeGreaterThan(500)
    const card = await openWith(withIndication(long))
    expect(requestFacts()['Clinical information']).toBe(long)
    expect(within(card).getByRole('textbox', { name: 'Reason' })).toBeTruthy()
  })
})

describe('Visit rehearsal (11 Nov): a finished request is no longer waiting', () => {
  const tenMinutesAgo = () => new Date(Date.now() - 10 * 60_000).toISOString()
  const received = () => workItem({ accessionId: 'accession-1', accessionNumber: 'ACC-2026-000123', specimenStatuses: ['received'], acceptedAt: tenMinutesAgo() })

  /** The open request's page: its heading, the line under it, and its cards. */
  const recordPage = () => screen.getByRole('heading', { level: 1, name: 'Haemoglobin' }).closest('[data-layout="column"]') as HTMLElement

  async function openDone(result: LabResult | null) {
    api.labExecutions.mockResolvedValue({ items: [execution({ result })] })
    await openAccession(PROCESSING, accession([specimen('received')]), received())
    await waitFor(() => expect(api.labExecutions).toHaveBeenCalledWith(DEMO_LABORATORY_ID, 'specimen-1'))
  }

  it('says how long it has waited while there is work left', async () => {
    await openDone(draftResult())
    expect(document.getElementById('lab-stage-title')?.textContent).toBe('Check & release')
    expect(requestFacts().Waiting).toBe('10 min')
    expect(recordPage().textContent).toContain('waiting 10 min')
  })

  it('says no waiting time once every result is released (Done)', async () => {
    await openDone(publishedResult())
    expect(document.getElementById('lab-stage-title')?.textContent).toBe('Done')
    expect(Object.keys(requestFacts())).not.toContain('Waiting')
    // The request's own page; the work list beside it is the list's own (its stage is health#164's).
    expect(recordPage().textContent).not.toMatch(/waiting \d+ min/i)
  })
})

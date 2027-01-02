import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HidApiError } from '@hid/http'
import type { LabAccession, LabExecution, LabResult, LabResultRevision, LabSpecimen, LabWorkItem } from '../../../../staff/api'
import { forgetReceiving } from '../../../../staff/orderRoutes'
import { forgetBillingServed } from '../../../../ehr-blue/departments/commerce/served'
import { forgetCannotCompleteServed } from '../../../../cannotCompleteServed'
import { forgetLateCorrectionServed } from '../../../../lateCorrectionServed'
import { forgetWrongPatientServed } from '../../../../wrongPatientServed'
import { Laboratory } from '../../../../ehr-blue/departments/laboratory/Laboratory'
import { Results } from '../../../../ehr-blue/departments/laboratory/Results'
import { stageFrom } from '../../../../ehr-blue/departments/laboratory/stage'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, walkInRequest, walkInRow, type FakeFacility } from '../harness'

/*
 * A laboratory withdraws its own result (INTERFACE_CONTRACT.md, "Withdrawing a result"): the button, its window, each
 * answer, what to do after, and the lab's lists. Every person, value and number here is fictional.
 */
const api = vi.hoisted(() => ({
  // The calls to make have their own tests (LabCalls.test.tsx): here they are never answered.
  labCalls: vi.fn(() => new Promise(() => undefined)),
  labWorkItems: vi.fn(), labWalkInRequest: vi.fn(), createLabAccession: vi.fn(), labAccession: vi.fn(), transitionSpecimen: vi.fn(), labExecutions: vi.fn(),
  startLabExecution: vi.fn(), completeLabExecution: vi.fn(), enterLabResult: vi.fn(), correctLabResult: vi.fn(),
  verifyLabResult: vi.fn(), releaseLabResult: vi.fn(), labResultHistory: vi.fn(), withdrawLabResult: vi.fn(), labWorkItemBySampleNumber: vi.fn(),
}))
const routes = vi.hoisted(() => ({ incoming: vi.fn(), cannotComplete: vi.fn(), reportWrongPatient: vi.fn(), get: vi.fn(),
  findCorrectable: vi.fn(), correctWrongPatient: vi.fn(), accept: vi.fn(), decline: vi.fn() }))
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
const paper = vi.hoisted(() => ({ run: vi.fn((_root: Element | null, _done: () => void) => () => {}), cancel: vi.fn(), start: vi.fn() }))
const commerceApi = vi.hoisted(() => ({} as Record<string, (...args: never[]) => unknown>))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const { commerceMock } = await import('../harness')
  return { ...(await importOriginal<object>()), commerce: commerceMock(commerceApi) }
})
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: routes }))
vi.mock('../../../../print/printPaper', () => ({ startPrint: () => { paper.start(); return { run: paper.run, cancel: paper.cancel } }, closePrintTabs: () => {} }))

const PATIENT = 'a0000000-0000-4000-8000-0000004f9c2e'
const problem = (status: number, code?: string) => new HidApiError(status, 'Refused', code ? { code } : {})
const LAB = ['lab.work-item.read', 'lab.accession.read', 'lab.execution.read', 'lab.execution.start', 'lab.execution.complete', 'lab.result.enter',
  'lab.result.correct', 'lab.result.revise-released', 'lab.result.verify', 'lab.result.release', 'lab.result.released.read', 'lab.result.entered-in-error']

type Listed = Partial<LabWorkItem> & { readonly request?: { readonly id: string; readonly number: string } }
const item = (overrides: Listed = {}): LabWorkItem => ({
  id: 'work-item-1', patientId: PATIENT, version: 1, status: 'accepted', testName: 'Haemoglobin', accessionId: 'accession-1',
  accessionNumber: 'LAB-20261228-0000000001', specimenStatuses: ['received'], acceptedAt: '2026-12-28T08:00:00.000Z',
  patient: { fullName: 'Ada Example', sex: 'female', dateOfBirth: '1990-01-01', healthIdLast4: 'AAA2' }, ...overrides,
} as LabWorkItem)
const specimen = (overrides: Partial<LabSpecimen> = {}): LabSpecimen => ({
  id: 'specimen-1', accessionId: 'accession-1', specimenIdentifier: 'SPC-1', specimenType: 'Venous blood', status: 'received', version: 2, ...overrides })
const accession = (specimens: LabSpecimen[] = [specimen()]): LabAccession => ({
  id: 'accession-1', accessionNumber: 'LAB-20261228-0000000001', workItemId: 'work-item-1', status: 'open', specimens })
const revision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({
  version: 1, resultType: 'numeric', numericValue: 7.1, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5',
  abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'unverified', releaseStatus: 'not_released',
  enteredAt: '2026-12-28T10:00:00.000Z', correctionReason: null, ...overrides })
const RELEASED_REVISION = { verificationStatus: 'verified', releaseStatus: 'released', releasedAt: '2026-12-28T12:00:00.000Z' } as const
const entered = (overrides: Partial<LabResult> = {}): LabResult => ({ id: 'result-1', executionId: 'execution-1', status: 'entered_unverified',
  verificationStatus: 'unverified', currentVersion: 1, currentReleasedVersion: null, revisions: [revision()], ...overrides })
const checked = () => entered({ status: 'verified_not_released', verificationStatus: 'verified',
  revisions: [revision({ verificationStatus: 'verified', releaseStatus: 'verified_not_released' })] })
const released = (overrides: Partial<LabResult> = {}) => entered({ status: 'released', verificationStatus: 'verified', currentReleasedVersion: 1,
  revisions: [revision(RELEASED_REVISION)], ...overrides })
const beingCorrected = () => entered({ currentVersion: 2, currentReleasedVersion: 1,
  revisions: [revision(RELEASED_REVISION), revision({ version: 2, numericValue: 11.7, correctionReason: 'Typed 7.1 for 11.7' })] })
/** A critical value, and one whose waiting correction is critical. */
const critical = () => released({ revisions: [revision({ ...RELEASED_REVISION, abnormalFlag: 'critical_candidate' })] })
const criticalWaiting = () => entered({ currentVersion: 2, currentReleasedVersion: 1,
  revisions: [revision(RELEASED_REVISION), revision({ version: 2, numericValue: 11.7, abnormalFlag: 'critical_candidate', correctionReason: 'Typed 7.1 for 11.7' })] })
/** Released as critical, then corrected and released as not critical; and the same with a critical correction waiting. */
const criticalBefore = () => released({ currentVersion: 2, currentReleasedVersion: 2, revisions: [revision({ ...RELEASED_REVISION, abnormalFlag: 'critical_candidate' }),
  revision({ ...RELEASED_REVISION, version: 2, numericValue: 11.7, correctionReason: 'Typed 7.1 for 11.7' })] })
const criticalBeforeAndWaiting = () => entered({ currentVersion: 3, currentReleasedVersion: 2, revisions: [...criticalBefore().revisions,
  revision({ version: 3, numericValue: 7.1, abnormalFlag: 'critical_candidate', correctionReason: 'It was 7.1' })] })
/** Before a reason is chosen: whom to phone, and nothing yet of whose sample it was. */
const PHONE_NOW = 'Phone the clinician who asked for the test now.'
const CRITICAL_WINDOW = `This value was critical. ${PHONE_NOW}`
/** Once it is known why, it goes by that: a value from a bad sample may still be true. */
const FIND_OUT = 'Find out whose sample it was, and phone that patient’s clinician now, or the patient if no doctor asked for it.'
const STILL_TRUE = 'It may still be true for this patient. Ask the doctor for a new request now, and take a new sample at once.'
const PHONED = 'It was not released. If you phoned it to anyone, phone them again.'
const NOT_SHOWN = 'It is no longer shown to anyone who opens it. A page that is already open may still show it, so phone.'
/** Before the press the result is still there for everyone: only the page after it says that it isn’t. */
const ONCE_WITHDRAWN = 'Once you withdraw it, nobody who opens it will see it any more. A page that is already open may still show it, so phone.'
const PHONE = 'Phone the clinician who asked for the test.'
const CRITICAL = `This value was critical. ${FIND_OUT}`
const AT = '2026-12-29T09:14:03.000Z'
/** A result after it was withdrawn, as Lab's staff reads answer it: the newest version marked, every value still in it. */
const gone = (from: LabResult, { reason = 'other_person', byYou = true }: { reason?: string | null; byYou?: boolean } = {}): LabResult => ({
  ...from, status: 'entered_in_error', verificationStatus: 'entered_in_error', currentReleasedVersion: null,
  revisions: from.revisions.map(entry => entry.version === from.currentVersion ? { ...entry, verificationStatus: 'entered_in_error' as const } : entry),
  withdrawal: { at: AT, reason, byYou } })
const withdrawal = (from: LabResult, options: { reason?: string; byYou?: boolean; again?: boolean } = {}) => ({
  result: gone(from, options), alreadyWithdrawn: options.again === true,
  withdrawal: { at: AT, reason: options.reason ?? 'other_person', byYou: options.byYou ?? true, wasReleased: from.revisions.some(entry => entry.releaseStatus === 'released') } })
const execution = (result: LabResult | null, overrides: Partial<LabExecution> = {}): LabExecution => ({
  id: 'execution-1', accessionId: 'accession-1', specimenId: 'specimen-1', requestedTestId: 'requested-test-1',
  test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, patientId: PATIENT, facilityId: DEMO_LABORATORY_ID,
  status: 'completed', method: null, startedAt: '2026-12-28T09:00:00.000Z', completedAt: '2026-12-28T09:30:00.000Z', version: 2, result, ...overrides })

const as = (permissions: string[]) => { session.facility = fakeFacility(permissions) }
const reads = (result: LabResult | null) => api.labExecutions.mockResolvedValue({ items: [execution(result)] })
/** The request opened by its address, its record read. */
async function open(result: LabResult | null, items: LabWorkItem[] = [item()]) {
  api.labWorkItems.mockResolvedValue({ items })
  api.labAccession.mockResolvedValue(accession())
  reads(result)
  const view = renderDept(<Laboratory />, { route: '/provider/laboratory/work/work-item-1' })
  await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })
  await waitFor(() => expect(api.labExecutions).toHaveBeenCalled())
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
  return view
}
const trigger = () => screen.getByRole('button', { name: 'Withdraw result: Haemoglobin' })
async function openWindow() {
  fireEvent.click(await screen.findByRole('button', { name: 'Withdraw result: Haemoglobin' }))
  return screen.findByRole('dialog', { name: 'Withdraw this result?' })
}
const REASONS = { other_person: 'This result belongs to another person', sample_mix_up: 'The sample may not be this patient’s',
  sample_unusable: 'The sample was not good enough', result_not_reliable: 'The test or the machine went wrong', wrong_test_or_double: 'Wrong test, or entered twice' } as const
const choose = (sheet: HTMLElement, reason: keyof typeof REASONS) => fireEvent.click(within(sheet).getByRole('radio', { name: REASONS[reason] }))
const press = (sheet: HTMLElement) => act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Withdraw result' })) })
async function withdraw(result: LabResult, reason: keyof typeof REASONS = 'other_person', answer = withdrawal(result, { reason })) {
  await open(result)
  const sheet = await openWindow()
  choose(sheet, reason)
  api.withdrawLabResult.mockResolvedValueOnce(answer)
  reads(answer.result)
  await press(sheet)
  return screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
}
/** The failed press's words, in the window's own bar of buttons, so they are in view where the press was. */
const saidByButtons = (sheet: HTMLElement) => {
  const alert = within(sheet).getByRole('alert')
  expect(alert.parentElement!.contains(within(sheet).getByRole('button', { name: 'Withdraw result' }))).toBe(true)
  return alert.textContent?.replace(/^Error: /, '')
}
const text = () => document.body.textContent ?? ''
const VALUES = /7\.1|11\.7|g\/dL|12\.0/

beforeEach(() => {
  vi.resetAllMocks()
  paper.run.mockImplementation(() => () => {})
  as(LAB)
  api.labWorkItems.mockResolvedValue({ items: [] })
  api.labExecutions.mockResolvedValue({ items: [] })
  api.labWalkInRequest.mockResolvedValue(walkInRequest())
  routes.incoming.mockResolvedValue({ items: [], crossFacilityOrders: true, crossFacilityWork: true })
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T10:00:00.000Z') })
})
afterEach(() => {
  vi.useRealTimers()
  expect(window.localStorage.length).toBe(0)
  expect(window.sessionStorage.length).toBe(0)
  forgetReceiving(); forgetCannotCompleteServed(); forgetLateCorrectionServed(); forgetWrongPatientServed(); forgetBillingServed()
})

describe('the Withdraw result button', () => {
  it.each([['entered', entered], ['checked', checked], ['released', released], ['being corrected', beingCorrected]] as const)('is beside Correct on a result that is %s', async (_state, make) => {
    await open(make())
    const button = await screen.findByRole('button', { name: 'Withdraw result: Haemoglobin' })
    expect(button.parentElement!.contains(screen.getByRole('button', { name: 'Correct: Haemoglobin' }))).toBe(true)
  })

  it('is there also without the right to correct', async () => {
    as(LAB.filter(permission => permission !== 'lab.result.correct'))
    await open(entered())
    expect(await screen.findByRole('button', { name: 'Withdraw result: Haemoglobin' })).toBeTruthy()
    const sheet = await openWindow()
    expect(within(sheet).queryByRole('button', { name: 'Correct it instead' })).toBeNull()
  })

  it('is not there without its own permission, before there is a result, or on an order from another facility', async () => {
    as(LAB.filter(permission => permission !== 'lab.result.entered-in-error'))
    const first = await open(released())
    await screen.findByText(/7\.1/)
    expect(screen.queryByRole('button', { name: /Withdraw/ })).toBeNull()
    first.unmount()
    as(LAB)
    const second = await open(null)
    await screen.findByRole('form', { name: 'Enter result: Haemoglobin' })
    expect(screen.queryByRole('button', { name: /Withdraw/ })).toBeNull()
    second.unmount()
    const orderRoute = { id: '9c1b2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e', reference: '9C1B2D3E', effectiveState: 'accepted', access: 'work',
      orderingFacilityName: 'Demo Hospital', ordererName: 'Dr Demo', version: 3, endedKind: null } as unknown as LabWorkItem['orderRoute']
    await open(released(), [item({ orderRoute })])
    await screen.findByText(/7\.1/)
    expect(screen.queryByRole('button', { name: /Withdraw/ })).toBeNull()
  })

  it('is there for a released result while another sample of the request is still in work', async () => {
    api.labWorkItems.mockResolvedValue({ items: [item({ specimenStatuses: ['received', 'collected'] })] })
    api.labAccession.mockResolvedValue(accession([specimen(), specimen({ id: 'specimen-2' })]))
    api.labExecutions.mockImplementation(async (_facility: string, id: string) => ({ items: id === 'specimen-1' ? [execution(released())]
      : [execution(null, { id: 'execution-2', specimenId: 'specimen-2', status: 'in_progress', completedAt: null })] }))
    renderDept(<Laboratory />, { route: '/provider/laboratory/work/work-item-1' })
    expect(await screen.findByRole('button', { name: 'Withdraw result: Haemoglobin' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Complete execution' })).toBeTruthy()
  })
})

describe('a patient whose name isn’t shown', () => {
  const NOT_HERE = 'The patient’s name isn’t shown, so this can’t be withdrawn here. Phone the clinician now.'
  it.each([
    ['no patient card', { patient: undefined }],
    ['a card without a name', { patient: { fullName: ' ', sex: 'female', dateOfBirth: '1990-01-01', healthIdLast4: 'AAA2' } }],
  ])('has no withdrawal, and says whom to phone: %s', async (_what, fields) => {
    await open(released(), [item(fields as Listed)])
    expect(await screen.findByText(NOT_HERE)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Withdraw result/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Correct: Haemoglobin' })).toBeTruthy()
  })

  it('names no clinician to phone where no doctor asked for it', async () => {
    await open(released(), [item({ patient: undefined, walkIn: walkInRow() })])
    expect(await screen.findByText('The patient’s name isn’t shown, so this can’t be withdrawn here. Phone the clinical lead now.')).toBeTruthy()
  })

  it('closes the window where the name goes while it is open', async () => {
    await open(released())
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    api.withdrawLabResult.mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT'))
    api.labWorkItems.mockResolvedValue({ items: [item({ patient: undefined } as Listed)] })
    await press(sheet)
    expect(await screen.findByText(NOT_HERE)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says nothing of it to someone who may not withdraw', async () => {
    as(LAB.filter(permission => permission !== 'lab.result.entered-in-error'))
    await open(released(), [item({ patient: undefined } as Listed)])
    await screen.findByText(/7\.1/)
    expect(screen.queryByText(NOT_HERE)).toBeNull()
  })
})

describe('the window', () => {
  it('names the test and the patient, asks why with nothing chosen, and says what happens', async () => {
    await open(released())
    const sheet = await openWindow()
    expect(within(sheet).getByRole('region', { name: 'Patient: Ada Example' })).toBeTruthy()
    expect(sheet.textContent).toContain('Haemoglobin')
    const why = within(sheet).getByRole('radiogroup', { name: 'Why?' })
    expect(within(why).getAllByRole('radio').map(radio => (radio as HTMLInputElement).checked)).toEqual([false, false, false, false, false])
    expect(within(why).getAllByRole('radio').map(radio => radio.closest('label')!.textContent)).toEqual(Object.values(REASONS))
    expect(sheet.textContent).toContain(`${ONCE_WITHDRAWN} The lab keeps a record.`)
    expect(sheet.textContent).not.toContain('no longer shown')
    expect(sheet.textContent).toContain('This can’t be undone. If the result was right after all, the test has to be requested again.')
    expect(sheet.textContent).toContain('Only the number is wrong, and the right one is this patient’s?')
    expect(sheet.textContent).not.toContain('The released result goes too.')
    // Focus goes to the question, and nothing is chosen by that.
    expect(document.activeElement).toBe(within(why).getAllByRole('radio')[0])
  })

  it('names the sample number and the value', async () => {
    await open(released())
    const sheet = await openWindow()
    expect(sheet.textContent).toContain('Sample number LAB-20261228-0000000001')
    expect(sheet.textContent).toMatch(/7\.1/)
    expect(sheet.textContent).not.toContain('SPC-1')
  })

  it('names the tube too where the request has several samples', async () => {
    api.labWorkItems.mockResolvedValue({ items: [item({ specimenStatuses: ['received', 'collected'] })] })
    api.labAccession.mockResolvedValue(accession([specimen(), specimen({ id: 'specimen-2', specimenIdentifier: 'SPC-2' })]))
    api.labExecutions.mockImplementation(async (_facility: string, id: string) => ({ items: id === 'specimen-1' ? [execution(released())] : [] }))
    renderDept(<Laboratory />, { route: '/provider/laboratory/work/work-item-1' })
    const sheet = await openWindow()
    expect(sheet.textContent).toContain('Sample number LAB-20261228-0000000001 · Venous blood, tube SPC-1')
    expect(sheet.textContent).not.toContain('SPC-2')
  })

  it('shows the released value, not the waiting one, where a correction waits, and says that both go', async () => {
    await open(beingCorrected())
    const sheet = await openWindow()
    expect(sheet.textContent).toMatch(/Released value.*7\.1/)
    expect(sheet.textContent).not.toMatch(/11\.7/)
    expect(sheet.textContent).toContain('The released result and the waiting correction both go.')
    expect(sheet.textContent).toContain('Only the correction is wrong?')
  })

  it.each([['entered', entered], ['released', released], ['being corrected', beingCorrected]] as const)('says to phone the clinician who asked for the test: %s', async (_state, make) => {
    await open(make())
    const sheet = await openWindow()
    expect(sheet.textContent).toContain(PHONE)
    expect(sheet.textContent).not.toMatch(/critical/i)
  })

  it('says for a critical value to phone who asked now, and nothing yet of whose sample it was', async () => {
    await open(critical())
    const sheet = await openWindow()
    expect(sheet.textContent).toContain(CRITICAL_WINDOW)
    expect(sheet.textContent).not.toMatch(/whose sample/)
    choose(sheet, 'other_person')
    expect(sheet.textContent).toContain(CRITICAL_WINDOW)
  })

  it('says it of the correction where only that is critical', async () => {
    await open(criticalWaiting())
    const sheet = await openWindow()
    expect(sheet.textContent).toContain(`The waiting correction was critical. ${PHONE_NOW}`)
    expect(sheet.textContent).not.toContain('This value was critical')
  })

  it('says it of an earlier version nobody released: the lab may have phoned it', async () => {
    await open(entered({ currentVersion: 2, revisions: [revision({ abnormalFlag: 'critical_candidate' }), revision({ version: 2, numericValue: 11.7, correctionReason: 'Typed 7.1 for 11.7' })] }))
    expect((await openWindow()).textContent).toContain(`An earlier version of this result was critical. ${PHONE_NOW}`)
  })

  it.each([['shown', criticalBefore], ['shown, with a critical correction waiting', criticalBeforeAndWaiting]] as const)('says it of an earlier released version where another one is %s', async (_state, make) => {
    await open(make())
    const sheet = await openWindow()
    expect(sheet.textContent).toMatch(/11\.7/)
    expect(sheet.textContent).toContain(`An earlier version of this result was critical. ${PHONE_NOW}`)
    expect(sheet.textContent).not.toMatch(/This value was critical|The waiting correction was critical/)
  })

  it('says it of the value shown, whatever another version was', async () => {
    const [first, second] = criticalBefore().revisions
    await open(released({ currentVersion: 2, currentReleasedVersion: 2, revisions: [first!, { ...second!, abnormalFlag: 'critical_candidate' }] }))
    const sheet = await openWindow()
    expect(sheet.textContent).toContain(CRITICAL_WINDOW)
    expect(sheet.textContent).not.toContain('An earlier version')
  })

  it('says that it can’t be undone, and what goes with it, before it asks why', async () => {
    await open(beingCorrected())
    const sheet = await openWindow()
    const why = within(sheet).getByRole('radiogroup', { name: 'Why?' })
    for (const words of ['This can’t be undone.', 'The released result and the waiting correction both go.']) {
      expect(within(sheet).getByText(words).compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING, words).toBeTruthy()
    }
  })

  it('asks whether only the number is wrong, and offers to correct it, before it asks why', async () => {
    await open(released())
    const sheet = await openWindow()
    const why = within(sheet).getByRole('radiogroup', { name: 'Why?' })
    for (const place of [within(sheet).getByText('Only the number is wrong, and the right one is this patient’s?'), within(sheet).getByRole('button', { name: 'Correct it instead' })]) {
      expect(place.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('does not say that doctors lose what they never saw', async () => {
    await open(entered())
    const sheet = await openWindow()
    expect(sheet.textContent).not.toMatch(/no longer shown|nobody who opens it/)
    // Urgent values are phoned before they are released, so somebody may know it.
    expect(sheet.textContent).toContain(`${PHONED} The doctor will see that the lab can’t give this result. The lab keeps a record.`)
    expect(sheet.textContent).not.toContain('Only the lab has seen it')
  })

  it('asks for a reason first, at the question, and sends nothing', async () => {
    await open(released())
    const sheet = await openWindow()
    await press(sheet)
    expect(api.withdrawLabResult).not.toHaveBeenCalled()
    const why = within(sheet).getByRole('radiogroup', { name: 'Why?' })
    expect(why.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(why.getAttribute('aria-describedby')!)!.textContent).toBe('Choose why.')
    expect(why.contains(document.activeElement)).toBe(true)
  })

  it('keeps it: nothing is sent, and focus goes back to the button', async () => {
    await open(released())
    trigger().focus()
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep it' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
    expect(api.withdrawLabResult).not.toHaveBeenCalled()
  })

  it('opens no correction while a changed result is being read again', async () => {
    await open(released())
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    api.withdrawLabResult.mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT'))
    let answer: (value: unknown) => void = () => {}
    api.labExecutions.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    await press(sheet)
    const instead = () => within(sheet).getByRole('button', { name: 'Correct it instead' })
    expect(instead().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(instead())
    expect(screen.queryByRole('form', { name: 'Correct result: Haemoglobin' })).toBeNull()
    await act(async () => { answer({ items: [execution(released({ currentVersion: 2, currentReleasedVersion: 2,
      revisions: [revision(RELEASED_REVISION), revision({ ...RELEASED_REVISION, version: 2, numericValue: 11.7 })] }))] }) })
    await waitFor(() => expect(instead().getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(instead())
    expect(screen.getByRole('form', { name: 'Correct result: Haemoglobin' })).toBeTruthy()
  })

  it('opens the correction instead', async () => {
    await open(released())
    fireEvent.click(within(await openWindow()).getByRole('button', { name: 'Correct it instead' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    const form = screen.getByRole('form', { name: 'Correct result: Haemoglobin' })
    await waitFor(() => expect(form.contains(document.activeElement)).toBe(true))
  })
})

describe('a result that was withdrawn', () => {
  it('sends the version shown with the reason, and says at once what to do, with no value and no other step', async () => {
    const heading = await withdraw(released())
    expect(api.withdrawLabResult).toHaveBeenCalledTimes(1)
    expect(api.withdrawLabResult).toHaveBeenCalledWith(DEMO_LABORATORY_ID, expect.objectContaining({ id: 'result-1', currentVersion: 1 }), 'other_person', expect.stringMatching(/^[0-9a-f-]{36}$/))
    expect(heading.contains(document.activeElement)).toBe(true)
    expect(text()).toContain(`Withdrawn by you at 10:14. ${NOT_SHOWN}`)
    expect(text()).not.toContain('Once you withdraw it')
    expect(text()).toContain('Reason: This result belongs to another person.')
    const steps = within(screen.getByRole('list', { name: 'What to do now' })).getAllByRole('listitem').map(step => step.textContent)
    expect(steps).toHaveLength(7)
    expect(steps[0]).toBe(PHONE)
    expect(steps[1]).toBe('Phone the ward or clinic too. Ask the doctor looking after this patient today to check what was done because of it.')
    expect(steps[2]).toMatch(/^Phone the clinical lead and the data protection officer now\. Do not write any patient’s name in a message\./)
    expect(steps[3]).toMatch(/right person gets their result/)
    expect(steps[4]).toBe('If this patient still needs the test, ask the doctor for a new request, and take a new sample. Use the same sample only if you are sure that just the typing was mixed up, '
      + 'and that it is this patient’s and still good. Then enter when it was really taken, not today’s time.')
    expect(steps[5]).toMatch(/printed copy/)
    expect(steps[6]).toBe('Tell the cash desk: the repeat should not be charged again.')
    await waitFor(() => expect(api.labExecutions).toHaveBeenCalledTimes(2))
    expect(text()).not.toMatch(VALUES)
    expect(text()).not.toMatch(/doctor (was|has been|is) told|entered in error/i)
    for (const name of [/^Correct/, /Withdraw result/, /Verify/, /Release/, /Print/, /Give result/, /Start/, /Record result/]) expect(screen.queryByRole('button', { name }), String(name)).toBeNull()
    expect(screen.queryByRole('link', { name: /Give result/ })).toBeNull()
  })

  it.each([
    ['sample_unusable', 5, /new sample/],
    ['result_not_reliable', 6, /other results from the same run/],
    ['wrong_test_or_double', 6, /right result is there/],
  ] as const)('gives the steps for %s, without the data protection officer', async (reason, count, own) => {
    await withdraw(released(), reason)
    const steps = within(screen.getByRole('list', { name: 'What to do now' })).getAllByRole('listitem')
    expect(steps).toHaveLength(count)
    expect(text()).toMatch(own)
    expect(text()).not.toMatch(/data protection officer/)
    expect(text().includes('The same sample may be used, but only if you are sure that it is this patient’s and still good. Then enter when it was really taken, not today’s time.'))
      .toBe(reason !== 'sample_unusable')
    expect(text()).not.toMatch(/whose it is/)
  })

  describe('of a walk-in', () => {
    const walkIn = walkInRow()
    const outside = { prescriberName: 'Dr Demo Outside', facilityName: 'Demo Clinic', writtenOn: null, prescriberEmail: null, prescriberPhone: null, photoFileId: null }
    const steps = () => within(screen.getByRole('list', { name: 'What to do now' })).getAllByRole('listitem').map(step => step.textContent)

    it('with no doctor: names none, and the lab makes the new request itself', async () => {
      await open(gone(released()), [item({ walkIn })])
      await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
      expect(steps().slice(0, 2)).toEqual(['No doctor asked for this test here. Phone the patient, and tell them not to use the result.',
        expect.stringMatching(/^Phone the clinical lead and the data protection officer now/)])
      expect(text()).toContain('If this patient still needs the test, make a new request, and take a new sample.')
      expect(steps().join(' ')).not.toMatch(/ask the doctor|the clinician who asked|ward or clinic/i)
    })

    it('released, and the wrong test or on the wrong request: who else is phoned if it was another person’s', async () => {
      const PRIVATE = 'If it was another person’s result: Phone the clinical lead and the data protection officer now. Do not write any patient’s name in a message.'
      await open(gone(released(), { reason: 'wrong_test_or_double' }), [item({ walkIn })])
      await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
      expect([steps().includes(PRIVATE), steps().join(' ').includes('Find out whose sample')]).toEqual([true, false])
    })

    it('never released, with no doctor: only whoever was phoned before has to be phoned', async () => {
      await open(gone(entered(), { reason: 'result_not_reliable' }), [item({ walkIn })])
      const heading = await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
      expect(steps()).toHaveLength(3)
      expect(steps()[0]).toBe(PHONED)
      expect(heading.closest('section')!.textContent).not.toMatch(/doctor|clinician|Phone the patient/i)
    })

    it('with a doctor on the form: phones them, and the lab makes the new request', async () => {
      // The form comes with the request: the list doesn't carry it.
      api.labWalkInRequest.mockResolvedValue(walkInRequest({}, undefined, { outside: { ...outside, paperReference: null } }))
      await open(gone(released()), [item({ walkIn } as Listed)])
      await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
      expect(steps()[0]).toBe(PHONE)
      expect(text()).toContain('If this patient still needs the test, make a new request')
      expect(text()).not.toMatch(/ask the doctor for a new request/)
    })

    it('doesn’t say that no doctor asked while the request can’t be read', async () => {
      api.labWalkInRequest.mockRejectedValue(new Error('offline'))
      await open(critical(), [item({ walkIn })])
      const sheet = await openWindow()
      expect(sheet.textContent).toContain('This value was critical. If a doctor asked for this test, phone that doctor now. If not, phone the patient now. Tell them not to use the result, and to go to a hospital now if they feel unwell.')
      expect(sheet.textContent).not.toMatch(/No doctor asked/)
    })

    it('nor once it is withdrawn', async () => {
      api.labWalkInRequest.mockRejectedValue(new Error('offline'))
      await open(gone(released()), [item({ walkIn })])
      await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
      expect(steps()[0]).toBe('If a doctor asked for this test, phone that doctor now. If not, phone the patient, and tell them not to use the result.')
    })

    it('the window names no doctor either', async () => {
      await open(critical(), [item({ walkIn })])
      const sheet = await openWindow()
      expect(sheet.textContent).toContain('This value was critical. No doctor asked for this test here. Phone the patient now. Tell them not to use the result, and to go to a hospital now if they feel unwell.')
      expect(sheet.textContent).not.toMatch(/Phone the clinician/)
    })

    describe.each([['a child’s', { walkIn: { ...walkIn, age: { value: 17, unit: 'years' } } }], ['one whose age isn’t known', { walkIn: { ...walkIn, age: null }, patient: { fullName: 'Ada Example', sex: 'female', dateOfBirth: null, healthIdLast4: null } }]])('%s', (_whose, who) => {
      const ADULT = 'hone the patient, or the adult named for a child, and tell them not to use the result.'
      const ADULT_NOW = 'hone the patient, or the adult named for a child, now. Tell them not to use the result, and to go to a hospital now if they feel unwell.'
      it('names the adult to phone', async () => {
        await open(gone(released()), [item(who as Partial<Listed>)])
        await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
        expect(steps()[0]).toBe(`No doctor asked for this test here. P${ADULT}`)
      })
      it('also in the window, for a critical value', async () => {
        await open(critical(), [item(who as Partial<Listed>)])
        expect((await openWindow()).textContent).toContain(`This value was critical. No doctor asked for this test here. P${ADULT_NOW}`)
      })
      it('and while the request can’t be read', async () => {
        api.labWalkInRequest.mockRejectedValue(new Error('offline'))
        await open(critical(), [item(who as Partial<Listed>)])
        expect((await openWindow()).textContent).toContain(`If a doctor asked for this test, phone that doctor now. If not, p${ADULT_NOW}`)
      })
      it('and once it is withdrawn', async () => {
        api.labWalkInRequest.mockRejectedValue(new Error('offline'))
        await open(gone(released()), [item(who as Partial<Listed>)])
        await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
        expect(steps()[0]).toBe(`If a doctor asked for this test, phone that doctor now. If not, p${ADULT}`)
      })
      it('first of all where a critical one may still be true', async () => {
        await open(gone(critical(), { reason: 'sample_unusable' }), [item(who as Partial<Listed>)])
        await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
        expect(steps()[0]).toBe('This value was critical. It may still be true for this patient. Phone them, or the adult named for a child, now: they should go to a hospital now if they feel unwell. Make a new request now, and take a new sample at once.')
      })
    })

    it('a critical one that may still be true, with no doctor: the lab makes the new request itself, now', async () => {
      await open(gone(critical(), { reason: 'sample_unusable' }), [item({ walkIn })])
      await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
      expect(steps().slice(0, 2)).toEqual(['This value was critical. It may still be true for this patient. Phone them now: they should go to a hospital now if they feel unwell. Make a new request now, and take a new sample at once.',
        'No doctor asked for this test here. Phone the patient, and tell them not to use the result.'])
      expect(steps().join(' ')).not.toMatch(/still needs the test|ask the doctor/i)
    })

    it('a critical one never released, with no doctor: names nobody who asked, and never says that it was released', async () => {
      await open(entered({ revisions: [revision({ abnormalFlag: 'critical_candidate' })] }), [item({ walkIn })])
      const sheet = await openWindow()
      expect(within(sheet).getByText('This value was critical.')).toBeTruthy()
      expect(sheet.textContent).toContain(`${PHONED} The lab keeps a record.`)
      // The one thing asked of a walk-in's result that nobody has checked.
      expect(sheet.textContent!.replace('Does this result need a doctor now?', '')).not.toMatch(/clinician|doctor|Phone the patient/i)
    })
  })

  const stepsNow = () => within(screen.getByRole('list', { name: 'What to do now' })).getAllByRole('listitem').map(step => step.textContent)

  it.each([
    ['sample_mix_up', [CRITICAL, STILL_TRUE, PHONE]],
    ['sample_unusable', [`This value was critical. ${STILL_TRUE}`, PHONE]],
    ['result_not_reliable', [`This value was critical. ${STILL_TRUE}`, PHONE]],
  ] as const)('a critical one that may still be true (%s): asks for a new request and a new sample at once, whether or not it is still needed', async (reason, first) => {
    await withdraw(critical(), reason)
    expect(stepsNow().slice(0, first.length)).toEqual(first)
    expect(text()).not.toMatch(/still needs the test|The same sample may be used/)
    expect(text()).not.toMatch(VALUES)
    if (reason !== 'sample_mix_up') expect(text()).not.toMatch(/whose sample/)
  })

  it('a critical one with no reason known may still be true too', async () => {
    await open(gone(critical(), { reason: null }))
    await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    expect(stepsNow().slice(0, 2)).toEqual([`This value was critical. ${STILL_TRUE}`, PHONE])
    expect(text()).not.toMatch(/still needs the test|whose sample/)
  })

  it('a critical one that was the wrong test, or entered twice: asks to check now that the right result is there, once', async () => {
    await withdraw(critical(), 'wrong_test_or_double')
    expect(stepsNow().slice(0, 2)).toEqual(['This value was critical. Check now that the right result is there.', PHONE])
    expect(text()).not.toMatch(/Check that the right result is there|whose sample|may still be true/)
    expect(text()).toMatch(/If this patient still needs the test, ask the doctor for a new request/)
  })

  it('a critical one of another person: a new sample only if this patient still needs the test', async () => {
    await withdraw(critical())
    expect(stepsNow()[0]).toBe(CRITICAL)
    expect(text()).not.toMatch(/may still be true/)
    expect(text()).toMatch(/If this patient still needs the test, ask the doctor for a new request/)
  })

  it('a second person’s graver reason adds its line, and the value stays named once', async () => {
    await withdraw(critical(), 'other_person', withdrawal(critical(), { reason: 'sample_unusable', byYou: false, again: true }))
    expect(stepsNow().slice(0, 3)).toEqual([CRITICAL, STILL_TRUE, PHONE])
  })

  it.each([['critical', critical, 'This value'], ['with a critical correction waiting', criticalWaiting, 'The waiting correction']] as const)('says first whose clinician to phone where it was %s', async (_state, make, which) => {
    await withdraw(make())
    const steps = stepsNow()
    expect(steps.slice(0, 2)).toEqual([`${which} was critical. ${FIND_OUT}`, PHONE])
    expect(steps).toHaveLength(8)
    expect(text()).not.toMatch(VALUES)
  })

  it('says first that an earlier version was critical, where only that was', async () => {
    await withdraw(criticalBefore())
    const steps = within(screen.getByRole('list', { name: 'What to do now' })).getAllByRole('listitem').map(step => step.textContent)
    expect(steps.slice(0, 2)).toEqual([`An earlier version of this result was critical. ${FIND_OUT}`, PHONE])
    expect(text()).not.toMatch(VALUES)
  })

  it('still says it when the page is opened again', async () => {
    await open(gone(critical(), { byYou: false }))
    await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    expect(text()).toContain(CRITICAL)
    expect(text()).toContain(PHONE)
  })

  it('never released: phones who asked and asks for a new request only, and says what the doctor will see', async () => {
    await withdraw(entered(), 'sample_unusable')
    expect(text()).toContain('The doctor will see that the lab can’t give this result.')
    expect(stepsNow()).toEqual([PHONE, PHONED, 'If this patient still needs the test, ask the doctor for a new request, and take a new sample.'])
    expect(text()).not.toMatch(/Phone the ward|cash desk|printed copy|no longer shown/)
  })

  it('stays so when it is opened again: by whom, when, why and the steps', async () => {
    await open(gone(released(), { reason: 'sample_mix_up', byYou: false }))
    await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    expect(text()).toContain(`Withdrawn by a colleague at 10:14. ${NOT_SHOWN}`)
    expect(text()).toContain('Reason: The sample may not be this patient’s.')
    expect(screen.getByRole('list', { name: 'What to do now' })).toBeTruthy()
    expect(text()).not.toMatch(VALUES)
    expect(screen.queryByRole('button', { name: /Correct|Verify|Release|Print|Start|Withdraw/ })).toBeNull()
    expect(screen.queryByRole('form', { name: /Enter result/ })).toBeNull()
  })

  it('is not offered to start again to someone who can’t read its tests', async () => {
    as(['lab.work-item.read', 'lab.accession.read', 'lab.execution.start'])
    api.labWorkItems.mockResolvedValue({ items: [item({ openWork: false, withdrawn: true } as Listed)] })
    api.labAccession.mockResolvedValue(accession())
    renderDept(<Laboratory />, { route: '/provider/laboratory/work/work-item-1' })
    expect(await screen.findByText(/^The lab withdrew this result\./)).toBeTruthy()
    await act(async () => {})
    expect(screen.queryByRole('button', { name: /Start/ })).toBeNull()
    expect(screen.queryByRole('link', { name: /Give result/ })).toBeNull()
  })

  it('says the day where it was another day', async () => {
    vi.setSystemTime(new Date('2027-01-03T10:00:00.000Z'))
    await open(gone(released()))
    await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    expect(text()).toContain('Withdrawn by you on 29 Dec 2026, 10:14.')
  })

  it('a second person learns that it was already withdrawn, with the first reason, and the steps for a graver one of theirs', async () => {
    await withdraw(released(), 'other_person', withdrawal(released(), { reason: 'sample_unusable', byYou: false, again: true }))
    expect(text()).toContain('Already withdrawn by a colleague at 10:14.')
    expect(text()).toContain('Reason: The sample was not good enough.')
    expect(text()).toContain('You chose: This result belongs to another person.')
    expect(text()).toMatch(/Phone the clinical lead and the data protection officer now/)
  })

  it('stays said where the record can’t be read again after it', async () => {
    await open(released())
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    api.withdrawLabResult.mockResolvedValueOnce(withdrawal(released()))
    api.labExecutions.mockRejectedValue(problem(503))
    await press(sheet)
    await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    await waitFor(() => expect(api.labExecutions).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('list', { name: 'What to do now' })).toBeTruthy()
    expect(text()).not.toMatch(VALUES)
  })

  it('stays open where the list no longer holds it', async () => {
    await open(released())
    api.labWorkItems.mockResolvedValue({ items: [] })
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    api.withdrawLabResult.mockResolvedValueOnce(withdrawal(released()))
    reads(gone(released()))
    await press(sheet)
    await waitFor(() => expect(api.labWorkItems).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(screen.getByRole('list', { name: 'What to do now' })).toBeTruthy()
  })

  it('asks to check the other tests of the same request after a mix-up', async () => {
    // Nobody who walked in has a patient here, so the third, another person's, is never taken for theirs.
    const of = (walkIn = walkInRow()) => ({ walkIn, patientId: null })
    await open(gone(released()), [item(of()), item({ id: 'work-item-2', testName: 'White cells', accessionId: 'accession-2', ...of() }),
      item({ id: 'work-item-3', testName: 'Urea', accessionId: 'accession-3', ...of(walkInRow({ requestId: 'lr-2' })) })])
    await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    expect(screen.getByRole('heading', { name: 'Also on this request' }).closest('section')!.textContent).toContain('These may be wrong too. Check each one.')
    expect(others('Also on this request')).toEqual([expect.stringMatching(/^White cells/)])
  })

  /** A work item as lab-api sends one of this facility's own (lab-work-items.service.ts `project` and `list`): the group's id, and no `request`. */
  const sent = (overrides: object = {}) => ({ id: 'work-item-1', patientId: PATIENT, facilityId: DEMO_LABORATORY_ID, sourceEhrOrderVersion: 1, status: 'accepted',
    priority: 'routine', acceptedAt: '2026-12-28T08:00:00.000Z', version: 1, sourceEhrOrderId: 'b0000000-0000-4000-8000-000000000001', requestGroupId: null,
    testName: 'Haemoglobin', accessionId: 'accession-1', accessionNumber: 'LAB-20261228-0000000001', specimenStatuses: ['received'], openWork: true,
    clinicalIndication: null, ...overrides }) as unknown as LabWorkItem
  const GROUP = 'c0000000-0000-4000-8000-000000000001'
  const others = (heading: string) => within(screen.getByRole('heading', { name: heading }).closest('section')!).getAllByRole('link').map(link => link.textContent)

  it('finds the other tests of the request by the group Lab sends', async () => {
    await open(gone(released()), [sent({ requestGroupId: GROUP }), sent({ id: 'work-item-2', testName: 'White cells', requestGroupId: GROUP, accessionId: 'accession-2' }),
      sent({ id: 'work-item-3', testName: 'Urea', patientId: 'another-patient', accessionId: 'accession-3' })])
    await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    expect(others('Also on this request')).toEqual([expect.stringMatching(/^White cells/)])
    expect(text()).toContain('These may be wrong too. Check each one.')
    expect(text()).not.toContain(GROUP)
  })

  it('where tests are not grouped, lists after a mix-up those this patient had sent to the lab the same day', async () => {
    const items = [sent(), sent({ id: 'work-item-2', testName: 'White cells', accessionId: 'accession-2', acceptedAt: '2026-12-28T22:30:00.000Z' }),
      sent({ id: 'work-item-3', testName: 'Urea', patientId: 'another-patient' }), sent({ id: 'work-item-4', testName: 'Sodium', acceptedAt: '2026-12-28T23:30:00.000Z' }),
      sent({ id: 'work-item-5', testName: 'Lipids', acceptedAt: null })]
    const first = await open(gone(released()), items)
    await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    // By the day in Lagos: 22:30 UTC is still that day, 23:30 is not.
    expect(others('Sent to the lab the same day')).toEqual([expect.stringMatching(/^White cells/)])
    expect(text()).toContain('These may be wrong too. Check each one.')
    first.unmount()
    // Nothing doubts them for another reason, or before.
    for (const result of [gone(released(), { reason: 'sample_unusable' }), released()]) {
      const view = await open(result, items)
      await act(async () => {})
      expect(text()).not.toMatch(/Sent to the lab the same day|These may be wrong too/)
      view.unmount()
    }
  })

  it('keeps its values for the lab in its history alone, each marked Withdrawn, so that the doctor can be told what it was', async () => {
    const result = gone(beingCorrected())
    await open(result)
    api.labResultHistory.mockResolvedValue(result)
    const view = await screen.findByRole('button', { name: 'View result history' })
    expect(text()).toContain('Only the lab can still read what this result was. View the history if the doctor asks for the number.')
    expect(text()).not.toMatch(VALUES)
    fireEvent.click(view)
    const versions = (await screen.findByText(/^Version 2 · Withdrawn/)).closest('ul')!
    const [first, second] = within(versions).getAllByRole('listitem')
    for (const entry of [first!, second!]) {
      expect(entry.querySelector('summary')!.textContent).toMatch(/^Version \d · Withdrawn/)
      expect(entry.textContent).toContain('Withdrawn: do not use this value.')
    }
    expect(first!.textContent).toContain('7.1 g/dL')
    expect(second!.textContent).toContain('11.7 g/dL')
    expect(second!.textContent).toContain('Typed 7.1 for 11.7')
    // Nowhere else, and never as a result that stands.
    const elsewhere = document.body.cloneNode(true) as HTMLElement
    elsewhere.querySelectorAll('ul').forEach(list => { if (/Version 2 · Withdrawn/.test(list.textContent ?? '')) list.remove() })
    expect(elsewhere.textContent).not.toMatch(VALUES)
    expect(versions.textContent).not.toMatch(/entered in error| · released/i)
  })

  it('shows no value in the history to someone who is not lab staff, as an administrator who reads the lab’s work', async () => {
    as(['lab.work-item.read', 'lab.accession.read', 'lab.execution.read', 'lab.result.released.read'])
    const result = gone(beingCorrected())
    await open(result)
    api.labResultHistory.mockResolvedValue(result)
    fireEvent.click(await screen.findByRole('button', { name: 'View result history' }))
    expect(await screen.findByText(/^Version 2 · Withdrawn/)).toBeTruthy()
    expect(text()).not.toMatch(VALUES)
    expect(text()).not.toMatch(/entered in error|Typed|Only the lab can still read/i)
  })

  it('a newer version saved on top of a withdrawn one can only be withdrawn', async () => {
    await open(entered({ currentVersion: 2, revisions: [revision({ verificationStatus: 'entered_in_error' }), revision({ version: 2, numericValue: 9.9 })] }))
    expect(await screen.findByText(/An earlier version of this result was withdrawn/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Withdraw result: Haemoglobin' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^(Correct|Verify|Release)/ })).toBeNull()
  })
})

describe('a press that did not withdraw it, said beside the buttons', () => {
  async function refused(error: HidApiError, result = released(), items?: LabWorkItem[]) {
    await open(result, items)
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    // Asked of a walk-in's result that nobody has checked.
    const doctor = within(sheet).queryByRole('radiogroup', { name: 'Does this result need a doctor now?' })
    expect(doctor !== null).toBe(items !== undefined && result.status === 'entered_unverified')
    if (doctor) fireEvent.click(within(doctor).getByRole('radio', { name: 'No' }))
    api.withdrawLabResult.mockRejectedValueOnce(error)
    await press(sheet)
    return sheet
  }

  it.each([['no route (404)', problem(404, 'NOT_FOUND')], ['a gateway without it', problem(404, 'API_ROUTE_NOT_FOUND')]])('a backend that has %s: it can’t be done yet, and the result stays as it was', async (_what, error) => {
    const sheet = await refused(error)
    expect(saidByButtons(sheet)).toBe('This can’t be done yet. The result was not withdrawn. Phone the doctor and the clinical lead now.')
    expect(api.labExecutions).toHaveBeenCalledTimes(1)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep it' }))
    // Still said beside the button, and everything else as before.
    expect(screen.getByText(/^This can’t be done yet/)).toBeTruthy()
    expect(screen.getByText(/7\.1/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Correct: Haemoglobin' })).toBeTruthy()
  })

  it('a result Lab does not have here is another matter', async () => {
    expect(saidByButtons(await refused(problem(404, 'LAB_RESULT_NOT_FOUND')))).toBe('You can’t withdraw this result here. Phone the doctor and the clinical lead now.')
  })

  it.each([['no answer', problem(0, 'NETWORK_ERROR')], ['a timeout', problem(408, 'REQUEST_TIMEOUT')], ['a fault', problem(503, 'DEPENDENCY_UNAVAILABLE')]])('%s: we don’t know, and pressing again sends the same request', async (_what, error) => {
    const sheet = await refused(error)
    expect(saidByButtons(sheet)).toBe('We don’t know if it was withdrawn. Press again: it can’t be done twice.')
    expect(within(sheet).queryByRole('button', { name: 'Keep it' })).toBeNull()
    api.withdrawLabResult.mockResolvedValueOnce(withdrawal(released()))
    reads(gone(released()))
    await press(sheet)
    expect(api.withdrawLabResult.mock.calls[1]).toEqual(api.withdrawLabResult.mock.calls[0])
    expect(await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })).toBeTruthy()
  })

  it('no answer, closed and opened again: still said, and still the same request', async () => {
    const sheet = await refused(problem(0, 'NETWORK_ERROR'))
    const closers = within(sheet).getAllByRole('button', { name: 'Close' })
    fireEvent.click(closers.at(-1)!)
    expect(screen.getByText(/^We don’t know if it was withdrawn/)).toBeTruthy()
    const again = await openWindow()
    choose(again, 'other_person')
    api.withdrawLabResult.mockResolvedValueOnce(withdrawal(released()))
    await press(again)
    expect(api.withdrawLabResult.mock.calls[1]![3]).toBe(api.withdrawLabResult.mock.calls[0]![3])
  })

  it.each([['the results', api.labExecutions], ['the request', api.labAccession]])('no answer, and %s can’t be read since: still says that it was critical, in the window and once it is closed', async (_what, read) => {
    await open(critical())
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    api.withdrawLabResult.mockRejectedValueOnce(problem(503, 'DEPENDENCY_UNAVAILABLE'))
    read.mockRejectedValue(problem(503))
    await press(sheet)
    await waitFor(() => expect(sheet.textContent).not.toMatch(VALUES))
    expect(sheet.textContent).toContain(CRITICAL_WINDOW)
    fireEvent.click(within(sheet).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText(/^We don’t know if it was withdrawn/)).toBeTruthy()
    expect(screen.getByText(CRITICAL_WINDOW)).toBeTruthy()
    expect(text()).not.toMatch(VALUES)
  })

  it('no answer, closed with the value still shown: says beside the button that it was critical', async () => {
    const sheet = await refused(problem(0, 'NETWORK_ERROR'), critical())
    fireEvent.click(within(sheet).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(screen.getByText(/^We don’t know if it was withdrawn/).closest('[data-intent]')!.textContent).toContain(CRITICAL_WINDOW)
  })

  it('no answer, but the record read again shows it withdrawn: the steps show', async () => {
    await open(released())
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    api.withdrawLabResult.mockRejectedValueOnce(problem(0, 'NETWORK_ERROR'))
    reads(gone(released()))
    await press(sheet)
    expect(await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(text()).not.toMatch(/We don’t know/)
  })

  it('changed meanwhile: it is read again, shown as it is now, and withdrawn at that version with a new key', async () => {
    await open(released())
    const sheet = await openWindow()
    choose(sheet, 'other_person')
    api.withdrawLabResult.mockRejectedValueOnce(problem(412, 'VERSION_CONFLICT'))
    const now = released({ currentVersion: 2, currentReleasedVersion: 2, revisions: [revision(RELEASED_REVISION), revision({ ...RELEASED_REVISION, version: 2, numericValue: 11.7 })] })
    reads(now)
    await press(sheet)
    expect(saidByButtons(sheet)).toBe('This result changed after you opened it. It was not withdrawn. Check it as it is now, then press again if it is still wrong.')
    await waitFor(() => expect(sheet.textContent).toContain('11.7'))
    api.withdrawLabResult.mockResolvedValueOnce(withdrawal(now))
    await press(sheet)
    expect(api.withdrawLabResult.mock.calls[1]![1]).toMatchObject({ currentVersion: 2 })
    expect(api.withdrawLabResult.mock.calls[1]![3]).not.toBe(api.withdrawLabResult.mock.calls[0]![3])
  })

  it.each([
    ['403', problem(403, 'LAB_EXECUTION_ACCESS_DENIED'), 'You can’t withdraw this result. Phone the doctor and the clinical lead now.'],
    ['an order from another facility', problem(409, 'ORDER_FROM_ANOTHER_FACILITY'), 'This order came from another facility, so its result can’t be withdrawn here. Phone that facility now.'],
    ['another reason', problem(409, 'SOMETHING_ELSE'), /^The result was not withdrawn\. /],
  ])('%s: says that it was not withdrawn', async (_what, error, words) => {
    const said = saidByButtons(await refused(error))
    if (typeof words === 'string') expect(said).toBe(words)
    else expect(said).toMatch(words)
    expect(said).not.toMatch(/SOMETHING_ELSE|Refused/)
  })

  describe.each([
    ['403', problem(403, 'LAB_EXECUTION_ACCESS_DENIED'), 'You can’t withdraw this result.'],
    ['no such result', problem(404, 'LAB_RESULT_NOT_FOUND'), 'You can’t withdraw this result here.'],
    ['no route yet', problem(404, 'NOT_FOUND'), 'This can’t be done yet. The result was not withdrawn.'],
  ])('of a walk-in that no doctor asked for, it names no doctor to phone: %s', (_what, error, words) => {
    const walkIn = walkInRow()
    it.each([['released', released], ['released, a correction waiting', beingCorrected]] as const)('%s: the patient first, then the clinical lead', async (_state, make) => {
      const sheet = await refused(error, make(), [item({ walkIn })])
      expect(saidByButtons(sheet)).toBe(`${words} Phone the patient, and tell them not to use the result. Then phone the clinical lead now.`)
      expect(sheet.textContent).not.toMatch(/Phone the doctor/)
    })
    it('a child’s: the patient, or the adult named', async () => {
      const sheet = await refused(error, released(), [item({ walkIn: { ...walkIn, age: { value: 6, unit: 'months' } } })])
      expect(saidByButtons(sheet)).toBe(`${words} Phone the patient, or the adult named for a child, and tell them not to use the result. Then phone the clinical lead now.`)
    })
    it.each([['entered', entered], ['checked', checked]] as const)('%s, never released: the clinical lead only', async (_state, make) => {
      const sheet = await refused(error, make(), [item({ walkIn })])
      expect(saidByButtons(sheet)).toBe(`${words} Phone the clinical lead now.`)
      expect(sheet.textContent).not.toMatch(/Phone the (doctor|patient)/)
    })
  })

  it('a changed reason is another request', async () => {
    const sheet = await refused(problem(0, 'NETWORK_ERROR'))
    choose(sheet, 'sample_mix_up')
    api.withdrawLabResult.mockResolvedValueOnce(withdrawal(released(), { reason: 'sample_mix_up' }))
    await press(sheet)
    expect(api.withdrawLabResult.mock.calls[1]![3]).not.toBe(api.withdrawLabResult.mock.calls[0]![3])
  })
})

describe('a colleague withdrew it while this page was open', () => {
  it('a check is refused: the page reads it again and says why', async () => {
    await open(entered())
    fireEvent.click(await screen.findByRole('button', { name: 'Verify result version' }))
    const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
    fireEvent.change(within(sheet).getByLabelText('Verification reason'), { target: { value: 'Looks right' } })
    api.verifyLabResult.mockRejectedValueOnce(problem(409, 'LAB_RESULT_WITHDRAWN'))
    reads(gone(entered(), { byYou: false }))
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
    expect(await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })).toBeTruthy()
    expect(screen.getByText('This result was withdrawn, so this was not saved.')).toBeTruthy()
    expect(text()).not.toMatch(VALUES)
    expect(screen.getByRole('heading', { level: 2, name: /Withdrawn/ }).contains(document.activeElement)).toBe(true)
  })

  /** Types a correction of the result shown and sends it; Lab answers `code`. */
  const correct = async (code: string) => {
    fireEvent.click(await screen.findByRole('button', { name: 'Correct: Haemoglobin' }))
    const form = screen.getByRole('form', { name: 'Correct result: Haemoglobin' })
    fireEvent.change(form.querySelector('#lab-value-execution-1')!, { target: { value: '9.4' } })
    fireEvent.change(form.querySelector('#lab-reason-execution-1')!, { target: { value: 'Typed wrongly (fictional)' } })
    await act(async () => { fireEvent.submit(form) })
    const sheet = await screen.findByRole('dialog')
    api.correctLabResult.mockRejectedValueOnce(problem(409, code))
    await act(async () => { fireEvent.click(within(sheet).getAllByRole('button').at(-1)!) })
    expect(api.correctLabResult).toHaveBeenCalledTimes(1)
  }
  const TYPED = /What was typed here|You typed|9\.4|changed somewhere else|changed a moment ago/

  it('a correction is refused: says only that it was withdrawn, never the value typed for it', async () => {
    await open(released())
    let answer: (value: unknown) => void = () => {}
    api.labExecutions.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    await correct('LAB_RESULT_WITHDRAWN')
    // Also before the request has been read again.
    expect(screen.getByText('This result was withdrawn, so this was not saved.')).toBeTruthy()
    expect(text()).not.toMatch(TYPED)
    await act(async () => { answer({ items: [execution(gone(released(), { byYou: false }))] }) })
    const heading = await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })
    await waitFor(() => expect(heading.contains(document.activeElement)).toBe(true))
    expect(screen.getByText('This result was withdrawn, so this was not saved.')).toBeTruthy()
    expect(text()).not.toMatch(TYPED)
    expect(text()).not.toMatch(VALUES)
  })

  it('a correction refused because the request only moved on reads that it was withdrawn: no value typed stands beside it', async () => {
    await open(released())
    reads(gone(released(), { byYou: false }))
    await correct('RESULT_VERSION_CONFLICT')
    expect(await screen.findByRole('heading', { level: 2, name: /Withdrawn/ })).toBeTruthy()
    expect(text()).not.toMatch(/What was typed here|You typed|9\.4/)
    expect(text()).not.toMatch(VALUES)
  })

  describe('on a request with two samples', () => {
    const second = (result: LabResult) => execution(result, { id: 'execution-2', specimenId: 'specimen-2', test: { codeSystem: 'LOINC', code: '6690-2', name: 'White cells' } })
    const readBoth = (one: LabResult, two: LabResult) => api.labExecutions.mockImplementation(async (_facility: string, id: string) => ({
      items: id === 'specimen-1' ? [execution(one)] : [second({ ...two, id: 'result-2', executionId: 'execution-2' })] }))
    const openBoth = async (one: LabResult, two: LabResult) => {
      api.labWorkItems.mockResolvedValue({ items: [item({ specimenStatuses: ['received', 'received'] })] })
      api.labAccession.mockResolvedValue(accession([specimen(), specimen({ id: 'specimen-2', specimenIdentifier: 'SPC-2' })]))
      readBoth(one, two)
      renderDept(<Laboratory />, { route: '/provider/laboratory/work/work-item-1' })
      await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })
      // Both tests on the page: a late first read would take the answer meant for the next one.
      await screen.findByRole('button', { name: 'Correct: White cells' })
    }
    /** Checks the test at `at`, which a colleague withdrew meanwhile. */
    const checkRefused = async (at: number) => {
      fireEvent.click((await screen.findAllByRole('button', { name: 'Verify result version' }))[at]!)
      const sheet = await screen.findByRole('dialog', { name: 'Verify result version' })
      fireEvent.change(within(sheet).getByLabelText('Verification reason'), { target: { value: 'Looks right' } })
      api.verifyLabResult.mockRejectedValueOnce(problem(409, 'LAB_RESULT_WITHDRAWN'))
      await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Verify result version' })) })
      await screen.findByText('This result was withdrawn, so this was not saved.')
    }

    it('the correction of the other test stays open as it was typed', async () => {
      await openBoth(entered(), entered())
      fireEvent.click(await screen.findByRole('button', { name: 'Correct: White cells' }))
      const value = () => document.querySelector<HTMLInputElement>('#lab-value-execution-2')
      fireEvent.change(value()!, { target: { value: '5.6' } })
      readBoth(gone(entered(), { byYou: false }), entered())
      await checkRefused(0)
      expect(await screen.findByRole('heading', { level: 2, name: /Withdrawn: Haemoglobin/ })).toBeTruthy()
      expect(value()?.value).toBe('5.6')
      expect(text()).not.toMatch(TYPED)
    })

    it('focus goes to the test whose step was refused, not to one withdrawn before', async () => {
      await openBoth(gone(entered(), { byYou: false }), entered())
      readBoth(gone(entered(), { byYou: false }), gone(entered(), { byYou: false }))
      await checkRefused(0)
      const heading = await screen.findByRole('heading', { level: 2, name: /Withdrawn: White cells/ })
      await waitFor(() => expect(heading.contains(document.activeElement)).toBe(true))
    })
  })

  it('a correction refused because a colleague corrected it first still shows what was typed', async () => {
    await open(released())
    reads(beingCorrected())
    await correct('RESULT_VERSION_CONFLICT')
    expect(await screen.findByText(/This request was changed somewhere else first, so your step was not saved/)).toBeTruthy()
    expect(text()).toMatch(/9\.4/)
  })
})

describe('the lab’s lists', () => {
  it('a finished test whose result was withdrawn has nothing left to enter, start or give', () => {
    expect(stageFrom({ accessioned: true, specimens: ['received'], executions: ['completed'], results: ['entered_in_error'] })).toBe('done')
    // Another sample of it still has work.
    expect(stageFrom({ accessioned: true, specimens: ['received', 'received'], executions: ['completed'], results: ['entered_in_error'] })).toBe('testing')
    expect(stageFrom({ accessioned: true, specimens: ['received', 'required'], executions: ['completed'], results: ['entered_in_error'] })).not.toBe('done')
    expect(stageFrom({ accessioned: true, specimens: ['received', 'received'], executions: ['completed', 'completed'], results: ['entered_in_error'] })).toBe('enter')
  })

  it('the work list says Withdrawn under Done, apart from finished work, and offers no result to give', async () => {
    const request = { id: 'request-1', number: 'R-1' }
    api.labWorkItems.mockResolvedValue({ items: [item({ openWork: false, withdrawn: true, request } as Listed),
      item({ id: 'work-item-2', testName: 'White cells', openWork: false, request } as Listed)] })
    renderDept(<Laboratory />, { route: '/provider/laboratory/work?stage=done' })
    const card = await screen.findByRole('button', { name: /^See what to do: Ada Example, Haemoglobin$/ })
    expect(within(card.closest('li')!).getByText(/^Withdrawn/)).toBeTruthy()
    expect(within(card.closest('li')!).queryByText(/Finished|Waiting/)).toBeNull()
    expect(screen.getByRole('button', { name: /^Give result: Ada Example, White cells$/ })).toBeTruthy()
  })

  it('Results leaves it out, and its address shows no result', async () => {
    api.labWorkItems.mockResolvedValue({ items: [item({ openWork: false, withdrawn: true } as Listed),
      item({ id: 'work-item-2', testName: 'White cells', openWork: false } as Listed)] })
    api.labAccession.mockResolvedValue(accession())
    reads(gone(released()))
    const view = renderDept(<Results />, { route: '/provider/laboratory/results' })
    expect((await screen.findAllByRole('link')).map(link => link.getAttribute('href'))).toEqual(['/provider/laboratory/results/work-item-2'])
    view.unmount()
    renderDept(<Results />, { route: '/provider/laboratory/results/work-item-1' })
    expect(await screen.findByText('The lab withdrew this result. There is no released result to show.')).toBeTruthy()
    expect(text()).not.toMatch(VALUES)
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
  })

  it('Results reads again before it prints: a result withdrawn since is not printed, nor shown any more', async () => {
    api.labWorkItems.mockResolvedValue({ items: [item({ openWork: false } as Listed)] })
    api.labAccession.mockResolvedValue(accession())
    reads(released())
    renderDept(<Results />, { route: '/provider/laboratory/results/work-item-1' })
    await screen.findByText('7.1')
    reads(gone(released()))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print' })) })
    expect(paper.start).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(paper.cancel).toHaveBeenCalled())
    expect(paper.run).not.toHaveBeenCalled()
    expect(text()).not.toMatch(VALUES)
    expect(screen.getByRole('alert').textContent).toMatch(/not printed/)
  })

  it('Results prints what is still as shown', async () => {
    api.labWorkItems.mockResolvedValue({ items: [item({ openWork: false } as Listed)] })
    api.labAccession.mockResolvedValue(accession())
    reads(released())
    renderDept(<Results />, { route: '/provider/laboratory/results/work-item-1' })
    await screen.findByText('7.1')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print' })) })
    await waitFor(() => expect(paper.run).toHaveBeenCalledTimes(1))
    expect(paper.cancel).not.toHaveBeenCalled()
  })
})

describe('Find by sample number', () => {
  const NUMBER = 'LAB-20260601-0000000007'
  const offered = () => screen.queryByRole('button', { name: 'Find by sample number' })
  async function search(typed: string) {
    renderDept(<Laboratory />, { route: '/provider/laboratory/work' })
    const field = await screen.findByRole('searchbox', { name: 'Search the work list' })
    await act(async () => {})
    fireEvent.change(field, { target: { value: typed } })
  }
  async function find(typed: string) {
    await search(typed)
    await act(async () => { fireEvent.click(offered()!) })
  }

  it('opens a request that is no longer on the list, and it stays open through the list’s reads', async () => {
    const old = item({ id: 'work-item-old', accessionNumber: NUMBER, openWork: false } as Listed)
    api.labWorkItemBySampleNumber.mockResolvedValue({ item: old, searched: true })
    api.labAccession.mockResolvedValue(accession())
    reads(released())
    await find(` ${NUMBER.toLowerCase()} `)
    expect(api.labWorkItemBySampleNumber).toHaveBeenCalledWith(DEMO_LABORATORY_ID, NUMBER)
    expect(await screen.findByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeTruthy()
    const sheet = await openWindow()
    choose(sheet, 'sample_unusable')
    api.withdrawLabResult.mockResolvedValueOnce(withdrawal(released(), { reason: 'sample_unusable' }))
    reads(gone(released(), { reason: 'sample_unusable' }))
    await press(sheet)
    expect(await screen.findByRole('list', { name: 'What to do now' })).toBeTruthy()
  })

  it('is offered only for a sample number that nothing on the list has: the list is as it was otherwise', async () => {
    api.labWorkItems.mockResolvedValue({ items: [item()] })
    await search('')
    expect(offered()).toBeNull()
    for (const [typed, shows] of [['Nobody', false], ['LAB-20261228-0000000001', false], ['lab-2026', false], [NUMBER, true]] as const) {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search the work list' }), { target: { value: typed } })
      expect(Boolean(offered()), typed).toBe(shows)
    }
  })

  it.each([
    ['no request has it', { item: null, searched: true }, 'This sample number was not found here. Check the number.'],
    ['an older backend, which only knows its list', { item: null, searched: false }, 'This number isn’t on the list. Older requests can’t be looked up yet.'],
  ])('says so where %s', async (_what, answer, words) => {
    api.labWorkItemBySampleNumber.mockResolvedValue(answer)
    await find(NUMBER)
    expect((await screen.findByRole('alert')).textContent).toBe(words)
    expect(screen.queryByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeNull()
  })

  it('says how a number looks where it isn’t whole, and asks nothing', async () => {
    await find('LAB-2026/07')
    expect(screen.getByRole('alert').textContent).toBe('Check the number. It looks like LAB-20261229-0000000001.')
    expect(api.labWorkItemBySampleNumber).not.toHaveBeenCalled()
  })

  it('opens nothing for a number typed over while it was looked up', async () => {
    let answerIt = (_value: unknown) => {}
    api.labWorkItemBySampleNumber.mockReturnValue(new Promise(resolve => { answerIt = resolve }))
    await find(NUMBER)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the work list' }), { target: { value: 'Ada' } })
    await act(async () => { answerIt({ item: item({ id: 'work-item-old' }), searched: true }) })
    expect(screen.queryByRole('heading', { level: 1, name: 'Haemoglobin' })).toBeNull()
  })

  it('says when it could not look', async () => {
    api.labWorkItemBySampleNumber.mockRejectedValue(problem(0, 'NETWORK_ERROR'))
    await find(NUMBER)
    expect((await screen.findByRole('alert')).textContent).not.toBe('')
  })
})

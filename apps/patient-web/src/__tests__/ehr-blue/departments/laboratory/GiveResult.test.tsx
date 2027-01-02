import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabExecution, LabResultRevision, LabWorkItem } from '../../../../staff/api'
import type { HandedOver, HandOver, HandOverContent, HandOverInput, WalkInRequest, WalkInRequestTest } from '../../../../staff/labWalkIns'
import type * as CommerceApi from '../../../../ehr-blue/departments/commerce/api'
import { Results } from '../../../../ehr-blue/departments/laboratory/Results'
import { startStaffSessionGeneration } from '../../../../staff/session'
import { onPaperOnly } from '../../../../ehr-blue/departments/laboratory/asFile'
import type { SlipLine } from '../../../../ehr-blue/departments/laboratory/labPrint'
import { billOf, settingsOf } from '../commerce/billingFixtures'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, walkInRequest, walkInRow, walkInTest, type FakeFacility } from '../harness'

/*
 * "Give the result" for a walk-in (laboratory/results/:id): on paper, or as a PDF made on this device and given to its own share
 * list, or saved. The server writes down who takes it first, and what is printed is its answer. Every person, number and facility
 * here is made up.
 */
const api = vi.hoisted(() => ({ labWorkItems: vi.fn(), labWalkInRequest: vi.fn(), labAccession: vi.fn(), labExecutions: vi.fn(), handOverLabResult: vi.fn(), labHandOverWentWrong: vi.fn() }))
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: {} }))
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
const commerceApi = vi.hoisted(() => ({} as Record<string, unknown>))
vi.mock('../../../../ehr-blue/departments/commerce/api', async importOriginal => {
  const actual = await importOriginal<typeof CommerceApi>()
  return { ...actual, commerce: new Proxy(actual.commerce, { get: (target, name: string) => commerceApi[name] ?? target[name as keyof typeof target] }) }
})
const paperPdf = vi.hoisted(() => vi.fn<(root: Element, options: { size: string; title: string }) => Promise<Blob>>())
vi.mock('../../../../print/paperPdf', () => ({ paperPdf }))

const REAL_LAB = 'f7000000-0000-4000-8000-0000000000aa'
const MAY = ['lab.work-item.read', 'lab.accession.read', 'lab.execution.read', 'lab.result.share', 'lab.result.enter']
const row = walkInRow({ age: { value: 34, unit: 'years' } })
const item = (overrides: Record<string, unknown> = {}) => ({ id: 'work-item-1', patientId: null, version: 1, status: 'accepted', testName: 'Full blood count',
  accessionId: 'accession-1', accessionNumber: 'ACC/2026 000123', acceptedAt: '2026-10-09T08:00:00.000Z', releasedAt: '2026-10-09T12:00:00.000Z', specimenStatuses: ['received'], executionStatuses: ['completed'], resultStatuses: ['released'], openWork: false,
  patient: { fullName: 'Ada Example (fictional)', sex: 'female', dateOfBirth: null, healthIdLast4: null }, walkIn: row, ...overrides }) as unknown as LabWorkItem
const revision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({ version: 2, resultType: 'numeric', numericValue: 7.1, textValue: null, unit: 'g/dL',
  referenceRange: '12.0-15.5', abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-09T10:00:00.000Z',
  releasedAt: '2026-10-09T12:00:00.000Z', correctionReason: null, ...overrides })
const execution = (of: Partial<LabResultRevision> = {}, name = 'Haemoglobin'): LabExecution => ({ id: 'execution-1', accessionId: 'accession-1', specimenId: 'specimen-1',
  requestedTestId: 'test-1', test: { codeSystem: 'LOINC', code: '718-7', name }, patientId: null as unknown as string, facilityId: DEMO_LABORATORY_ID, status: 'completed', method: null,
  startedAt: '2026-10-09T09:00:00.000Z', completedAt: '2026-10-09T09:30:00.000Z', version: 2, result: { id: 'result-1', executionId: 'execution-1', status: 'released',
    verificationStatus: 'verified', currentVersion: of.version ?? 2, currentReleasedVersion: of.version ?? 2, revisions: [revision(of)] } }) as LabExecution
const reads = (...executions: LabExecution[]) => api.labExecutions.mockResolvedValue({ items: executions })

// ------------------------------------------------------- the server in small --
/** A test with its result released, which may be given out in both ways. */
const ready = (workItemId = 'work-item-1', overrides: Partial<WalkInRequestTest> = {}) => walkInTest(workItemId, { resultId: workItemId === 'work-item-1' ? 'result-1' : `result-of-${workItemId}`, resultVersion: 2,
  sensitive: false, privateTalkNeeded: false, giveOut: { paper: null, file: null }, ...overrides })
let atServer: WalkInRequest
const request = (details: Partial<WalkInRequest['details']> = {}, tests: readonly WalkInRequestTest[] = [ready()], more: Partial<WalkInRequest> = {}) => {
  atServer = { ...walkInRequest({ sex: 'female', dateOfBirth: null, age: { value: 34, unit: 'years' }, ...details }, tests), handOvers: [], ...more }
}
const change = (next: Partial<WalkInRequest>) => { atServer = { ...atServer, ...next } }
const VALUES: Readonly<Record<string, Partial<HandOverContent['results'][number]>>> = {
  'work-item-1': { testName: 'Full blood count', numericValue: 7.1, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low' },
  'work-item-2': { testName: 'Malaria parasite test', resultType: 'text', numericValue: null, textValue: 'No malaria parasites seen', abnormalFlag: 'unknown', lines: ['High or low was not marked for this result.'] },
}
const contentOf = (body: HandOverInput): HandOverContent => ({
  laboratory: { name: 'Demo Laboratory', phone: '+2348099990000' }, request: { number: 'L-000121', takenAt: '2026-10-09T08:00:00.000Z', ...body.form === 'paper' ? { doctor: 'Dr Example, Example Clinic' } : {} },
  person: { name: atServer.details.name, sex: 'female', dateOfBirth: null, age: { value: 34, unit: 'years' } },
  top: [],
  results: body.results.map(({ workItemId }) => ({ workItemId, testName: 'Lab test', resultType: 'numeric', numericValue: null, textValue: null, unit: null, referenceRange: null, abnormalFlag: 'normal',
    sample: { collectedAt: '2026-10-09T08:10:00.000Z', receivedAt: '2026-10-09T08:20:00.000Z', drawnBy: 'Demo Nurse', fasting: 'yes', ...body.form === 'paper' ? { medicines: null, pregnant: 'no', lastPeriod: null } : {} },
    checkedBy: 'Demo Checker', checkedAt: '2026-10-09T11:45:00.000Z', releasedBy: 'Demo Scientist', releasedAt: '2026-10-09T12:00:00.000Z', linesAbove: [], lines: [], copyOf: null, ...VALUES[workItemId] })),
  notices: ['This result is not in your Health ID.'],
})
const refusal = (status: number, code: string) => new HidApiError(status, 'not shown', { code })
const lost = () => new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' })
/** What was written down, by its key. Sent again with it, it is looked at again before it is printed again. */
let kept: { readonly key: string; readonly body: HandOverInput }[] = []
async function serve(_facility: string, requestId: string, body: HandOverInput, key: string): Promise<HandedOver> {
  if (requestId !== atServer.request.id) throw refusal(404, 'WALK_IN_REQUEST_NOT_FOUND')
  const before = kept.find(one => one.key === key)
  if (before && JSON.stringify(before.body) !== JSON.stringify(body)) throw refusal(409, 'IDEMPOTENCY_CONFLICT')
  const tests = body.results.map(({ workItemId }) => atServer.tests.find(test => test.workItemId === workItemId)!)
  const no = tests.map(test => test.giveOut?.[body.form] ?? null).find(Boolean) ?? null
  const handedOverAt = '2026-10-09T12:30:00.000Z'
  if (before) return { handOverId: `ho-${kept.indexOf(before) + 1}`, handedOverAt, replayed: true, refusal: no, content: no ? null : contentOf(body) }
  if (no) throw refusal(409, no)
  if (tests.some((test, at) => test.resultVersion !== body.results[at]!.resultVersion)) throw refusal(409, 'RESULT_CHANGED')
  kept.push({ key, body })
  const of: HandOver = { id: `ho-${kept.length}`, at: handedOverAt, recordedAt: handedOverAt, typedLater: false, by: 'Demo Scientist', form: body.form, to: body.to, way: body.way, sentTo: body.sentTo,
    workItemIds: tests.map(({ workItemId }) => workItemId), testNames: tests.map(({ testName }) => testName), wrongAddress: null }
  change({ handOvers: [...atServer.handOvers ?? [], of] })
  return { handOverId: of.id, handedOverAt, replayed: false, refusal: null, content: contentOf(body) }
}
/** The next press is written down, and its answer is lost. */
const loseTheAnswer = () => api.handOverLabResult.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); throw lost() })
const refuseOnce = (status: number, code: string) => api.handOverLabResult.mockRejectedValueOnce(refusal(status, code))
const sent = () => api.handOverLabResult.mock.calls.map(call => call[2] as HandOverInput)
const keys = () => api.handOverLabResult.mock.calls.map(call => call[3] as string)

// ----------------------------------------------------------------- the page --
/** This device's share list, as it answers; without `share` it has none, and saves. */
function device(share?: (data: ShareData) => Promise<void>) {
  const spy = vi.fn<(data: ShareData) => Promise<void>>(share)
  if (share) Object.defineProperty(navigator, 'share', { configurable: true, value: spy })
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
  return spy
}
/** Safari, where a paper opens in a tab of its own; `closes` is somebody who closes it. */
function safari() {
  vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.')
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15')
  const tab = { document: document.implementation.createHTMLDocument(''), closed: false, close: vi.fn(), opener: {}, location: { replace: vi.fn() } }
  const opened = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
  return { tab, opened, closes: () => { tab.closed = true } }
}
const fails = (name: string) => () => Promise.reject(new DOMException('', name))
const saves: string[] = []
/** What came out of the printer. */
let papers: string[] = []

/** The name of the result's test, where it is another one. */
let shownName = 'Haemoglobin'
async function show(overrides: Record<string, unknown> = {}, facility: Partial<FakeFacility> = {}, others: readonly LabWorkItem[] = []) {
  session.facility = fakeFacility(MAY, facility)
  api.labWorkItems.mockResolvedValue({ items: [item(overrides), ...others] })
  const view = renderDept(<Results />, { route: '/provider/laboratory/results/work-item-1' })
  await screen.findByText(shownName)
  return view
}
async function open(overrides: Record<string, unknown> = {}, others: readonly LabWorkItem[] = []) {
  const view = await show(overrides, {}, others)
  await screen.findByRole('button', { name: 'Print and hand over' })
  return view
}
const PAPER = 'Print and hand over', FILE = 'Share the file'
const press = async (name: string | RegExp, where: HTMLElement = document.body) => { await act(async () => { const button = within(where).getByRole('button', { name }); button.focus(); fireEvent.click(button) }) }
const tick = (...names: (string | RegExp)[]) => { for (const name of names) fireEvent.click(screen.getByRole('checkbox', { name })) }
/** In the open sheet, else on the page: both can ask a question with a Yes. */
const pick = (...names: (string | RegExp)[]) => { for (const name of names) fireEvent.click(within(screen.queryByRole('dialog') ?? document.body).getByRole('radio', { name })) }
const sheet = () => screen.getByRole('dialog')
const closed = () => screen.queryByRole('dialog') === null
/** Confirms the sheet. */
const confirm = (name = PAPER) => press(name, sheet())
const two = () => tick('Name: Ada Example (fictional)', 'Age: 34 years')
/** The paper's sheet, with what it asks for ticked. */
async function forPaper() { await press(PAPER); two() }
/** The file's, for somebody who is here and wants it at the number on the request. */
async function forFile(button = FILE) { await press(button); pick('Yes', /^WhatsApp to 0803 123 4567/); two(); tick('I read the number back to them') }
/** Where the focus is, and what is wrong there. */
const wrong = () => [(document.activeElement as HTMLInputElement).labels?.[0]?.textContent ?? document.activeElement?.getAttribute('aria-label'),
  document.getElementById(document.activeElement?.getAttribute('aria-describedby') ?? '')?.textContent]
/** A second return to the tab within half a second of the first is the same one. */
const later = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 550) }) })
const ticked = () => within(sheet()).getAllByRole<HTMLInputElement>('checkbox').filter(box => box.checked).map(box => box.labels![0]!.textContent)
/** What the alerts say, each without its hidden first word. */
const alertWords = () => within(screen.queryByRole('dialog') ?? document.body).getAllByRole('alert').map(one => one.textContent!.replace(/^(?:Error|Warning): /, '')).join(' ')
const NEVER_SENT = 'An earlier try stands under “Handed over” as given out, though the file wasn’t sent.'
const NEVER_PRINTED = 'An earlier try stands under “Handed over” as given out, though nothing was printed.'
const TRY_BEFORE = 'We don’t know yet if an earlier try was written down. Look under “Handed over” on this page before you give it out again.'
const CHANGED = 'This was changed a moment ago. Check it all again.'
/** Everything the page says by itself, where no sheet is open. */
const said = () => screen.getAllByRole('status').map(one => one.textContent).filter(Boolean).join(' | ')
const alertsOnPage = () => screen.queryAllByRole('alert').length
/** Whether it shows: the list stays on the page, hidden, behind an open result. */
const shownText = (text: string | RegExp) => screen.queryAllByText(text).some(one => one.closest('[hidden]') === null)
/** Back to the list of results, and in again. */
async function backAndOpen(testName = 'Full blood count') {
  await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Back to results' })) })
  await act(async () => { fireEvent.click(screen.getByRole('link', { name: new RegExp(testName) })) })
  await screen.findByRole('button', { name: PAPER })
}
const back = async () => { await act(async () => { fireEvent(document, new Event('visibilitychange')); await Promise.resolve() }) }

beforeEach(() => {
  // Somebody signs in anew: nothing of the test before is theirs to see.
  startStaffSessionGeneration()
  vi.clearAllMocks(); saves.length = 0; kept = []; papers = []
  for (const mock of Object.values(api)) mock.mockReset()
  for (const name of Object.keys(commerceApi)) delete commerceApi[name]
  paperPdf.mockReset()
  paperPdf.mockImplementation(async () => new Blob(['%PDF-'], { type: 'application/pdf' }))
  api.labAccession.mockResolvedValue({ id: 'accession-1', accessionNumber: 'ACC/2026 000123', workItemId: 'work-item-1', status: 'open',
    specimens: [{ id: 'specimen-1', accessionId: 'accession-1', specimenIdentifier: 'SPC-000123', specimenType: 'Venous blood', status: 'received', version: 2 }] })
  reads(execution()); request()
  api.labWalkInRequest.mockImplementation(async () => atServer)
  api.handOverLabResult.mockImplementation(serve)
  vi.spyOn(window, 'print').mockImplementation(() => { papers.push(document.querySelector('[data-lab-print="slip"]')?.textContent ?? 'nothing'); window.dispatchEvent(new Event('beforeprint')); window.dispatchEvent(new Event('afterprint')) })
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:demo', revokeObjectURL: () => {} }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saves.push(this.download) })
})
afterEach(() => { for (const name of ['share', 'canShare']) Reflect.deleteProperty(navigator, name); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('on paper', () => {
  it('asks for two checks with nothing ticked before, writes down who takes it, and then prints', async () => {
    await open()
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull()
    await press(PAPER)
    expect(sheet().textContent).toContain('Give the paper only to Ada Example (fictional), the patient.')
    expect(sheet().textContent).toContain('Health ID writes down who got it, when and how.')
    expect(within(sheet()).queryByRole('radio')).toBeNull()
    const boxes = screen.getAllByRole<HTMLInputElement>('checkbox')
    expect(boxes.map(box => [box.labels![0]!.textContent, box.checked])).toEqual([['Name: Ada Example (fictional)', false], ['Age: 34 years', false], ['Phone: 0803 123 4567', false], ['Request number: L-000121', false]])
    await confirm()
    expect(wrong()).toEqual(['Name: Ada Example (fictional)', 'Check two things first.'])
    tick('Name: Ada Example (fictional)')
    expect(screen.queryByText('Check two things first.')).toBeNull()
    await confirm()
    // To the first one that isn't ticked yet.
    expect(wrong()).toEqual(['Age: 34 years', 'Check two things first.'])
    expect([api.handOverLabResult.mock.calls.length, papers.length]).toEqual([0, 0])
    tick('Request number: L-000121')
    await confirm()
    expect(api.handOverLabResult.mock.calls[0]!.slice(0, 2)).toEqual([DEMO_LABORATORY_ID, 'lr-1'])
    expect(sent()).toEqual([{ form: 'paper', to: 'patient', checked: ['name', 'request_number'], privateTalk: false, way: null, sentTo: null, personPresent: null, addressReadBack: null,
      results: [{ workItemId: 'work-item-1', resultId: 'result-1', resultVersion: 2 }], happenedAt: null }])
    expect([papers.length, closed()]).toEqual([1, true])
    expect(screen.getByText('Written down at 13:30. Hand the paper over now.')).toBeTruthy()
    expect(document.activeElement?.textContent).toBe(PAPER)
    // It stands on the list at once.
    expect((await screen.findByRole('list', { name: 'Handed over' })).textContent).toBe('On paper, to the patient9 Oct 2026, 13:30, by Demo Scientist')
  })

  it('prints what the server answered and nothing else', async () => {
    await open()
    await forPaper()
    await confirm()
    expect(papers[0]).toBe('Demo LaboratoryLaboratory result · Phone 0809 999 0000Ada Example (fictional)34 years · FemaleRequest L-000121 · Asked for 9 Oct 2026, 09:00Doctor: Dr Example, Example Clinic'
      + 'Sample taken: 9 Oct 2026, 09:10 · Received: 9 Oct 2026, 09:20 · Drawn by: Demo Nurse · Fasting: Yes · Medicines: Not given · Pregnant: No · First day of the last period: Not given'
      + 'TestResultRangeFlagFull blood count7.1 g/dL12.0-15.5LowChecked 9 Oct 2026, 12:45 by Demo Checker · Released 9 Oct 2026, 13:00 by Demo Scientist'
      + 'This result is not in your Health ID.')
  })

  it('prints the server’s sentences where they belong: at the top, over and under each result, and never that one is normal', async () => {
    request({}, [ready(), ready('work-item-2', { testName: 'Malaria parasite test' })])
    api.handOverLabResult.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => {
      const answer = await serve(...asked), [first, second] = answer.content!.results
      return { ...answer, content: { ...answer.content!, top: ['Go to the nearest hospital emergency department now, and take this with you.'],
        results: [{ ...first!, linesAbove: ['Copy. First given on 1 Oct 2026.'], copyOf: { firstGivenAt: '2026-10-01T09:00:00.000Z' } }, second!] } }
    })
    await open()
    await forPaper()
    expect(within(sheet()).getByRole('group', { name: 'Other results for the same paper' }).textContent).toContain('Malaria parasite test')
    tick('Malaria parasite test')
    await confirm()
    expect(sent()[0]!.results).toEqual([{ workItemId: 'work-item-1', resultId: 'result-1', resultVersion: 2 }, { workItemId: 'work-item-2', resultId: 'result-of-work-item-2', resultVersion: 2 }])
    expect(papers[0]).toMatch(/^Go to the nearest hospital emergency department now, and take this with you\.Demo Laboratory/)
    expect(papers[0]!.split('Flag')[1]).toBe('Copy. First given on 1 Oct 2026.Full blood count7.1 g/dL12.0-15.5LowChecked 9 Oct 2026, 12:45 by Demo Checker · Released 9 Oct 2026, 13:00 by Demo Scientist'
      + 'Malaria parasite testNo malaria parasites seenChecked 9 Oct 2026, 12:45 by Demo Checker · Released 9 Oct 2026, 13:00 by Demo ScientistHigh or low was not marked for this result.This result is not in your Health ID.')
    expect(papers[0]!.toLowerCase()).not.toContain('normal')
    expect((await screen.findByRole('list', { name: 'Handed over' })).textContent).toContain('Full blood count, Malaria parasite test')
  })

  it('says what belongs to a sample with each result where there were two', async () => {
    request({}, [ready(), ready('work-item-2', { testName: 'Malaria parasite test' })])
    api.handOverLabResult.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => {
      const answer = await serve(...asked), [first, second] = answer.content!.results
      return { ...answer, content: { ...answer.content!, results: [first!, { ...second!, sample: { ...second!.sample, collectedAt: '2026-10-08T08:10:00.000Z', drawnBy: null, fasting: 'no' } }] } }
    })
    await open(); await forPaper(); tick('Malaria parasite test'); await confirm()
    const [head, table] = papers[0]!.split('Flag')
    expect(head).not.toContain('Fasting')
    expect(table).toContain('7.1 g/dL12.0-15.5LowSample taken: 9 Oct 2026, 09:10 · Received: 9 Oct 2026, 09:20 · Drawn by: Demo Nurse · Fasting: Yes · Medicines: Not given')
    expect(table).toContain('No malaria parasites seenSample taken: 8 Oct 2026, 09:10 · Received: 9 Oct 2026, 09:20 · Drawn by: Not given · Fasting: No · ')
  })

  it('offers only what may be given out with it', async () => {
    request({}, [ready(), ready('w-2', { testName: 'Urinalysis', giveOut: { paper: 'RESULT_NOT_RELEASED', file: 'RESULT_NOT_RELEASED' } }), ready('w-3', { testName: 'Widal test', resultId: null, resultVersion: null }),
      ready('w-4', { testName: 'Uric acid', giveOut: undefined }), ready('w-5', { testName: 'Platelet count' })])
    await open()
    await press(PAPER)
    expect(within(within(sheet()).getByRole('group', { name: 'Other results for the same paper' })).getAllByRole('checkbox').map(box => (box as HTMLInputElement).labels![0]!.textContent)).toEqual(['Platelet count'])
  })

  it('asks who takes it where somebody was named to collect it, and never gives them a private result', async () => {
    request({ collector: { name: 'Bola Example', relation: 'sister' } }, [ready(), ready('w-2', { testName: 'Pregnancy test', private: true, privateTalkNeeded: true, giveOut: { paper: null, file: 'PAPER_ONLY' } })])
    await open()
    await press(PAPER)
    expect(sheet().textContent).toContain('Only one of these two may take the paper.')
    const who = within(sheet()).getByRole('group', { name: 'Who is taking it?' })
    expect(within(who).getAllByRole<HTMLInputElement>('radio').map(one => [one.labels![0]!.textContent, one.checked])).toEqual([['Ada Example (fictional), the patient', false], ['Bola Example, sister', false]])
    await confirm()
    expect(wrong()).toEqual(['Ada Example (fictional), the patient', 'Choose who is taking it.'])
    // Ticked for the patient: it goes with the choice of the other.
    pick(/the patient$/); tick('Pregnancy test')
    expect(screen.getByRole('checkbox', { name: 'We talked in private' })).toBeTruthy()
    pick(/sister$/)
    expect(screen.queryByRole('checkbox', { name: 'Pregnancy test' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'We talked in private' })).toBeNull()
    expect(within(sheet()).getByRole('group', { name: 'Ask them about the patient, and check two things' })).toBeTruthy()
    two()
    await confirm()
    expect(sent().map(({ to, results, privateTalk }) => [to, results.length, privateTalk])).toEqual([['collector', 1, false]])
  })

  it.each<[string, Partial<WalkInRequestTest>]>([
    ['private', { private: true }], ['sensitive', { sensitive: true }], ['talked over first', { privateTalkNeeded: true }],
    ['of a test that isn’t an everyday one', { testName: 'Hepatitis B surface antigen' }],
  ])('doesn’t offer whoever collects a result that is %s', async (_what, test) => {
    request({ collector: { name: 'Bola Example', relation: 'sister' } }, [ready('work-item-1', test)])
    await open()
    await press(PAPER)
    expect(within(sheet()).queryByRole('radio')).toBeNull()
    expect(sheet().textContent).toContain('Give the paper only to Ada Example (fictional), the patient.')
    expect(sheet().textContent).toContain('Not to Bola Example: they may collect other results, not this one.')
  })

  it('gives a child’s to the adult named with them, and to whoever collects only an ordinary one', async () => {
    const child = { age: { value: 6, unit: 'years' }, guardian: { name: 'Kemi Example', relation: 'mother' }, collector: { name: 'Bola Example', relation: 'aunt' } } as const
    request(child, [ready('work-item-1', { giveOut: { paper: null, file: 'PAPER_ONLY' } })])
    await open()
    await press(PAPER)
    expect(within(sheet()).getAllByRole<HTMLInputElement>('radio').map(one => one.labels![0]!.textContent)).toEqual(['Kemi Example, mother', 'Bola Example, aunt'])
    await press('Cancel', sheet())
    request(child, [ready('work-item-1', { giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } })])
    await back()
    await press(PAPER)
    expect(sheet().textContent).toContain('Give the paper only to Kemi Example, mother.')
    tick('Name: Ada Example (fictional)', 'Age: 6 years')
    await confirm()
    expect(sent()[0]!.to).toBe('guardian')
  })

  it('has the private talk ticked where it is needed, also where only the server says so', async () => {
    request({}, [ready('work-item-1', { privateTalkNeeded: true })])
    await open()
    await forPaper()
    await confirm()
    expect(wrong()).toEqual(['We talked in private', 'Talk in private first, then tick it.'])
    tick('We talked in private')
    await confirm()
    expect(sent()[0]!.privateTalk).toBe(true)
    request({}, [ready('work-item-1', { giveOut: { paper: 'PRIVATE_TALK_NEEDED', file: 'PRIVATE_TALK_NEEDED' } })])
    await back()
    await press(PAPER)
    expect(screen.getByRole('checkbox', { name: 'We talked in private' })).toBeTruthy()
    await press('Cancel', sheet())
    request()
    await back()
    await forPaper()
    expect(screen.queryByRole('checkbox', { name: 'We talked in private' })).toBeNull()
    refuseOnce(422, 'PRIVATE_TALK_NEEDED')
    await confirm()
    expect(within(sheet()).getByRole('alert').textContent).toContain('Talk in private first, then tick it.')
    await press('Cancel', sheet())
    await forPaper()
    tick('We talked in private')
    await confirm()
    expect(sent().at(-1)!.privateTalk).toBe(true)
    expect(papers).toHaveLength(2)
  })

  it('prints the same hand-over again with its own key, and a new one with a new key', async () => {
    await open()
    await forPaper()
    await confirm()
    expect(screen.getByText('Did the paper come out?')).toBeTruthy()
    await press('Print it again')
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([2, 1, 1])
    await forPaper()
    expect(screen.queryByText('Did the paper come out?')).toBeNull()
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([3, 2, 2])
  })

  it('knows that it was written down, also where the answer to printing it again is lost', async () => {
    await open()
    await forPaper()
    await confirm()
    loseTheAnswer()
    await press('Print it again')
    expect(screen.getByRole('alert').textContent).not.toContain('We don’t know yet')
    expect(papers).toHaveLength(1)
    await press('Print it again')
    expect([papers.length, kept.length]).toEqual([2, 1])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('prints no old paper again once it may not be given out any more', async () => {
    await open()
    await forPaper()
    await confirm()
    request({}, [ready('work-item-1', { giveOut: { paper: 'SWAP_OPEN', file: 'SWAP_OPEN' } })], { handOvers: atServer.handOvers })
    await press('Print it again')
    expect(papers).toHaveLength(1)
    expect((await screen.findByText('Not printed')).closest('[role]')!.textContent).toBe('Warning: Not printedThe sample may be someone else’s.')
    expect(screen.queryByText('Not given out')).toBeNull()
    expect(screen.queryByRole('button', { name: PAPER })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Print it again' })).toBeNull()
    expect(document.activeElement?.id).toBe('lab-record-title')
  })

  it('keeps the key where the answer was lost: pressed again, it is written down once', async () => {
    await open()
    await forPaper()
    loseTheAnswer()
    await confirm()
    expect(within(sheet()).getByRole('alert').textContent).toContain('We don’t know yet if this was written down. Press Print and hand over again: it can’t be written down twice. To change something, press Start again.')
    expect(papers).toHaveLength(0)
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
  })

  it('keeps it also where the sheet was closed between, and not for another hand-over', async () => {
    await open()
    await forPaper()
    loseTheAnswer()
    await confirm()
    const read = api.labWalkInRequest.mock.calls.length
    await press('Cancel', sheet())
    // What was written down is looked for at once.
    expect(api.labWalkInRequest.mock.calls.length).toBe(read + 1)
    expect(await screen.findByRole('list', { name: 'Handed over' })).toBeTruthy()
    await forPaper()
    await confirm()
    expect([kept.length, new Set(keys()).size]).toEqual([1, 1])
    await press(PAPER)
    tick('Name: Ada Example (fictional)', 'Phone: 0803 123 4567')
    await confirm()
    expect([kept.length, new Set(keys()).size]).toEqual([2, 2])
  })

  it('still doesn’t know after a refusal that says nothing of the press before', async () => {
    await open()
    await forPaper()
    loseTheAnswer()
    await confirm()
    refuseOnce(403, 'WALK_IN_ACCESS_DENIED')
    await confirm()
    expect(within(sheet()).getByRole('alert').textContent).toContain('We don’t know yet if this was written down. You can’t open laboratory walk-ins with this role. Press Print and hand over again')
  })

  it.each([
    ['RESULT_CHANGED', 'There is a newer result. Look at it first, then give out that one.'], ['CORRECTION_WAITING', 'A correction is waiting. Check and release it first.'],
    ['RESULT_WITHDRAWN', 'This result was taken back.'], ['WORK_ENDED', 'This test was ended.'], ['NOT_A_COUNTER_REQUEST', 'This wasn’t asked for at the counter. Its own pages give it out.'],
  ])('closes the sheet and reads the result again at %s', async (code, words) => {
    await open()
    await forPaper()
    refuseOnce(409, code)
    await confirm()
    expect([closed(), papers.length]).toEqual([true, 0])
    expect(screen.getByText('Not given out').closest('[role]')!.textContent).toContain(words)
    await waitFor(() => expect(api.labExecutions).toHaveBeenCalledTimes(2))
    expect(document.activeElement?.id).toBe('lab-record-title')
  })

  it.each([['RECEIVER_NOT_ALLOWED', 409, 'Not to this person.'], ['TWO_CHECKS_NEEDED', 422, 'Check two things first.'], ['SOMETHING_NEW', 409, '']])('stays open at %s', async (code, status, words) => {
    await open()
    await forPaper()
    refuseOnce(status, code)
    await confirm()
    expect(within(sheet()).getByRole('alert').textContent).toContain(words)
    expect(papers).toHaveLength(0)
  })

  it('says that one of several can’t be given out, without saying which it doesn’t know', async () => {
    request({}, [ready(), ready('work-item-2', { testName: 'Malaria parasite test' })])
    await open()
    await forPaper()
    tick('Malaria parasite test')
    refuseOnce(409, 'SWAP_OPEN')
    await confirm()
    expect(screen.getByText('Not given out').closest('[role]')!.textContent).toContain('About one of these results: The sample may be someone else’s.')
  })

  it('takes one press at a time, and prints nothing once the page is left', async () => {
    const view = await open()
    await forPaper()
    let answer: () => void = () => {}
    api.handOverLabResult.mockImplementationOnce((...asked: Parameters<typeof serve>) => new Promise(resolve => { answer = () => resolve(serve(...asked)) }))
    await confirm()
    await press('Getting the paper…', sheet())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect([api.handOverLabResult.mock.calls.length, closed()]).toEqual([1, false])
    view.unmount()
    await act(async () => { answer() })
    expect(papers).toHaveLength(0)
  })

  it('opens the paper’s own tab in the press, as Safari allows it only then, and closes it if they leave before the answer', async () => {
    const { tab, opened } = safari()
    const view = await open()
    await forPaper()
    let answer: () => void = () => {}
    api.handOverLabResult.mockImplementationOnce((...asked: Parameters<typeof serve>) => new Promise(resolve => { answer = () => resolve(serve(...asked)) }))
    await confirm()
    expect([opened.mock.calls.length, kept.length, tab.close.mock.calls.length]).toEqual([1, 0, 0])
    view.unmount()
    expect(tab.close).toHaveBeenCalled()
    await act(async () => { answer() })
    expect([paperPdf.mock.calls.length, tab.location.replace.mock.calls.length, papers.length]).toEqual([0, 0, 0])
  })

  it('starts again where the request was corrected meanwhile: what was ticked was about what it said before', async () => {
    await open()
    await forPaper()
    change({ details: { ...atServer.details, phone: '+2348055550000' } })
    await back()
    expect(within(sheet()).getByRole('alert').textContent).toContain('This was changed a moment ago. Check it all again.')
    expect(ticked()).toEqual([])
    expect(screen.getByRole('checkbox', { name: 'Phone: 0805 555 0000' })).toBeTruthy()
  })

  it('reads the request again as the sheet opens', async () => {
    await open()
    const read = api.labWalkInRequest.mock.calls.length
    await press(PAPER)
    expect(api.labWalkInRequest.mock.calls.length).toBe(read + 1)
  })
})

describe('as a file', () => {
  it('asks whether they are here and where it goes, has it read back, and only then opens this device’s share list', async () => {
    const share = device(async () => {})
    await open()
    await press(FILE)
    expect(sheet().textContent).toContain('Anyone who has the file can read it, and it can’t be taken back.')
    await confirm(FILE)
    expect(wrong()).toEqual(['Are they here?', 'Say whether they are here.'])
    expect(screen.queryByRole('group', { name: 'Where does it go?' })).toBeNull()
    pick('Yes')
    const places = within(screen.getByRole('group', { name: 'Where does it go?' })).getAllByRole<HTMLInputElement>('radio')
    expect(places.map(place => [place.labels![0]!.textContent, place.checked])).toEqual([['WhatsApp to 0803 123 4567, the number on the request', false], ['WhatsApp to another number', false], ['Email', false], ['Another way', false]])
    await confirm(FILE)
    expect(wrong()).toEqual(['WhatsApp to 0803 123 4567, the number on the request', 'Choose where it goes.'])
    pick(/^WhatsApp to 0803/); two()
    await confirm(FILE)
    expect(wrong()).toEqual(['I read the number back to them', 'Read it back to them first.'])
    expect([share.mock.calls.length, paperPdf.mock.calls.length, api.handOverLabResult.mock.calls.length]).toEqual([0, 0, 0])
    tick('I read the number back to them')
    await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(sent()).toEqual([{ form: 'file', to: 'patient', checked: ['name', 'date_of_birth_or_age'], privateTalk: false, way: 'whatsapp', sentTo: 'number_on_request', personPresent: true, addressReadBack: true,
      results: [{ workItemId: 'work-item-1', resultId: 'result-1', resultVersion: 2 }], happenedAt: null }])
    // The file is named by the request's number, never by the person.
    expect(share.mock.calls[0]![0].files!.map(file => [file.name, file.type])).toEqual([['Result-L-000121.pdf', 'application/pdf']])
    expect(Object.keys(share.mock.calls[0]![0])).toEqual(['files'])
    expect(await screen.findByText(/^The share list was opened at \d\d:\d\d\. Finish sending it in the app you picked\. Health ID can’t see whether it was sent\.$/)).toBeTruthy()
    expect(closed()).toBe(true)
    expect((await screen.findByRole('list', { name: 'Handed over' })).textContent).toContain('As a file by WhatsApp, to the number on the request')
  })

  it.each<[string, string, string, string, string]>([
    ['WhatsApp to another number', 'I read the number back to them', 'whatsapp', 'other_address', 'As a file by WhatsApp, to another number'],
    ['Email', 'I read the email address back to them', 'email', 'other_address', 'As a file by email, to the patient'],
    ['Another way', 'I read back to them where it goes', 'other', 'other_address', 'As a file in another way, to the patient'],
  ])('sends it where they want it while they are here: %s', async (place, readBack, way, sentTo, listed) => {
    device(async () => {})
    await open()
    await forFile()
    // Another place is read back anew.
    pick(place)
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: readBack }).checked).toBe(false)
    tick(readBack)
    await confirm(FILE)
    expect(sent().map(body => [body.way, body.sentTo, body.personPresent])).toEqual([[way, sentTo, true]])
    expect((await screen.findByRole('list', { name: 'Handed over' })).textContent).toContain(listed)
  })

  it('goes only to the number on the request where they aren’t here, and that number proves nobody', async () => {
    device(async () => {})
    await open()
    await press(FILE)
    pick('Yes', 'Email', 'No')
    expect(sheet().textContent).toContain('Ring 0803 123 4567, the number on the request.')
    expect(screen.getByRole('link', { name: '0803 123 4567' }).getAttribute('href')).toBe('tel:+2348031234567')
    expect(screen.queryByRole('group', { name: 'Where does it go?' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /^Phone/ })).toBeNull()
    two(); tick('I read the number back to them')
    await confirm(FILE)
    expect(sent().map(body => [body.way, body.sentTo, body.personPresent, body.checked])).toEqual([['whatsapp', 'number_on_request', false, ['name', 'date_of_birth_or_age']]])
  })

  it('counts a phone number that was checked while they were here no more once they aren’t', async () => {
    device(async () => {})
    await open()
    await press(FILE)
    pick('Yes'); tick('Name: Ada Example (fictional)', 'Phone: 0803 123 4567'); pick('No')
    await confirm(FILE)
    expect(wrong()).toEqual(['Name: Ada Example (fictional)', 'Check two things first.'])
  })

  it('needs them here where the request has no phone number', async () => {
    device(async () => {})
    request({ phone: null })
    await open()
    expect(screen.getByText('There is no phone number on this request.')).toBeTruthy()
    expect(screen.queryByText('Did the patient say WhatsApp is all right?')).toBeNull()
    await press(FILE)
    pick('No')
    expect(sheet().textContent).toContain('There is no phone number on this request. Ask them to come.')
    two()
    await confirm(FILE)
    expect(wrong()).toEqual(['Are they here?', 'There is no phone number on this request. Ask them to come.'])
    pick('Yes')
    expect(within(screen.getByRole('group', { name: 'Where does it go?' })).getAllByRole('radio')).toHaveLength(3)
    expect(api.handOverLabResult).not.toHaveBeenCalled()
  })

  it('is made from the server’s answer, which leaves the doctor and most answers out', async () => {
    device(async () => {})
    let paper = '', line: HTMLElement | null = null
    paperPdf.mockImplementation(async root => { paper = root.textContent ?? ''; line = root.querySelector('[data-pdf-lost]'); return new Blob(['%PDF-']) })
    await open()
    await forFile()
    await confirm(FILE)
    await waitFor(() => expect(paperPdf).toHaveBeenCalledTimes(1))
    expect(paperPdf.mock.calls[0]![1]).toEqual({ size: 'A4', title: 'Demo Laboratory · Lab result' })
    expect(paper).toBe('Demo LaboratoryLaboratory result · Phone 0809 999 0000Ada Example (fictional)34 years · FemaleRequest L-000121 · Asked for 9 Oct 2026, 09:00Sample taken: 9 Oct 2026, 09:10 · Received: 9 Oct 2026, 09:20 · Drawn by: Demo Nurse · Fasting: Yes'
      + 'TestResultRangeFlagFull blood count7.1 g/dL12.0-15.5LowChecked 9 Oct 2026, 12:45 by Demo Checker · Released 9 Oct 2026, 13:00 by Demo ScientistThis result is not in your Health ID.')
    expect([line!.dataset.pdfLost, line!.textContent]).toEqual(['Letters or signs that couldn’t be printed show as “?”. Ask the laboratory.', ''])
    // Nothing of it stays on the page.
    expect(document.querySelector('[data-lab-print]')).toBeNull()
  })

  it('keeps the file ready for a second press where the device asks for one, and asks the server again after a list that was closed', async () => {
    let answer: () => Promise<void> = fails('NotAllowedError')
    const share = device(() => answer())
    await open()
    await forFile()
    await confirm(FILE)
    expect(await within(sheet()).findByText('The file is ready. Press Share the file again.')).toBeTruthy()
    answer = fails('AbortError')
    await confirm(FILE)
    expect(await within(sheet()).findByText('Nothing was shared. Press Share the file to try again.')).toBeTruthy()
    expect([share.mock.calls.length, paperPdf.mock.calls.length, keys().length]).toEqual([2, 1, 1])
    expect(screen.queryByText(/The share list was opened/)).toBeNull()
    answer = async () => {}
    await confirm(FILE)
    await waitFor(() => expect(closed()).toBe(true))
    // The same hand-over, looked at again.
    expect([share.mock.calls.length, paperPdf.mock.calls.length, keys().length, new Set(keys()).size, kept.length]).toEqual([3, 2, 2, 1, 1])
  })

  it('asks the server again where the second press comes late, and for another place', async () => {
    const share = device(fails('NotAllowedError'))
    await open()
    await forFile()
    await confirm(FILE)
    expect(await within(sheet()).findByText('The file is ready. Press Share the file again.')).toBeTruthy()
    const later = Date.now() + 61_000
    vi.spyOn(Date, 'now').mockImplementation(() => later)
    await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2))
    expect([paperPdf.mock.calls.length, keys().length, kept.length]).toEqual([2, 2, 1])
    pick('Email'); tick('I read the email address back to them')
    await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(3))
    expect([paperPdf.mock.calls.length, keys().length, kept.length]).toEqual([3, 3, 2])
  })

  it('shares nothing where the request was corrected while the file was made', async () => {
    const share = device(async () => {})
    await open()
    await forFile()
    let go = () => {}
    paperPdf.mockReturnValueOnce(new Promise(resolve => { go = () => resolve(new Blob(['%PDF-'])) }))
    await confirm(FILE)
    change({ details: { ...atServer.details, phone: '+2348055550000' } })
    await back()
    await act(async () => { go() })
    expect(share).not.toHaveBeenCalled()
    expect(alertWords()).toBe(`${NEVER_SENT} ${CHANGED}`)
    expect(within(sheet()).getByRole<HTMLButtonElement>('button', { name: FILE }).disabled).toBe(false)
  })

  it.each([
    ['while the server is asked', () => { let go = () => {}; api.handOverLabResult.mockImplementationOnce((...asked: Parameters<typeof serve>) => new Promise(resolve => { go = () => resolve(serve(...asked)) })); return () => go() }],
    ['while the file is made', () => { let go = () => {}; paperPdf.mockReturnValueOnce(new Promise(resolve => { go = () => resolve(new Blob(['%PDF-'])) })); return () => go() }],
  ])('shares nothing where the page is left %s', async (_when, hold) => {
    const share = device(async () => {})
    const view = await open()
    await forFile()
    const go = hold()
    await confirm(FILE)
    view.unmount()
    await act(async () => { go() })
    expect(share).not.toHaveBeenCalled()
  })

  it('lets the sheet be closed while the share list is open, and says nothing over the next one', async () => {
    let shared = () => {}
    const share = device(() => new Promise<void>(resolve => { shared = resolve }))
    await open()
    await forFile()
    const button = within(sheet()).getByRole('button', { name: FILE })
    fireEvent.click(button); fireEvent.click(button)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(keys()).toHaveLength(1)
    await press('Cancel', sheet())
    expect(closed()).toBe(true)
    await press(PAPER)
    await act(async () => { shared() })
    expect(sheet().textContent).toContain('Give the paper only to')
  })

  it('says that a file which never left is on the list all the same, and that the next is another', async () => {
    let answer: () => Promise<void> = fails('AbortError')
    const share = device(() => answer())
    await open()
    await forFile()
    await confirm(FILE)
    expect(await within(sheet()).findByText('Nothing was shared. Press Share the file to try again.')).toBeTruthy()
    // The sheet would send the same one again: there is nothing to say of it yet.
    expect(screen.queryByText(NEVER_SENT)).toBeNull()
    await press('Cancel', sheet())
    expect(screen.getByText(NEVER_SENT)).toBeTruthy()
    answer = async () => {}
    await forFile()
    expect(within(sheet()).getByText(NEVER_SENT)).toBeTruthy()
    await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2))
    expect([kept.length, new Set(keys()).size]).toEqual([2, 2])
    await waitFor(() => expect(closed()).toBe(true))
    expect(screen.getByText(/^The share list was opened/).textContent).toContain(NEVER_SENT)
    // That one left, and both were said.
    await forFile()
    expect(screen.queryByText(NEVER_SENT)).toBeNull()
  })

  it('says when the file couldn’t be made, and makes it again under the same key', async () => {
    const share = device(async () => {})
    paperPdf.mockRejectedValueOnce(new Error('no'))
    await open()
    await forFile()
    await confirm(FILE)
    expect(await within(sheet()).findByText('The file could not be made. Check your internet and press Share the file again, or print the result.')).toBeTruthy()
    await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect([kept.length, new Set(keys()).size]).toEqual([1, 1])
  })

  it('is saved where the device has no share list, and asks to delete it afterwards', async () => {
    await open()
    expect(screen.queryByRole('button', { name: FILE })).toBeNull()
    await forFile('Save as PDF')
    await confirm('Save as PDF')
    expect(await screen.findByText(/^Look for the file in the Downloads on this device\..*Delete it from this device once it is sent\.$/)).toBeTruthy()
    expect(saves).toEqual(['Result-L-000121.pdf'])
  })
})

/** Somebody named to collect the paper. */
const SISTER = { collector: { name: 'Bola Example', relation: 'sister' } }
/** The next call waits for its answer until the function that comes back is called. */
function hold() {
  let go = () => {}
  api.handOverLabResult.mockImplementationOnce((...asked: Parameters<typeof serve>) => new Promise(resolve => { go = () => resolve(serve(...asked)) }))
  return () => act(async () => { go() })
}
/** It is written down at once, and only its answer waits. */
function holdTheAnswer() {
  let go = () => {}
  api.handOverLabResult.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { const answer = await serve(...asked); return new Promise(resolve => { go = () => resolve(answer) }) })
  return () => act(async () => { go() })
}
function holdTheFile() {
  let go = () => {}
  paperPdf.mockReturnValueOnce(new Promise(resolve => { go = () => resolve(new Blob(['%PDF-'])) }))
  return () => act(async () => { go() })
}
const PAPER_ONLY_NOW = { tests: [ready('work-item-1', { giveOut: { paper: null, file: 'PAPER_ONLY' } })] }
const HELD = { tests: [ready('work-item-1', { giveOut: { paper: 'SWAP_OPEN', file: 'SWAP_OPEN' } })] }

describe('what was asked of one says nothing of another', () => {
  it('asks again when somebody else takes it', async () => {
    request(SISTER)
    await open(); await press(PAPER)
    pick(/the patient$/); two(); pick(/sister$/)
    expect(ticked()).toEqual([])
    await confirm()
    expect(wrong()).toEqual(['Name: Ada Example (fictional)', 'Check two things first.'])
    expect(api.handOverLabResult).not.toHaveBeenCalled()
  })

  it('asks for the private talk again too', async () => {
    request(SISTER, [ready(), ready('w-2', { testName: 'Malaria parasite test' }), ready('w-3', { testName: 'Pregnancy test', privateTalkNeeded: true })])
    await open(); await press(PAPER)
    pick(/the patient$/); tick('Malaria parasite test', 'Pregnancy test', 'We talked in private'); pick(/sister$/); pick(/the patient$/)
    // The results stay: they were chosen, and nobody was asked about them.
    expect(ticked()).toEqual(['Malaria parasite test', 'Pregnancy test'])
  })

  it('asks again on the phone what was asked while they were here, and the other way round', async () => {
    device(async () => {})
    await open(); await press(FILE)
    for (const here of ['No', 'Yes'] as const) {
      pick(here === 'No' ? 'Yes' : 'No'); two(); pick(here)
      expect([here, ticked()]).toEqual([here, []])
    }
  })

  it.each<[string, () => void, string]>([
    ['whoever was to collect it may not any more', () => change({ tests: [ready('work-item-1', { private: true, sensitive: true })] }), 'Give the paper only to Ada Example (fictional), the patient.'],
    ['nobody is named to collect it any more', () => change({ details: { ...atServer.details, collector: null } }), 'Give the paper only to Ada Example (fictional), the patient.'],
    ['somebody else is named to collect it', () => change({ details: { ...atServer.details, collector: { name: 'Kemi Example', relation: 'aunt' } } }), 'Kemi Example, aunt'],
    ['the name was corrected', () => change({ details: { ...atServer.details, name: 'Ada Corrected (fictional)' } }), 'Name: Ada Corrected (fictional)'],
    ['the age was corrected', () => change({ details: { ...atServer.details, age: { value: 35, unit: 'years' } } }), 'Age: 35 years'],
    ['they got older', () => change({ details: { ...atServer.details, ageNow: { value: 35, unit: 'years' } } }), 'Age: 35 years'],
  ])('starts again where %s', async (_what, correct, words) => {
    request(SISTER)
    await open(); await press(PAPER)
    pick(/sister$/); two()
    correct(); await back()
    expect([alertWords(), ticked()]).toEqual([CHANGED, []])
    expect(sheet().textContent).toContain(words)
    await confirm()
    expect(api.handOverLabResult).not.toHaveBeenCalled()
  })

  it('starts again where the adult with a child was corrected', async () => {
    request({ age: { value: 6, unit: 'years' }, guardian: { name: 'Kemi Example', relation: 'mother' } })
    await open(); await press(PAPER)
    tick('Name: Ada Example (fictional)', 'Age: 6 years')
    change({ details: { ...atServer.details, guardian: { name: 'Tolu Example', relation: 'father' } } }); await back()
    expect([alertWords(), ticked()]).toEqual([CHANGED, []])
    expect(sheet().textContent).toContain('Give the paper only to Tolu Example, father.')
  })

  it('names the patient as the request has them now, on the page and on the sheet', async () => {
    await open()
    change({ details: { ...atServer.details, name: 'Ada Corrected (fictional)', age: { value: 35, unit: 'years' } } }); await back()
    await press(PAPER)
    expect([shownText(/Ada Example/), shownText(/Ada Corrected/)]).toEqual([false, true])
    expect(sheet().textContent).toContain('Ada Corrected (fictional)')
    expect(screen.getAllByText(/35 years/).length).toBeGreaterThan(1)
  })

  it('gives somebody who is 18 by now their own result, though an adult is still named with them', async () => {
    request({ guardian: { name: 'Kemi Example', relation: 'mother' } })
    await open(); await press(PAPER)
    expect(sheet().textContent).toContain('Give the paper only to Ada Example (fictional), the patient.')
  })

  it('counts an age that was typed on to today', async () => {
    request({ age: { value: 17, unit: 'years' }, ageNow: { value: 18, unit: 'years' }, guardian: { name: 'Kemi Example', relation: 'mother' } })
    await open(); await press(PAPER)
    expect(sheet().textContent).toContain('Give the paper only to Ada Example (fictional), the patient.')
  })
})

describe('what whoever collects isn’t offered', () => {
  const offered = () => within(sheet()).queryByRole('radio', { name: /sister$/ }) !== null
  const critical = { giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } } as const
  const CHILD = { age: { value: 6, unit: 'years' }, guardian: { name: 'Kemi Example', relation: 'mother' } } as const
  it.each<[string, Partial<WalkInRequestTest>, () => void, Record<string, unknown>]>([
    ['the server says so', critical, () => {}, {}],
    ['the server wants it talked over with whoever takes it', { ...critical, privateTalkNeeded: true }, () => {}, {}],
    ['its value is critical on the page', {}, () => reads(execution({ abnormalFlag: 'critical_candidate' })), {}],
    ['there is somebody to call about it', {}, () => {}, { walkIn: { ...row, call: { about: 'critical', state: 'needed' } } }],
  ])('is a child’s result that needs a doctor now; an adult’s may be collected: %s', async (_what, test, set, work) => {
    request(SISTER, [ready('work-item-1', test)]); set()
    await open(work); await press(PAPER)
    expect(offered()).toBe(true)
    pick(/sister$/); two()
    expect(screen.queryByRole('checkbox', { name: 'We talked in private' }) !== null).toBe(test.privateTalkNeeded === true)
    await press('Cancel', sheet())
    change({ details: { ...atServer.details, ...CHILD } }); await later(); await back(); await press(PAPER)
    expect(offered()).toBe(false)
    expect(sheet().textContent).toContain('Give the paper only to Kemi Example, mother.')
  })
  it.each<[string, Partial<WalkInRequestTest>, () => void, Record<string, unknown>]>([
    ['that the server doesn’t call everyday', { sensitive: undefined }, () => {}, {}],
    ['with a word of a private test in it', {}, () => reads(execution({ resultType: 'text', textValue: 'HIV 1 reactive', numericValue: null })), {}],
    ['of a test that isn’t an everyday one', {}, () => reads(execution(), { ...execution({}, 'Genotype'), id: 'execution-2' }), {}],
  ])('is a result %s', async (_what, test, set, work) => {
    request(SISTER, [ready('work-item-1', test)]); set()
    await open(work); await press(PAPER)
    expect(offered()).toBe(false)
    expect(sheet().textContent).toContain('Not to Bola Example: they may collect other results, not this one.')
  })

  it('is a result of somebody whose age nobody knows', async () => {
    request({ ...SISTER, age: null })
    await open(); await press(PAPER)
    expect(offered()).toBe(false)
  })

  it('is another result for the same paper: the page doesn’t show what stands in it', async () => {
    request(SISTER, [ready(), ready('w-2', { testName: 'Full blood count' })])
    await open(); await press(PAPER)
    const others = () => within(sheet()).queryByRole('group', { name: 'Other results for the same paper' })
    const OPEN_EACH = 'For the other results, open each one: not all may go to Bola Example.'
    pick(/the patient$/); tick('Full blood count')
    expect([others() !== null, screen.queryByText(OPEN_EACH)]).toEqual([true, null])
    pick(/sister$/); two()
    expect([others(), screen.getByText(OPEN_EACH) !== null]).toEqual([null, true])
    await confirm()
    expect(sent().map(({ to, results }) => [to, results.map(({ workItemId }) => workItemId)])).toEqual([['collector', ['work-item-1']]])
  })

  it('is a result the server asks a private talk for', async () => {
    request(SISTER)
    await open(); await press(PAPER)
    pick(/sister$/); two()
    refuseOnce(422, 'PRIVATE_TALK_NEEDED')
    await confirm()
    expect([offered(), ticked()]).toEqual([false, []])
    expect(alertWords()).toContain('Check it all again.')
    two(); tick('We talked in private')
    await confirm()
    expect(sent().map(({ to, privateTalk }) => [to, privateTalk])).toEqual([['collector', false], ['patient', true]])
  })
})

describe('a press whose answer was lost', () => {
  async function lostOne() { const view = await open(); await forPaper(); loseTheAnswer(); await confirm(); return view }

  it('leaves the sheet as it was sent until it is known, also when it is closed and opened again', async () => {
    await lostOne()
    const locked = () => within(sheet()).getAllByRole('checkbox').every(box => box.matches(':disabled'))
    expect([locked(), ticked()]).toEqual([true, ['Name: Ada Example (fictional)', 'Age: 34 years']])
    await press('Cancel', sheet())
    expect(screen.getByText(TRY_BEFORE)).toBeTruthy()
    await press(PAPER)
    expect([locked(), ticked()]).toEqual([true, ['Name: Ada Example (fictional)', 'Age: 34 years']])
    expect(alertWords()).toContain('We don’t know yet if this was written down.')
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
  })

  it('is given up only by starting again, and that says where it may stand', async () => {
    await lostOne()
    await press('Start again', sheet())
    expect([alertWords(), ticked()]).toEqual([TRY_BEFORE, []])
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull()
    expect((await screen.findByRole('list', { name: 'Handed over' })).textContent).toContain('On paper, to the patient')
    // Ticked as before, it is the same one again, and there is nothing to warn of.
    two()
    expect(screen.queryByText(TRY_BEFORE)).toBeNull()
    tick('Phone: 0803 123 4567')
    expect(screen.getByText(TRY_BEFORE)).toBeTruthy()
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 2, 2])
    expect(said()).toContain(TRY_BEFORE)
  })

  it('is written down once where it is ticked the same after starting again', async () => {
    await lostOne()
    await press('Start again', sheet()); two(); await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
    expect(said()).not.toContain('We don’t know yet')
  })

  it('is still known after nothing could be given out for a while', async () => {
    await lostOne()
    change(HELD); await later(); await back()
    expect(closed()).toBe(true)
    expect(said()).toContain(TRY_BEFORE)
    change({ tests: [ready()] }); await later(); await back()
    await press(PAPER)
    expect(alertWords()).toContain('We don’t know yet if this was written down.')
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
  })

  it('is still known after the other sheet was opened, and where the list can’t be read', async () => {
    device(async () => {})
    await lostOne()
    api.labWalkInRequest.mockRejectedValue(lost())
    await press('Start again', sheet()); await press('Cancel', sheet())
    await press(FILE)
    expect(alertWords()).toContain(TRY_BEFORE)
    await press('Cancel', sheet())
    expect(said()).toContain(TRY_BEFORE)
    await press(PAPER)
    expect([ticked(), alertWords().startsWith('We don’t know yet if this was written down.')]).toEqual([['Name: Ada Example (fictional)', 'Age: 34 years'], true])
    // Everything else on the sheet is shut: what is said comes first.
    expect(document.activeElement?.textContent).toContain('We don’t know yet if this was written down.')
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
    // It opened with the focus in it, and still gives it back.
    expect(document.activeElement?.textContent).toBe(PAPER)
  })

  it('is still known after the result went out in the other way, and is written down once', async () => {
    device(async () => {})
    await lostOne()
    await press('Cancel', sheet())
    await forFile(); await confirm(FILE)
    await waitFor(() => expect(closed()).toBe(true))
    expect(said()).toContain(TRY_BEFORE)
    await press(PAPER)
    expect(alertWords()).toContain('We don’t know yet if this was written down.')
    await confirm()
    expect([papers.length, kept.map(({ body }) => body.form)]).toEqual([1, ['paper', 'file']])
  })

  it('is still known when they come back to the result', async () => {
    await lostOne()
    await press('Cancel', sheet())
    await backAndOpen()
    expect(said()).toContain(TRY_BEFORE)
    await press(PAPER)
    expect(alertWords()).toContain('We don’t know yet if this was written down.')
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
  })

  it('is nothing of another result’s, unless that one was to go on the same paper', async () => {
    const SECOND = { id: 'work-item-2', testName: 'Malaria parasite test' }, THIRD = { id: 'work-item-3', testName: 'Urinalysis' }
    request({}, [ready(), ready('work-item-2', { testName: SECOND.testName }), ready('work-item-3', { testName: THIRD.testName })])
    await open({}, [item(SECOND), item(THIRD)]); await forPaper(); tick('Malaria parasite test'); loseTheAnswer(); await confirm()
    await press('Cancel', sheet())
    await backAndOpen(THIRD.testName)
    expect(said()).not.toContain('We don’t know yet')
    await forPaper(); await confirm()
    expect(papers).toHaveLength(1)
    await backAndOpen(SECOND.testName)
    expect(said()).toContain(TRY_BEFORE)
    await backAndOpen()
    await press(PAPER); await confirm()
    expect([papers.length, kept.length]).toEqual([2, 2])
  })

  it('has no doubt of one that was refused before they left', async () => {
    await open(); await forPaper()
    refuseOnce(422, 'TWO_CHECKS_NEEDED'); await confirm()
    await press('Cancel', sheet()); await backAndOpen()
    expect(said()).toBe('')
  })

  it('has no doubt of a paper that was being printed again as they left', async () => {
    await open(); await forPaper(); await confirm()
    const go = hold()
    await press('Print it again'); await backAndOpen()
    expect(said()).toBe('')
    await go()
    expect([papers.length, said()]).toEqual([1, ''])
  })

  it('leaves what stands on the list of one result alone while another is given out', async () => {
    const SECOND = { id: 'work-item-2', testName: 'Malaria parasite test' }
    request({}, [ready(), ready('work-item-2', { testName: SECOND.testName })])
    device(fails('AbortError'))
    await open({}, [item(SECOND)]); await forFile(); await confirm(FILE)
    await within(sheet()).findByText('Nothing was shared. Press Share the file to try again.')
    await press('Cancel', sheet())
    await backAndOpen(SECOND.testName)
    expect(said()).not.toContain(NEVER_SENT)
    for (let times = 0; times < 2; times += 1) { await forPaper(); await confirm() }
    expect(papers).toHaveLength(2)
    await backAndOpen()
    expect(said()).toContain(NEVER_SENT)
    await press(PAPER)
    expect(alertWords()).toBe(NEVER_SENT)
  })

  it('says it on their return where they left while the answer was on its way', async () => {
    await open(); await forPaper()
    let answer = () => {}
    api.handOverLabResult.mockImplementationOnce((...asked: Parameters<typeof serve>) => new Promise(resolve => { answer = () => resolve(serve(...asked)) }))
    await confirm()
    await backAndOpen()
    expect(said()).toContain(TRY_BEFORE)
    await act(async () => { answer() })
    expect([papers.length, said()]).toEqual([0, expect.stringContaining(NEVER_PRINTED)])
    expect(said()).not.toContain('We don’t know yet')
  })

  it('is still known when the results were left altogether, for a call or for the work list', async () => {
    const view = await lostOne()
    await press('Cancel', sheet())
    view.unmount()
    await open()
    expect(said()).toContain(TRY_BEFORE)
    await press(PAPER)
    expect([alertWords(), ticked()]).toEqual([expect.stringContaining('We don’t know yet if this was written down.'), ['Name: Ada Example (fictional)', 'Age: 34 years']])
    // What is refused before the server looks for the key says nothing of the press before it.
    refuseOnce(403, 'WALK_IN_ACCESS_DENIED'); await confirm()
    expect(alertWords()).toContain('We don’t know yet if this was written down.')
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
  })

  it('is over once the server, which looks for the key first, refuses it for what was ticked', async () => {
    await open(); await forPaper()
    api.handOverLabResult.mockRejectedValueOnce(lost()); await confirm()
    refuseOnce(422, 'TWO_CHECKS_NEEDED'); await confirm()
    expect([alertWords(), within(sheet()).getAllByRole('checkbox').some(box => box.matches(':disabled'))]).toEqual(['Check two things first.', false])
    await press('Cancel', sheet())
    expect(said()).toBe('')
  })

  it('is not for whoever signs in after them to see', async () => {
    const view = await lostOne()
    const go = hold()
    await confirm()
    view.unmount()
    startStaffSessionGeneration()
    await go()
    await open()
    expect(said()).toBe('')
    await forPaper(); await confirm()
    expect([alertsOnPage(), new Set(keys()).size]).toEqual([0, 2])
  })

  it('is known after all where its answer comes while the sheet asks about it again: it goes on with the same one', async () => {
    await open(); await forPaper()
    const go = hold()
    await confirm(); await backAndOpen()
    await press(PAPER)
    expect([alertWords(), within(sheet()).getAllByRole('checkbox').every(box => box.matches(':disabled'))]).toEqual([expect.stringContaining('We don’t know yet if this was written down.'), true])
    await go()
    expect(within(sheet()).queryByRole('alert')).toBeNull()
    expect([ticked(), within(sheet()).getAllByRole('checkbox').some(box => box.matches(':disabled'))]).toEqual([['Name: Ada Example (fictional)', 'Age: 34 years'], false])
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Handed over', hidden: true })).getAllByRole('listitem', { hidden: true })).toHaveLength(1))
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size, said()]).toEqual([1, 1, 1, expect.not.stringContaining(NEVER_PRINTED)])
  })

  it('is said to stand on the list where they then don’t print it, or change what they ticked', async () => {
    await open(); await forPaper()
    const go = hold()
    await confirm(); await backAndOpen(); await press(PAPER); await go()
    tick('Name: Ada Example (fictional)')
    expect(alertWords()).toBe(NEVER_PRINTED)
    await press('Cancel', sheet())
    expect(said()).toBe(NEVER_PRINTED)
  })

  it('keeps the focus in the sheet when its words go', async () => {
    await open(); await forPaper()
    const go = hold()
    await confirm(); await backAndOpen(); await press(PAPER)
    expect(document.activeElement?.textContent).toContain('We don’t know yet if this was written down.')
    await go()
    expect((document.activeElement as HTMLInputElement).labels?.[0]?.textContent).toBe('Name: Ada Example (fictional)')
  })

  it('leaves the focus where they put it meanwhile', async () => {
    await open(); await forPaper()
    const go = hold()
    await confirm(); await backAndOpen(); await press(PAPER)
    const cancel = within(sheet()).getByRole('button', { name: 'Cancel' })
    cancel.focus(); await go()
    expect([document.activeElement, within(sheet()).queryByRole('alert')]).toEqual([cancel, null])
  })

  it('ends where the request was corrected since, once another was given out beside it', async () => {
    await lostOne()
    await press('Cancel', sheet())
    change({ details: { ...atServer.details, name: 'Ada Corrected (fictional)' } }); await later(); await back()
    const again = async () => { await press(PAPER); const words = screen.queryAllByText(TRY_BEFORE).length; tick('Name: Ada Corrected (fictional)', 'Age: 34 years'); await confirm(); return words }
    expect([await again(), await again(), papers.length]).toEqual([1, 0, 2])
    expect(said()).not.toContain(TRY_BEFORE)
  })

  it('is waited for where its answer is still to come, also after another was given out and the request corrected', async () => {
    await open(); await forPaper()
    const go = hold()
    await confirm(); await backAndOpen()
    change({ details: { ...atServer.details, name: 'Ada Corrected (fictional)' } }); await later(); await back()
    await press(PAPER); tick('Name: Ada Corrected (fictional)', 'Age: 34 years'); await confirm()
    await press(PAPER); await press('Cancel', sheet())
    expect([papers.length, kept.length]).toEqual([1, 1])
    await go()
    expect([kept.length, said()]).toEqual([2, expect.stringContaining(NEVER_PRINTED)])
  })

  it('of one paper for two results is said on the page of the other still, after the first was given out again', async () => {
    const SECOND = { id: 'work-item-2', testName: 'Malaria parasite test' }
    request({}, [ready(), ready('work-item-2', { testName: SECOND.testName })])
    await open({}, [item(SECOND)]); await forPaper(); tick('Malaria parasite test')
    const go = hold()
    await confirm(); await backAndOpen(); await go()
    expect([papers.length, kept.length, said()]).toEqual([0, 1, expect.stringContaining(NEVER_PRINTED)])
    for (let times = 0; times < 2; times += 1) { await forPaper(); await confirm() }
    expect(papers).toHaveLength(2)
    expect(said()).not.toContain(NEVER_PRINTED)
    await backAndOpen(SECOND.testName)
    expect(said()).toContain(NEVER_PRINTED)
  })

  it('has no doubt of one that turns out refused while the sheet asks about it again', async () => {
    await open(); await forPaper()
    let refuse = () => {}
    api.handOverLabResult.mockImplementationOnce(() => new Promise((_, no) => { refuse = () => no(refusal(422, 'TWO_CHECKS_NEEDED')) }))
    await confirm(); await backAndOpen(); await press(PAPER)
    await act(async () => { refuse() })
    expect(within(sheet()).queryByRole('alert')).toBeNull()
    await press('Cancel', sheet())
    expect(said()).toBe('')
  })

  it('stays in doubt while its first answer is still to come, though pressing again was refused', async () => {
    await open(); await forPaper()
    const go = hold()
    await confirm(); await backAndOpen(); await press(PAPER)
    refuseOnce(403, 'WALK_IN_ACCESS_DENIED'); await confirm()
    expect(alertWords()).toContain('We don’t know yet if this was written down.')
    await go()
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
  })

  it('has the focus on what may stand on the list, once they start again', async () => {
    await lostOne()
    await press('Start again', sheet())
    expect([document.activeElement?.tagName, document.activeElement?.textContent]).toEqual(['DIV', expect.stringContaining(TRY_BEFORE)])
  })

  it('says where it may stand when it is given out in the other way instead', async () => {
    device(async () => {})
    await lostOne()
    await press('Cancel', sheet()); await press(FILE)
    expect([alertWords(), within(sheet()).getAllByRole('checkbox').every(box => !box.matches(':disabled'))]).toEqual([TRY_BEFORE, true])
  })

  it.each([['with the sheet open', false], ['with the sheet closed', true]])('says where it may stand when the request is corrected %s', async (_when, closing) => {
    await lostOne()
    if (closing) await press('Cancel', sheet())
    change({ details: { ...atServer.details, name: 'Ada Corrected (fictional)' } }); await later(); await back()
    if (closing) await press(PAPER)
    expect(alertWords()).toBe(closing ? TRY_BEFORE : `${TRY_BEFORE} ${CHANGED}`)
    expect(ticked()).toEqual([])
    tick('Name: Ada Corrected (fictional)', 'Age: 34 years')
    await confirm()
    expect([papers.length, new Set(keys()).size]).toEqual([1, 2])
  })

  it('stands on the list where it may not be printed any more', async () => {
    await lostOne()
    change(HELD)
    await confirm()
    expect((await screen.findByText('Not printed')).closest('[role]')!.textContent).toBe('Warning: Not printedThe sample may be someone else’s.')
    expect(await screen.findByText(NEVER_PRINTED)).toBeTruthy()
    expect(screen.queryByText('Not given out')).toBeNull()
    expect(screen.getByRole('list', { name: 'Handed over' })).toBeTruthy()
  })

  it.each([['isn’t there for a moment', 404, 'API_ROUTE_NOT_FOUND'], ['can’t be read', 503, 'SERVICE_UNAVAILABLE']])('stays where the request %s', async (_what, status, code) => {
    await lostOne()
    api.labWalkInRequest.mockRejectedValueOnce(refusal(status, code))
    await back()
    expect(screen.getByText('Couldn’t load the request again')).toBeTruthy()
    expect([ticked(), alertWords().startsWith('We don’t know yet')]).toEqual([['Name: Ada Example (fictional)', 'Age: 34 years'], true])
    await confirm()
    expect([papers.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
    await waitFor(() => expect(screen.queryByText('Couldn’t load the request again')).toBeNull())
  })

  it('of a file is sent once from a later sheet too, which closes once it is shared', async () => {
    const share = device(async () => {})
    await open(); await forFile(); loseTheAnswer(); await confirm(FILE)
    await press('Cancel', sheet()); await press(FILE); await confirm(FILE)
    await waitFor(() => expect(closed()).toBe(true))
    expect([share.mock.calls.length, kept.length, new Set(keys()).size]).toEqual([1, 1, 1])
    expect(said()).toMatch(/^The share list was opened/)
  })

  it('of a file closes its sheet once it is shared, also where another was lost after it', async () => {
    const share = device(async () => {})
    const byEmail = () => { pick('Yes', 'Email'); two(); tick('I read the email address back to them') }
    await open(); await forFile(); loseTheAnswer(); await confirm(FILE)
    await press('Start again', sheet()); byEmail(); loseTheAnswer(); await confirm(FILE)
    await press('Cancel', sheet()); await press(FILE)
    await press('Start again', sheet())
    pick('Yes', /^WhatsApp to 0803 123 4567/); two(); tick('I read the number back to them'); await confirm(FILE)
    await waitFor(() => expect(closed()).toBe(true))
    expect([share.mock.calls.length, kept.map(({ body }) => body.way), new Set(keys()).size, keys().at(-1) === keys()[0]]).toEqual([1, ['whatsapp', 'email'], 2, true])
  })

  it('of a file is sent once', async () => {
    const share = device(async () => {})
    await open(); await forFile(); loseTheAnswer(); await confirm(FILE)
    expect(alertWords()).toContain('We don’t know yet if this was written down. Press Share the file again')
    expect(share).not.toHaveBeenCalled()
    await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect([kept.length, new Set(keys()).size]).toEqual([1, 1])
  })
})

describe('what changes between the press and the paper or the file', () => {
  it('prints nothing of a request that was corrected, and says what was written down', async () => {
    request(SISTER)
    await open(); await press(PAPER); pick(/sister$/); two()
    const go = hold()
    await confirm()
    change({ details: { ...atServer.details, collector: null } }); await back(); await go()
    expect(papers).toEqual([])
    expect(alertWords()).toBe(`${NEVER_PRINTED} ${CHANGED}`)
    expect(within(sheet()).getByRole('button', { name: PAPER })).toBeTruthy()
  })

  it.each([['while the server answers', holdTheAnswer], ['while the file is made', holdTheFile]])('shares nothing that may not leave as a file any more: %s', async (_when, begin) => {
    const share = device(async () => {})
    await open(); await forFile()
    const go = begin()
    await confirm(FILE)
    change(PAPER_ONLY_NOW); await back()
    expect(closed()).toBe(true)
    await go()
    expect(share).not.toHaveBeenCalled()
    expect(await screen.findByText(NEVER_SENT)).toBeTruthy()
    expect(screen.getByRole('button', { name: PAPER }).getAttribute('aria-disabled')).toBeNull()
  })

  it.each([['name', { name: 'Chika Other (fictional)' }], ['date of birth', { dateOfBirth: '1990-02-03' }]])('prints and shares nothing for another %s than was asked', async (what, details) => {
    request({ dateOfBirth: '1992-02-03' })
    const share = device(async () => {})
    await open()
    for (const form of ['paper', 'file'] as const) {
      const other = { ...atServer.details, ...details }
      await (form === 'paper' ? press(PAPER) : press(FILE))
      if (form === 'file') pick('Yes', 'Email')
      tick(/^Name: /, /^Date of birth: /)
      if (form === 'file') tick('I read the email address back to them')
      api.handOverLabResult.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => {
        const answer = await serve(...asked)
        return { ...answer, content: { ...answer.content!, person: { ...answer.content!.person, name: other.name, dateOfBirth: other.dateOfBirth ?? null } } }
      })
      await confirm(form === 'paper' ? PAPER : FILE)
      expect([what, form, papers.length, share.mock.calls.length, paperPdf.mock.calls.length]).toEqual([what, form, 0, 0, 0])
      expect([alertWords().endsWith(CHANGED), ticked()]).toEqual([true, []])
      await press('Cancel', sheet())
    }
    expect(said()).toContain(`${NEVER_PRINTED} ${NEVER_SENT}`)
  }, 20_000)

  it('makes no file once the page is left', async () => {
    device(async () => {})
    const view = await open(); await forFile()
    const go = hold()
    await confirm(FILE)
    view.unmount(); await go()
    expect(paperPdf).not.toHaveBeenCalled()
  })

  it('asks the server anew for a file to a number that was corrected', async () => {
    let answer: () => Promise<void> = fails('AbortError')
    const share = device(() => answer())
    const away = async () => { await press(FILE); pick('No'); two(); tick('I read the number back to them') }
    await open(); await away(); await confirm(FILE)
    await within(sheet()).findByText('Nothing was shared. Press Share the file to try again.')
    await press('Cancel', sheet())
    change({ details: { ...atServer.details, phone: '+2348055550000' } }); await back()
    answer = async () => {}
    await away(); await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2))
    expect([kept.length, new Set(keys()).size]).toEqual([2, 2])
  })

  it('says that a file which never left is on the list, where another way was chosen after it', async () => {
    let answer: () => Promise<void> = fails('AbortError')
    device(() => answer())
    await open(); await forFile(); await confirm(FILE)
    await within(sheet()).findByText('Nothing was shared. Press Share the file to try again.')
    answer = async () => {}
    pick('Email'); tick('I read the email address back to them')
    await confirm(FILE)
    await waitFor(() => expect(closed()).toBe(true))
    expect(screen.getByText(/^The share list was opened/).textContent).toContain(NEVER_SENT)
    await press(PAPER); await press('Cancel', sheet())
    expect(screen.queryByText(/though the file wasn’t sent/)).toBeNull()
  })

  it('says it also where a try between them was refused', async () => {
    let answer: () => Promise<void> = fails('AbortError')
    device(() => answer())
    await open(); await forFile(); await confirm(FILE)
    await within(sheet()).findByText('Nothing was shared. Press Share the file to try again.')
    pick('Email'); tick('I read the email address back to them')
    expect(within(sheet()).getByText(NEVER_SENT)).toBeTruthy()
    refuseOnce(422, 'READ_BACK_NEEDED'); await confirm(FILE)
    answer = async () => {}
    pick('Another way'); tick('I read back to them where it goes'); await confirm(FILE)
    await waitFor(() => expect(closed()).toBe(true))
    expect(screen.getByText(/^The share list was opened/).textContent).toContain(NEVER_SENT)
  })

  it('never says that a file wasn’t sent while the share list is open for it, and waits for that list', async () => {
    let shared = () => {}, closes = () => {}
    const share = device(() => new Promise<void>((resolve, reject) => { shared = resolve; closes = () => reject(new DOMException('', 'AbortError')) }))
    await open(); await forFile(); await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    change({ details: { ...atServer.details, phone: '+2348055550000' } }); await back()
    expect(alertWords()).toBe(CHANGED)
    await act(async () => { shared() })
    expect(alertWords()).toBe(CHANGED)
    pick('Yes', 'Email'); two(); tick('I read the email address back to them'); await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2))
    await press('Cancel', sheet())
    expect(said()).not.toContain('wasn’t sent')
    await act(async () => { closes() })
    expect(said()).toContain(NEVER_SENT)
  })

  it('waits for that list also where a paper was given out meanwhile and another sheet opened', async () => {
    let closes = () => {}
    const share = device(() => new Promise<void>((_, reject) => { closes = () => reject(new DOMException('', 'AbortError')) }))
    await open(); await forFile(); await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    await press('Cancel', sheet())
    await forPaper(); await confirm()
    await press(PAPER); await press('Cancel', sheet())
    expect([papers.length, said()]).toEqual([1, expect.not.stringContaining('wasn’t sent')])
    await act(async () => { closes() })
    expect(said()).toContain(NEVER_SENT)
  })

  it('writes the same file down again on a later sheet', async () => {
    let shared = () => {}
    const share = device(() => new Promise<void>(resolve => { shared = resolve }))
    await open(); await forFile(); await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    await press('Cancel', sheet()); await forFile(); await act(async () => { shared() })
    await confirm(FILE)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2))
    expect([kept.length, new Set(keys()).size]).toEqual([2, 2])
  })

  it('gives up on a file that doesn’t come', async () => {
    const share = device(async () => {})
    await open(); await forFile()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      paperPdf.mockReturnValueOnce(new Promise(() => {}))
      await confirm(FILE)
      await act(async () => { await vi.advanceTimersByTimeAsync(29_000) })
      expect(within(sheet()).getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
      expect(alertWords()).toBe('The file could not be made. Check your internet and press Share the file again, or print the result.')
    } finally { vi.useRealTimers() }
    await press('Cancel', sheet())
    expect([closed(), share.mock.calls.length]).toEqual([true, 0])
  })

  it('says nothing was printed where the request was corrected while it was printed again', async () => {
    await open(); await forPaper(); await confirm()
    expect(said()).toContain('Hand the paper over now.')
    const go = hold()
    await press('Print it again')
    change({ details: { ...atServer.details, name: 'Ada Corrected (fictional)' } }); await later(); await back()
    expect(said()).not.toContain('Hand the paper over now.')
    await go()
    expect([papers.length, alertWords()]).toEqual([1, `Nothing was printed. ${CHANGED}`])
  })

  it('sends the result as the page shows it, so a newer one is looked at first', async () => {
    request({}, [ready('work-item-1', { resultVersion: 3 })])
    await open(); await forPaper(); await confirm()
    expect(sent()[0]!.results).toEqual([{ workItemId: 'work-item-1', resultId: 'result-1', resultVersion: 2 }])
    expect(papers).toEqual([])
    expect((await screen.findByText('Not given out')).closest('[role]')!.textContent).toContain('There is a newer result.')
  })

  it('reads the request again every minute', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-10-09T12:20:00.000Z') })
    try {
      await open()
      const read = api.labWalkInRequest.mock.calls.length
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
      expect(api.labWalkInRequest).toHaveBeenCalledTimes(read + 1)
    } finally { vi.useRealTimers() }
  })
})

describe('what the page says afterwards', () => {
  it('says “Not given out” no more once they begin again', async () => {
    await open(); await forPaper()
    refuseOnce(409, 'RESULT_CHANGED')
    await confirm()
    expect(screen.getByText('Not given out')).toBeTruthy()
    await forPaper()
    expect(screen.queryByText('Not given out')).toBeNull()
    await confirm()
    expect([papers.length, screen.queryByText('Not given out')]).toEqual([1, null])
  })

  it('says “Not shared” of a file that is on the list', async () => {
    device(fails('AbortError'))
    await open(); await forFile(); await confirm(FILE)
    await within(sheet()).findByText('Nothing was shared. Press Share the file to try again.')
    change(HELD)
    await confirm(FILE)
    expect((await screen.findByText('Not shared')).closest('[role]')!.textContent).toBe('Warning: Not sharedThe sample may be someone else’s.')
    expect(await screen.findByText(NEVER_SENT)).toBeTruthy()
    expect(screen.queryByText('Not given out')).toBeNull()
  })

  it('says that a paper which wasn’t printed is on the list, once another is asked for', async () => {
    await open(); await forPaper()
    vi.mocked(window.print).mockImplementationOnce(() => { throw new Error('refused') })
    await confirm()
    await screen.findByText('Not printed. Print it again.')
    // Beside its own button nothing more is needed.
    expect(said()).not.toContain(NEVER_PRINTED)
    await press(PAPER)
    expect(alertWords()).toBe(NEVER_PRINTED)
    await press('Cancel', sheet())
    expect([said().includes(NEVER_PRINTED), screen.queryByRole('button', { name: 'Print it again' }), shownText('Not printed. Print it again.')]).toEqual([true, null, false])
  })

  it('says it also where the paper’s tab is closed before it is ready, and another sheet is open by then', async () => {
    const { closes } = safari()
    await open(); await forPaper()
    const go = holdTheFile()
    await confirm()
    expect(said()).toContain('Hand the paper over now.')
    await press(PAPER)
    expect(within(sheet()).queryByRole('alert')).toBeNull()
    closes(); await go()
    await waitFor(() => expect(alertWords()).toBe(NEVER_PRINTED))
    expect(shownText(/^Not printed/)).toBe(false)
  })

  it('says it on the page of each result that was on it', async () => {
    const SECOND = { id: 'work-item-2', testName: 'Malaria parasite test' }
    request({}, [ready(), ready('work-item-2', { testName: SECOND.testName })])
    const { closes } = safari()
    await open({}, [item(SECOND)]); await forPaper(); tick('Malaria parasite test')
    const go = holdTheFile()
    await confirm(); await press(PAPER); await press('Cancel', sheet())
    closes(); await go()
    await waitFor(() => expect(said()).toContain(NEVER_PRINTED))
    await backAndOpen(SECOND.testName)
    expect(said()).toContain(NEVER_PRINTED)
  })

  it('counts a paper as printed where the page prints itself because its PDF couldn’t be made', async () => {
    safari(); paperPdf.mockRejectedValueOnce(new Error('no PDF'))
    await open(); await forPaper(); await confirm()
    await waitFor(() => expect(papers).toHaveLength(1))
    expect(said()).toContain('Hand the paper over now.')
    await press(PAPER); await press('Cancel', sheet())
    expect(said()).not.toContain(NEVER_PRINTED)
  })

  it('knows that the first one came out where only printing it again was refused', async () => {
    await open(); await forPaper(); await confirm()
    vi.mocked(window.print).mockImplementationOnce(() => { throw new Error('refused') })
    await press('Print it again')
    await screen.findByText('Not printed. Print it again.')
    await press(PAPER); await press('Cancel', sheet())
    expect(said()).not.toContain('though nothing was printed')
  })

  it('doesn’t ask for a paper to be handed over that wasn’t printed', async () => {
    vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('no') })
    await open(); await forPaper(); await confirm()
    expect(await screen.findByText('Written down at 13:30.')).toBeTruthy()
    expect(screen.queryByText(/Hand the paper over now/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Print it again' })).toBeTruthy()
  })

  it('begins no other hand-over while one is printed again', async () => {
    await open(); await forPaper(); await confirm()
    const go = hold()
    await press('Print it again'); await press(PAPER)
    expect([closed(), screen.getByRole('button', { name: PAPER }).getAttribute('aria-disabled')]).toEqual([true, 'true'])
    await go()
    expect(papers).toHaveLength(2)
    await press(PAPER)
    expect(closed()).toBe(false)
  })

  it('doesn’t print it again once the request was corrected', async () => {
    await open(); await forPaper(); await confirm()
    change({ details: { ...atServer.details, name: 'Ada Corrected (fictional)' } }); await back()
    expect(screen.queryByRole('button', { name: 'Print it again' })).toBeNull()
  })

  it('asks anew whether WhatsApp is all right once the number was corrected', async () => {
    device(async () => {})
    await open(); pick('Yes')
    expect(screen.getByRole('button', { name: 'Tell the patient it’s ready' })).toBeTruthy()
    change({ details: { ...atServer.details, phone: '+2348055550000' } }); await back()
    expect(screen.queryByRole('button', { name: 'Tell the patient it’s ready' })).toBeNull()
  })
})

describe('what stays on paper', () => {
  const line = (overrides: Partial<SlipLine> = {}): SlipLine => ({ key: '1', test: 'Haemoglobin', value: '12.1', text: false, unit: 'g/dL', range: null, flag: 'normal', ...overrides })
  const PRIVATE = 'On paper only. Hand it to the patient, in private.'

  it.each(['Full blood count', ' full  blood count (FBC)', 'FBC and malaria parasite test', 'Urea, electrolytes & creatinine', 'E/U/Cr', 'Urinalysis', 'HbA1c'])('may leave as a file: %s', test => {
    expect(onPaperOnly(34, [line({ test })])).toBeNull()
  })

  // What the list doesn't know stays on paper too.
  it.each(['HIV 1 and 2', 'HBsAg', 'Hepatitis B screen', 'VDRL', 'Genotype', 'Pregnancy test', 'PSA', 'Full blood count with HIV', 'FBC and VDRL', 'Urea, HBsAg', 'Blood group and genotype', 'Random', 'Lab test', 'Demo panel 7', '', '()'])('stays on paper: %s', test => {
    expect(onPaperOnly(34, [line({ test })])).toBe(PRIVATE)
  })

  it.each(['No malaria parasites seen', 'Plasmodium falciparum seen ++, 2 to 5 per field', 'Hb 12.1g/dL\nWBC 5.6 x10^9/L\nNeutrophils 60%, lymphocytes 35%\nPlatelets 210 x 10⁹/L', 'PROTEIN: trace; glucose: nil; pH 6.0',
    'Creatinine 80 µmol/L', 'Creatinine 80 μmol/l', '5.6 mmol/L', 'HbA1c 6.1%', 'Hypersegmented neutrophils', 'Salmonella typhi O 1:80', 'Target cells seen', 'Negative', '5.4',
    'P. falciparum ++', 'WBC 5,000 /mm³', 'WBC 6.1 x10^9/L', 'RBC 4.5 million/uL', 'Malaria rapid diagnostic test: positive', 'Widal test: negative', 'Hb 12.1 g/dL'])('may leave as a file with these words: %s', value => {
    expect(onPaperOnly(34, [line({ text: true, value })])).toBeNull()
  })

  // The clinical reader's words, and any word the list of everyday ones doesn't know.
  it.each(['HIV1 reactive', 'HepB positive', 'RPR 1:8', 'HbAS', 'A/S', 'A A', 'Hb S present', 'Lymphoblasts 10%', 'MTB detected', 'HCVAb negative', 'R.V.S negative', 'O positive', 'Blood: A positive',
    'HB: positive', 'HB negative', 'PG: positive', 'Urine test: positive', 'Blood test not detected', 'Rapid diagnostic test 1 and 2: positive',
    'Hb 12.1 g/dL\nHBsAg: negative', 'Pregnancy test positive', 'HIV1/2: negative', 'H.I.V negative', 'ＨＩＶ negative', 'RVST: negative', 'Hep B: negative', 'HBs-Ag negative', 'bHCG negative', 'RPR negative', 'TPHA negative',
    'HbSS', 'Hb AS', 'Hb S: nil', 'AFB seen', 'CD4 count 400', 'Viral load low', 'Not fit for work', 'Négatif', 'Ba a gani ba'])('stays on paper with these words: %s', value => {
    expect(onPaperOnly(34, [line({ text: true, value })])).toBe(PRIVATE)
  })

  it('stays on paper for a word in the range or the unit too, and for any one of several tests', () => {
    expect(onPaperOnly(34, [line({ range: '12.0-15.5' }), line({ range: 'Up to 10', unit: 'mm/hr' })])).toBeNull()
    expect(onPaperOnly(34, [line({ range: 'Non-reactive' })])).toBe(PRIVATE)
    expect(onPaperOnly(34, [line({ unit: 'copies/mL' })])).toBe(PRIVATE)
    expect(onPaperOnly(34, [line(), line({ key: '2', test: 'Genotype' })])).toBe(PRIVATE)
  })

  it('stays on paper for a patient under 18, or of no known age', () => {
    expect(onPaperOnly(18, [line()])).toBeNull()
    expect(onPaperOnly(null, [line()])).toBe(PRIVATE)
    for (const age of [0, 17, Number.NaN]) expect(onPaperOnly(age, [line()])).toBe('Under 18: on paper only. Hand it to their parent or guardian, in private.')
  })
})

// The clinical reader's table: under 18 the words go by the kind of test, and by whether a doctor asked for it.
describe('for somebody under 18', () => {
  const ORDINARY = 'Under 18: on paper only. Hand it to their parent or guardian, in private.'
  const DOCTOR = 'Not given out here for somebody under 18. Send it to the doctor who asked for the test.'
  const LEAD = 'Not given out here for somebody under 18. Ask the clinical lead.'
  const CHILD = { age: { value: 15, unit: 'years' }, guardian: { name: 'Kemi Example', relation: 'mother' } } as const
  const PAPER_FROM = { prescriberName: 'Dr Example', facilityName: 'Example Clinic', prescriberPhone: null, writtenOn: '2026-10-08', paperReference: null }
  /** One test of that name, with the result as typed, for somebody of that age. */
  const has = (testName: string, { details = CHILD, of = {}, test = {}, doctor = false }: { details?: Partial<WalkInRequest['details']>; of?: Partial<LabResultRevision>; test?: Partial<WalkInRequestTest>; doctor?: boolean } = {}) => {
    shownName = testName
    reads(execution(of, testName))
    request({ ...(doctor ? { tellDoctor: true } : {}), ...details }, [ready('work-item-1', { testName, ...test })])
    if (doctor) change({ request: { ...atServer.request, outside: PAPER_FROM } })
  }
  afterEach(() => { shownName = 'Haemoglobin' })
  const held = async () => (await screen.findByText('Don’t give this out here')).closest('[data-intent]')!.textContent
  const nothingToPress = () => { for (const name of ['Print', PAPER, FILE, /it’s ready/]) expect(screen.queryByRole('button', { name }), String(name)).toBeNull() }

  it.each(['Haemoglobin', 'Malaria parasite test', 'FBC and malaria parasite test', 'Urinalysis',
    'Blood sugar (random)', 'Malaria parasite test (RDT)', 'Malaria parasite (film)', 'Thick film for malaria', 'Urinalysis, routine', 'Potassium', 'Bilirubin (total)', 'Blood group'])('an everyday test goes on paper to their adult: %s', async testName => {
    has(testName); await open()
    expect(screen.getByText(ORDINARY)).toBeTruthy()
    expect([screen.queryByRole('button', { name: PAPER }) !== null, screen.queryByRole('button', { name: FILE })]).toEqual([true, null])
  })

  it.each(['HIV 1 and 2', 'VDRL', 'Syphilis', 'HBsAg', 'Hepatitis C antibody', 'Chlamydia', 'Gonorrhoea culture', 'Pregnancy test', 'Genotype', 'FBC and VDRL', 'Blood group and genotype', 'Sickling test', 'G6PD', 'Mantoux', 'Random', 'A test nobody put on the list'])('any other goes to the doctor who asked, or else the clinical lead is asked: %s', async testName => {
    has(testName, { doctor: true }); await show()
    expect(await held()).toContain(DOCTOR)
    nothingToPress()
    cleanup(); has(testName); await show()
    expect(await held()).toContain(LEAD)
    nothingToPress()
  })

  it.each<[string, Parameters<typeof has>[1]]>([
    ['its result names something private', { of: { resultType: 'text', numericValue: null, textValue: 'HIV1/2: negative', unit: null } }],
    ['its result is a genotype', { of: { resultType: 'text', numericValue: null, textValue: 'AS', unit: null } }],
    ['the server keeps it private', { test: { private: true } }],
    ['the server calls it sensitive', { test: { sensitive: true } }],
    ['the server asks for a talk in private first', { test: { sensitive: true, privateTalkNeeded: true, giveOut: { paper: 'PRIVATE_TALK_NEEDED', file: 'PRIVATE_TALK_NEEDED' } } }],
  ])('so does an everyday one where %s', async (_what, of) => {
    has('Haemoglobin', { ...of, doctor: true }); await show()
    expect(await held()).toContain(DOCTOR)
    nothingToPress()
  })

  it('nor is an everyday one given with another kind in the same result', async () => {
    has('Haemoglobin'); reads(execution(), { ...execution({}, 'Genotype'), id: 'execution-2' }); await show()
    expect(await held()).toContain(LEAD)
    nothingToPress()
  })

  const typed = (textValue: string): Partial<LabResultRevision> => ({ resultType: 'text', numericValue: null, textValue, unit: null })
  it.each([
    ['Malaria parasite test', 'Gamets seen'], ['FBC', 'MCV 82 fl, MCH 28 pg, normocytic normochromic'], ['FBC', 'Hb 11.2. No abnormal cells seen'],
    ['FBC', 'Hb 11.2 (normal)'], ['FBC', 'Hb: normal. No malaria parasites seen'], ['HB', '11.2'], ['FBC', 'Hb 9, no malaria parasites seen'], ['FBC', 'MCH 28 pg\nNo abnormal cells'], ['Blood group', 'AB positive'],
    ['Blood group and Rhesus', 'O positive'], ['Full blood count with differential', 'Hb 11.2'], ['Blood film for malaria parasites', 'No malaria parasites seen'],
    ['Widal test', 'Salmonella typhi O 1:80\nParatyphi A S. typhi H 1:40'], ['Widal test', 'S. Para A S. Para B negative'],
    ['FBC with differential', 'Hb 11.2'], ['Blood film for malaria parasite', 'No malaria parasites seen'], ['Blood group & Rhesus', 'O positive'],
    // Two capitals beside each other that are no genotype.
    ...['Bottle A S. aureus, bottle B no growth', 'Group A S. pyogenes grown', 'Toxin A C. difficile positive', 'CIP S C S CN R', 'S S R S', 'R S S', 'I S S', 'A S T 450, A L T 300', 'A S O titre 400', 'A C R 45', 'Protein S S 30', 'Group A C-reactive protein 48', 'S. C Reactive protein 12', 'S C reactive protein 48']
      .map(value => ['Urine culture', value]),
  ])('its own words, and ones this page doesn’t know, don’t keep an everyday result from them: %s, %s', async (testName, value) => {
    has(testName, { of: typed(value) }); await open()
    expect(screen.getByText(ORDINARY)).toBeTruthy()
  })

  it.each([['HB', 'Positive'], ['FBC', 'HB: 1+ positive'], ['Urinalysis', 'PT positive'], ['Urinalysis', 'SG 1.020\nPG positive'],
    ['Urinalysis', 'pus cells 2-4 PG nil'], ['Urinalysis', 'pus cells 10 PG: nil'], ['Urinalysis', 'PG: +ve'], ['Urinalysis', 'PG ++'], ['Urinalysis', 'PT weakly reactive'], ['FBC', 'PCV 34\nHB 11 positive'], ['Blood group', 'O positive, AA'], ['Blood group', 'O positive, A S'], ...['O positive, A  S', 'O positive, A\tS', 'O positive, A - S', 'O positive, A–S', 'O positive, A.S', 'Group O A S', 'O POS A S.', 'O positive (A S)', 'O positive, A S, repeat', 'O positive A S repeat sample', 'Result A S on film', 'O positive A S Repeat', 'O positive A S Confirmed', 'S  S'].map(value => ['Blood group', value]), ['Blood group and Rhesus', 'O Rh D positive, S C'], ['FBC', 'Group O+, AS'], ['Blood group', 'O Rh D positive / SS'],
    ['FBC', 'Hb: as'], ['FBC', 'Hb 11.2\nas'], ['Urine microscopy', 'TV seen'], ['Urine microscopy', 'Gram negative diplococci'], ['Urine microscopy', 'Clue cells'], ['Urinalysis', 'Retro: negative'], ['Urinalysis', 'BHCG: nil'], ['FBC', 'HB: 12+ positive'], ['Haemoglobin', 'AS (one parent)'], ['Haemoglobin', 'Carrier'], ['Urinalysis', 'Trichomonas vaginalis seen']])('but what may be hepatitis, a pregnancy or a genotype does: %s, %s', async (testName, value) => {
    has(testName, { of: typed(value) }); await show()
    expect(await held()).toContain(LEAD)
    nothingToPress()
  })

  it('isn’t sent to a doctor who isn’t to be told', async () => {
    has('VDRL', { doctor: true, details: { ...CHILD, tellDoctor: false } }); await show()
    expect(await held()).toContain(LEAD)
  })

  it('one that needs a doctor now is handed over at once where the page only doesn’t know the test', async () => {
    has('A test nobody put on the list', { test: { giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } } }); await open()
    expect(screen.getByText('Needs a doctor now: on paper, and call their parent or guardian. The number on the request: 0803 123 4567.')).toBeTruthy()
    expect(screen.getByRole('button', { name: PAPER })).toBeTruthy()
    // Marked on the result alone.
    cleanup(); has('A test nobody put on the list', { of: { abnormalFlag: 'critical_candidate' } }); await open()
    expect(screen.getByRole('button', { name: PAPER })).toBeTruthy()
    // Or only by the call there is to make.
    cleanup(); has('A test nobody put on the list'); await open({ walkIn: { ...row, call: { about: 'critical', state: 'needed' } } })
    expect(screen.getByRole('button', { name: PAPER })).toBeTruthy()
  })

  it.each<[string, string, Partial<LabResultRevision>, Partial<WalkInRequestTest>]>([
    ['by its name', 'HIV 1 and 2', {}, {}], ['by a name for more than one', 'High vaginal swab', {}, {}], ['by its result', 'Haemoglobin', typed('HBsAg: reactive'), {}], ['by the server', 'Haemoglobin', {}, { sensitive: true }],
    ['by the server’s word who hears it', 'Haemoglobin', {}, { valueFor: 'doctor' }],
  ])('one known to be private isn’t, %s: the call about it is what can’t wait', async (_what, testName, of, test) => {
    has(testName, { doctor: true, of, test: { ...test, giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } } })
    await show({ walkIn: { ...row, call: { about: 'critical', state: 'needed' } } })
    expect(await held()).toContain(DOCTOR)
    nothingToPress()
    expect(screen.getByRole('link', { name: 'Call' }).getAttribute('href')).toBe('/provider/laboratory/calls/work-item-1/critical')
    // They were reached: nobody calls a second time.
    cleanup(); await show()
    await held()
    expect([screen.queryByText(/^Critical/), screen.queryByRole('link', { name: 'Call' })]).toEqual([null, null])
  })

  it('nothing is called about one that isn’t urgent', async () => {
    has('VDRL'); await show(); await held()
    expect(screen.queryByText(/^Critical/)).toBeNull()
  })

  it('names the doctor, and the number to agree it on', async () => {
    const PHONE_THEM = 'Phone them to agree how they get it on paper. Don’t say the result by phone.'
    has('VDRL', { doctor: true }); await show()
    expect(await held()).toContain(`${DOCTOR} Dr Example, Example Clinic: their number isn’t on the request. ${PHONE_THEM}`)
    cleanup(); change({ request: { ...atServer.request, outside: { ...PAPER_FROM, facilityName: null, prescriberPhone: '+2348035550199' } } }); await show()
    expect(await held()).toContain(`${DOCTOR} Dr Example: 0803 555 0199. ${PHONE_THEM}`)
    cleanup(); change({ details: { ...atServer.details, tellDoctor: false } }); await show()
    expect(await held()).not.toContain('Dr Example')
  })

  it('the server’s own reasons stay as they are', async () => {
    has('VDRL', { doctor: true, test: { giveOut: { paper: 'NOT_FOR_AGE', file: 'NOT_FOR_AGE' } } }); await show()
    expect((await screen.findByText('Don’t give this out now')).closest('[data-intent]')!.textContent).toContain('Not for somebody under 18. Ask the clinical lead.')
    cleanup(); has('VDRL', { doctor: true, test: { giveOut: { paper: 'CHECK_AGAIN', file: 'CHECK_AGAIN' } } }); await show()
    expect((await screen.findByText('Don’t give this out now')).closest('[data-intent]')!.textContent).toContain('Sex or age changed. Save, check and release it again.')
  })

  // Their parent or guardian reads the paper.
  it('the paper says nothing of what they told the laboratory in private', async () => {
    const on = async (age: WalkInRequest['details']['age']) => {
      has('Haemoglobin', { details: { age } }); papers = []
      api.handOverLabResult.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => {
        const made = await serve(...asked), content = made.content!
        return { ...made, content: { ...content, person: { ...content.person, age }, results: content.results.map(result => ({ ...result, sample: { ...result.sample!, medicines: 'Folic acid', pregnant: 'yes' as const, lastPeriod: '2026-08-01' } })) } }
      })
      await open(); await press(PAPER); tick('Name: Ada Example (fictional)', 'Phone: 0803 123 4567'); await confirm()
      cleanup()
      return ['Drawn by: Demo Nurse', 'Medicines: Folic acid', 'Pregnant: Yes', 'First day of the last period: 1 Aug 2026'].map(words => papers[0]!.includes(words))
    }
    expect(await on({ value: 17, unit: 'years' })).toEqual([true, false, false, false])
    expect(await on({ value: 18, unit: 'years' })).toEqual([true, true, true, true])
  })

  it('of no known age with an adult named for them counts as under 18', async () => {
    has('VDRL', { details: { ...CHILD, age: null } }); await show()
    expect(await held()).toContain(LEAD)
    cleanup(); has('Haemoglobin', { details: { ...CHILD, age: null } }); await open()
    expect(screen.getByText(ORDINARY)).toBeTruthy()
  })

  it('from 18, or of no known age, it goes on paper to the patient as before', async () => {
    for (const age of [{ value: 18, unit: 'years' } as const, null]) {
      has('VDRL', { doctor: true, details: { age } }); await open()
      expect(screen.getByText('On paper only. Hand it to the patient, in private.')).toBeTruthy()
      expect(screen.getByRole('button', { name: PAPER })).toBeTruthy()
      cleanup()
    }
  })

  // What another result says only its own page shows, so an everyday one may be private too.
  it('no other result goes on the same paper', async () => {
    const others = [ready('work-item-2', { testName: 'VDRL' }), ready('work-item-3', { testName: 'Malaria parasite test' })], openEach = 'For the other results, open each one.'
    has('Haemoglobin'); change({ tests: [...atServer.tests, ...others] }); await open(); await press(PAPER)
    expect([within(sheet()).queryByRole('checkbox', { name: 'VDRL' }), within(sheet()).queryByRole('checkbox', { name: 'Malaria parasite test' }), within(sheet()).queryByText(openEach) !== null]).toEqual([null, null, true])
    cleanup(); has('Haemoglobin'); await open(); await press(PAPER)
    expect(within(sheet()).queryByText(openEach)).toBeNull()
    cleanup(); has('Haemoglobin', { details: { age: { value: 18, unit: 'years' } } }); change({ tests: [...atServer.tests, ...others] }); await open(); await press(PAPER)
    expect(within(sheet()).getByRole('checkbox', { name: 'VDRL' })).toBeTruthy()
  })

  it('closes the sheet where the age is corrected while it is open', async () => {
    has('VDRL', { details: { age: { value: 18, unit: 'years' } } }); await open(); await press(PAPER)
    change({ details: { ...atServer.details, age: { value: 17, unit: 'years' } } }); await back()
    expect(await held()).toContain(LEAD)
    expect([screen.queryByRole('dialog'), api.handOverLabResult.mock.calls.length]).toEqual([null, 0])
    nothingToPress()
  })
})

describe('where a result may not leave as a file', () => {
  const PRIVATE = 'On paper only. Hand it to the patient, in private.'
  it.each<[string, () => void, string, string?]>([
    ['the server says so', () => request({}, [ready('work-item-1', { giveOut: { paper: null, file: 'PAPER_ONLY' } })]), 'On paper only.'],
    ['it is talked over in private first', () => request({}, [ready('work-item-1', { privateTalkNeeded: true })]), 'On paper only.'],
    ['the server says something this page doesn’t know', () => request({}, [ready('work-item-1', { giveOut: { paper: null, file: 'SOMETHING_NEW' } })]), 'It can’t be given out now.'],
    ['this page’s own list doesn’t know the test', () => reads(execution({}, 'Haemoglobin'), { ...execution({}, 'Genotype'), id: 'execution-2' }), PRIVATE],
    ['nobody knows the age', () => request({ age: null }), PRIVATE],
    ['it is a child’s', () => request({ age: { value: 11, unit: 'months' } }), 'Under 18: on paper only. Hand it to their parent or guardian, in private.'],
  ])('%s', async (_why, set, words) => {
    device(async () => {})
    set()
    await open()
    expect(screen.getByText(words)).toBeTruthy()
    expect(screen.queryByRole('button', { name: FILE })).toBeNull()
  })

  it('puts a doctor first where the result may be critical: no file, no words that it is ready, and the call', async () => {
    device(async () => {})
    request({}, [ready('work-item-1', { giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } })])
    await open({ walkIn: { ...row, call: { about: 'critical', state: 'needed' } } })
    expect(screen.getByText('Needs a doctor now: on paper, and call the patient. Their number: 0803 123 4567.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: FILE })).toBeNull()
    expect(screen.queryByText('Tell the patient it’s ready')).toBeNull()
    expect(screen.getByText('Critical: call needed.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Call' }).getAttribute('href')).toBe('/provider/laboratory/calls/work-item-1/critical')
  })

  it.each<[string, () => void, Record<string, unknown>]>([
    ['only the value carries the flag', () => reads(execution({ abnormalFlag: 'critical_candidate' })), {}],
    ['only the call says it', () => {}, { walkIn: { ...row, call: { about: 'critical', state: 'needed' } } }],
    ['only the server says it', () => request({}, [ready('work-item-1', { giveOut: { paper: null, file: 'CRITICAL_PAPER_ONLY' } })]), {}],
  ])('does the same where %s', async (_who, set, work) => {
    device(async () => {})
    set()
    await open(work)
    expect(screen.getByText(/^Needs a doctor now: on paper, and call the patient\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: FILE })).toBeNull()
  })

  it('offers no file once the server asked for a private talk', async () => {
    device(async () => {})
    await open(); await forPaper(); refuseOnce(422, 'PRIVATE_TALK_NEEDED'); await confirm(); await press('Cancel', sheet())
    expect(screen.queryByRole('button', { name: FILE })).toBeNull()
    expect(screen.getByText('On paper only. Hand it to the patient, in private.')).toBeTruthy()
  })

  it('asks for no private talk for a file, and closes its sheet where the server does', async () => {
    const share = device(async () => {})
    await open(); await forFile(); refuseOnce(422, 'PRIVATE_TALK_NEEDED'); await confirm(FILE)
    expect([closed(), sent()[0]!.privateTalk, share.mock.calls.length]).toEqual([true, false, 0])
    expect(screen.queryByRole('button', { name: FILE })).toBeNull()
    expect(document.activeElement?.textContent).toBe('On paper only. Hand it to the patient, in private.')
  })

  it('says nothing of pressing again where the answer is lost after the sheet closed', async () => {
    device(async () => {})
    await open(); await forFile()
    let lose = () => {}
    api.handOverLabResult.mockImplementationOnce(async (...asked: Parameters<typeof serve>) => { await serve(...asked); return new Promise((_resolve, reject) => { lose = () => reject(lost()) }) })
    await confirm(FILE)
    change(PAPER_ONLY_NOW); await back()
    await act(async () => { lose() })
    expect([closed(), screen.queryByRole('alert')]).toEqual([true, null])
    expect(said()).toContain(TRY_BEFORE)
  })

  it('puts the focus where it is said, when a sheet closes by itself', async () => {
    device(async () => {})
    await open(); await forFile()
    change(PAPER_ONLY_NOW); await back()
    expect(document.activeElement?.textContent).toBe('On paper only.')
    await forPaper()
    change(HELD); await later(); await back()
    expect([closed(), document.activeElement?.id]).toEqual([true, 'lab-held'])
  })

  it('closes the file’s sheet where that is said while it is open', async () => {
    device(async () => {})
    await open()
    await forFile()
    request({}, [ready('work-item-1', { giveOut: { paper: null, file: 'PAPER_ONLY' } })])
    await back()
    expect(closed()).toBe(true)
    request()
    const read = api.labWalkInRequest.mock.calls.length
    await later(); await back()
    expect(api.labWalkInRequest).toHaveBeenCalledTimes(read + 1)
    // It doesn't come back by itself, and what was ticked neither.
    expect([closed(), screen.getByRole('button', { name: FILE }) !== null]).toEqual([true, true])
    await press(FILE)
    expect(ticked()).toEqual([])
  })
})

describe('telling the patient it’s ready', () => {
  const words = 'Your result from Demo Laboratory is ready. Please come with your slip.'
  const TELL = 'Tell the patient it’s ready'

  it('asks first whether WhatsApp is all right, then shares words alone: no name, no test, no value, no link', async () => {
    const share = device(async () => {})
    await open()
    expect(screen.queryByRole('button', { name: TELL })).toBeNull()
    pick('Yes')
    expect(screen.getByText(`“${words}”`)).toBeTruthy()
    await press(TELL)
    expect(share.mock.calls).toEqual([[{ text: words }]])
    expect(await screen.findByText(/^The share list was opened at \d\d:\d\d\./)).toBeTruthy()
    expect(api.handOverLabResult).not.toHaveBeenCalled()
  })

  it('has them rung instead where it isn’t', async () => {
    device(async () => {})
    await open()
    pick('No')
    expect(screen.getByText(/^Then ring/).textContent).toBe('Then ring 0803 123 4567. Say only that they can come with their slip.')
    expect(screen.queryByRole('button', { name: TELL })).toBeNull()
  })

  it('says so when nothing was picked', async () => {
    device(fails('AbortError'))
    await open()
    pick('Yes')
    await press(TELL)
    expect(await screen.findByText('Nothing was shared. Press Tell the patient it’s ready to try again.')).toBeTruthy()
  })

  it('opens WhatsApp at the number on the request where the device has no share list', async () => {
    await open()
    expect(screen.queryByRole('link', { name: 'Open WhatsApp' })).toBeNull()
    pick('Yes')
    const link = screen.getByRole('link', { name: 'Open WhatsApp' })
    expect(link.getAttribute('href')).toBe(`https://wa.me/2348031234567?text=${encodeURIComponent(words)}`)
    expect(link.getAttribute('rel')).toContain('noreferrer')
    fireEvent.click(link)
    expect(await screen.findByText(/^WhatsApp was opened at \d\d:\d\d\. Press Send there\.$/)).toBeTruthy()
  })
})

describe('what is still to pay', () => {
  const bill = { id: 'bill-1', status: 'unpaid' as const, dueKobo: 350000, refundDueKobo: 0 }

  it('is said beside the result and never holds it', async () => {
    request({}, [ready()], { bill })
    await open()
    expect(screen.getByText('Unpaid: ₦3,500.00.')).toBeTruthy()
    // Not to a role that takes no payment.
    expect(screen.queryByRole('button', { name: 'Take payment' })).toBeNull()
    await forPaper()
    await confirm()
    expect(papers).toHaveLength(1)
  })

  it('can be taken here where the counter takes payment, and the request is read again after', async () => {
    commerceApi.paymentSettings = async () => ({ ok: true, data: settingsOf() })
    commerceApi.bill = async () => ({ ok: true, data: billOf({ id: 'bill-1', source: 'lab', status: 'unpaid', paidKobo: 0, totalKobo: 350000, dueKobo: 350000, payments: [] }) })
    request({}, [ready()], { bill })
    session.facility = fakeFacility([...MAY, 'billing.bill.read', 'billing.payment.record'])
    api.labWorkItems.mockResolvedValue({ items: [item()] })
    renderDept(<Results />, { route: '/provider/laboratory/results/work-item-1' })
    await screen.findByRole('button', { name: 'Take payment' })
    await press('Take payment')
    const drawer = await screen.findByRole('dialog')
    expect(drawer.textContent).toContain('₦3,500')
    change({ bill: { ...bill, status: 'paid', dueKobo: 0 } })
    await press('Close', drawer)
    await waitFor(() => expect(screen.queryByText(/^Unpaid/)).toBeNull())
  })

  it('names the money to give back, and who gives it', async () => {
    request({}, [ready()], { bill: { ...bill, status: 'paid', dueKobo: 0, refundDueKobo: 150000 } })
    await open()
    expect(screen.getByText(/^Money to give back/).closest('p')!.textContent).toBe('Money to give back: ₦1,500.00. It’s given back in Payments, by somebody other than who took it.')
  })
})

describe('what was handed over', () => {
  const of = (overrides: Partial<HandOver> = {}): HandOver => ({ id: 'ho-1', at: '2026-10-09T12:30:00.000Z', recordedAt: '2026-10-09T12:30:00.000Z', typedLater: false, by: 'Demo Scientist', form: 'file', to: 'patient',
    way: 'whatsapp', sentTo: 'number_on_request', testNames: ['Full blood count'], wrongAddress: null, ...overrides })
  const listed = () => within(screen.getByRole('list', { name: 'Handed over' })).getAllByRole('listitem').map(one => one.querySelector('div')!.textContent)

  it('lists the newest first, with both times of one that was typed in later', async () => {
    request({}, [ready()], { handOvers: [of({ id: 'ho-0', form: 'paper', to: 'guardian', way: null, sentTo: null, at: '2026-10-09T12:10:00.000Z', recordedAt: '2026-10-10T08:00:00.000Z', typedLater: true }),
      of({ form: 'paper', to: 'collector', way: null, sentTo: null, by: null }), of({ id: 'ho-2', at: '2026-10-09T13:00:00.000Z', wrongAddress: { at: '2026-10-09T14:00:00.000Z', by: null } })] })
    await open()
    expect(listed()).toEqual(['As a file by WhatsApp, to the number on the request9 Oct 2026, 14:00, by Demo ScientistWent to a wrong number. Written down 9 Oct 2026, 15:00.',
      'On paper, to the person who collects it9 Oct 2026, 13:30', 'On paper, to the adult with the child9 Oct 2026, 13:10, by Demo Scientist. Written down 10 Oct 2026, 09:00'])
    // On paper nothing goes to a number, and one is written down once.
    expect(screen.queryByRole('button', { name: /^Went to a wrong/ })).toBeNull()
  })

  it('stays on the page while nothing can be given out', async () => {
    request({}, [ready('work-item-1', { giveOut: { paper: 'SWAP_OPEN', file: 'SWAP_OPEN' } })], { handOvers: [of()] })
    await show()
    expect(await screen.findByText('Don’t give this out now')).toBeTruthy()
    expect(listed()).toHaveLength(1)
  })

  it('writes down that a file went to a wrong number, with what happened, and once', async () => {
    request({}, [ready()], { handOvers: [of()] })
    api.labHandOverWentWrong.mockImplementation(async () => { change({ handOvers: [of({ wrongAddress: { at: '2026-10-09T14:00:00.000Z', by: 'Demo Scientist' } })] }); return atServer.handOvers![0] })
    await open()
    await press(/^Went to a wrong number/)
    expect(sheet().textContent).toContain('The file can’t be taken back.')
    fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: '  Wrong  ' } })
    await confirm('Save')
    expect([document.activeElement, screen.getByText('Write at least 8 characters.').id]).toEqual([screen.getByLabelText('What happened?'), document.activeElement!.getAttribute('aria-describedby')])
    fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: ' One digit was wrong. ' } })
    api.labHandOverWentWrong.mockRejectedValueOnce(lost())
    await confirm('Save')
    expect(within(sheet()).getByRole('alert').textContent).toContain('We don’t know yet if this was saved. Press the same button again: it can’t be saved twice.')
    await confirm('Save')
    expect(closed()).toBe(true)
    const calls = api.labHandOverWentWrong.mock.calls
    expect(calls.map(call => call.slice(0, 4))).toEqual([[DEMO_LABORATORY_ID, 'lr-1', 'ho-1', 'One digit was wrong.'], [DEMO_LABORATORY_ID, 'lr-1', 'ho-1', 'One digit was wrong.']])
    expect(calls[0]![4]).toBe(calls[1]![4])
    await waitFor(() => expect(listed()[0]).toContain('Went to a wrong number. Written down 9 Oct 2026, 15:00.'))
  })

  it('takes one that a colleague wrote down already as done, and says any other refusal', async () => {
    request({}, [ready()], { handOvers: [of({ way: 'email', sentTo: 'other_address' })] })
    await open()
    await press(/^Went to a wrong address/)
    fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: 'One letter was wrong.' } })
    api.labHandOverWentWrong.mockRejectedValueOnce(refusal(404, 'HAND_OVER_NOT_FOUND'))
    await confirm('Save')
    expect(within(sheet()).getByRole('alert').textContent).toContain('This isn’t on the list any more.')
    api.labHandOverWentWrong.mockRejectedValueOnce(refusal(409, 'ALREADY_RECORDED'))
    await confirm('Save')
    expect(closed()).toBe(true)
  })
})

describe('where it isn’t offered', () => {
  it('gives nothing out until the request is read, says when it can’t be, and reads it again', async () => {
    device(async () => {})
    api.labWalkInRequest.mockRejectedValueOnce(new Error('offline'))
    await show()
    expect(await screen.findByText('Couldn’t load the request')).toBeTruthy()
    for (const name of ['Print', PAPER, FILE]) expect(screen.queryByRole('button', { name }), name).toBeNull()
    await press('Try again')
    expect(await screen.findByRole('button', { name: PAPER })).toBeTruthy()
    expect(api.labWalkInRequest).toHaveBeenLastCalledWith(DEMO_LABORATORY_ID, 'lr-1', expect.anything())
  })

  it.each([
    ['at a facility where the laboratory’s counter isn’t served', {}, { id: REAL_LAB }],
    ['for a hospital’s order, which has its own pages', { walkIn: undefined, patientId: 'a0000000-0000-4000-8000-0000004f9c2e' }, {}],
  ])('%s: it prints as before', async (_where, work, facility) => {
    device(async () => {})
    await show(work, facility)
    expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Give the result' })).toBeNull()
    await press('Print')
    await waitFor(() => expect(papers).toHaveLength(1))
    expect(papers[0]).toContain('Haemoglobin7.1 g/dL12.0-15.5Low')
    expect([api.labWalkInRequest.mock.calls.length, api.handOverLabResult.mock.calls.length]).toEqual([0, 0])
  })

  it('to a role that can’t give results out: nor can it print one that nobody writes down', async () => {
    await show({}, { permissions: MAY.filter(may => may !== 'lab.result.share') })
    expect(screen.getByText('Your role can’t give out results here.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Print/ })).toBeNull()
    expect(api.labWalkInRequest).not.toHaveBeenCalled()
  })

  it.each<[string, string, string]>([
    ['its sample may be someone else’s', 'SWAP_OPEN', 'The sample may be someone else’s.'],
    ['the sex or the age was corrected after it', 'CHECK_AGAIN', 'Sex or age changed. Save, check and release it again.'],
    ['it isn’t for this age', 'NOT_FOR_AGE', 'Not for somebody under 18. Ask the clinical lead.'],
    ['it was ended', 'WORK_ENDED', 'This test was ended.'],
    ['a correction was begun since the page was opened', 'CORRECTION_WAITING', 'A correction is waiting. Check and release it first.'],
    ['the server says something this page doesn’t know', 'SOMETHING_NEW', 'It can’t be given out now.'],
  ])('while %s: nor on paper', async (_what, code, words) => {
    device(async () => {})
    request({}, [ready('work-item-1', { giveOut: { paper: code, file: code } })])
    await show()
    expect((await screen.findByText('Don’t give this out now')).closest('[data-intent]')!.textContent).toContain(words)
    for (const name of ['Print', PAPER, FILE, /it’s ready/]) expect(screen.queryByRole('button', { name }), String(name)).toBeNull()
  })

  it('while the server says nothing of giving it out, or the test isn’t on the request', async () => {
    request({}, [ready('work-item-1', { giveOut: null })])
    await show()
    expect((await screen.findByText('Don’t give this out now')).closest('[data-intent]')!.textContent).toContain('It can’t be given out now.')
    request({}, [ready('work-item-9')])
    await back()
    expect(screen.getByText('Don’t give this out now').closest('[data-intent]')!.textContent).toContain('It can’t be given out now.')
    expect(screen.queryByRole('button', { name: PAPER })).toBeNull()
  })

  it.each<[string, Parameters<typeof walkInRow>[0], string]>([
    ['its sample may be someone else’s', { swap: 'asked' }, 'The sample may be someone else’s.'],
    ['the sex or the age was corrected after it', { checkAgain: true }, 'Sex or age changed. Save, check and release it again.'],
    ['it isn’t for this age', { notForAge: true }, 'Not for somebody under 18. Ask the clinical lead.'],
    ['it was ended', { ended: {} }, 'This test was ended.'],
  ])('says already from the list that %s, while the request is still read', async (_what, held, words) => {
    api.labWalkInRequest.mockReturnValue(new Promise(() => {}))
    await show({ walkIn: walkInRow({ age: { value: 34, unit: 'years' }, ...held }) })
    expect(screen.getByText('Don’t give this out now').closest('[data-intent]')!.textContent).toContain(words)
  })

  it('leads to whose sample it is, as the request says it stands', async () => {
    const held = [ready('work-item-1', { giveOut: { paper: 'SWAP_OPEN', file: 'SWAP_OPEN' } })], may = { permissions: [...MAY, 'lab.walk-in.create'] }
    request({}, held, { swap: 'named' })
    await show({}, may)
    const link = await screen.findByRole('link', { name: 'Whose sample is it?' })
    expect([link.getAttribute('href'), link.closest('[data-intent]')!.textContent]).toEqual(['/provider/laboratory/requests/lr-1/whose-sample', expect.stringContaining('The sample may be someone else’s.')])
    // Settled by now, though the list was read before.
    cleanup(); request({}, [ready('work-item-1', { giveOut: { paper: 'CHECK_AGAIN', file: 'CHECK_AGAIN' } })])
    await show({ walkIn: walkInRow({ age: { value: 34, unit: 'years' }, swap: 'named' }) }, may)
    expect(await screen.findByText(/Save, check and release it again/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Whose sample is it?' })).toBeNull()
  })

  it('says how many results a search found', async () => {
    session.facility = fakeFacility(MAY)
    api.labWorkItems.mockResolvedValue({ items: [item({ resultStatuses: ['released'] }), item({ id: 'work-item-2', testName: 'Urinalysis', resultStatuses: ['released'] })] })
    renderDept(<Results />, { route: '/provider/laboratory/results' })
    await screen.findByText('Urinalysis')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search results' }), { target: { value: 'urin' } })
    expect(await screen.findByText('1 result', { selector: '[role=status]' })).toBeTruthy()
  })

  it('lists no test that was cancelled', async () => {
    session.facility = fakeFacility(MAY)
    api.labWorkItems.mockResolvedValue({ items: [item({ id: 'work-item-2', testName: 'Urinalysis', accessionId: null, walkIn: walkInRow({ ended: {} }) }), item({ resultStatuses: ['released'] })] })
    renderDept(<Results />, { route: '/provider/laboratory/results' })
    expect(await screen.findByText('Full blood count')).toBeTruthy()
    expect(screen.queryByText('Urinalysis')).toBeNull()
  })

  it('while a correction waits to be checked, said once', async () => {
    device(async () => {})
    const waiting = execution()
    reads({ ...waiting, result: { ...waiting.result!, currentVersion: 3, revisions: [revision(), revision({ version: 3, releaseStatus: 'not_released', verificationStatus: 'unverified', releasedAt: null })] } } as LabExecution)
    request({}, [ready('work-item-1', { giveOut: { paper: 'CORRECTION_WAITING', file: 'CORRECTION_WAITING' } })])
    await show()
    expect(await screen.findByText('A correction is waiting to be checked')).toBeTruthy()
    await act(async () => {})
    expect(screen.queryByText('Don’t give this out now')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Give the result' })).toBeNull()
  })
})

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { HidApiError } from '@hid/http'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabOrderReleasedResults, LabResult } from '../../../staff/api'
import type { Chart } from '../../../ehr-blue/clinical/parts/chart'
import { ReleasedResults } from '../../../ehr-blue/clinical/consult/orders/Results'
import {
  DISCUSSED_PERMISSION, WITHDRAWAL_REASONS, discussedProblem, readDiscussionAnswer, readDiscussionList, reasonLength, reasonWords,
} from '../../../ehr-blue/clinical/consult/orders/discussed'
import { FACILITY_ID, FACILITY_NAME, PATIENT_ID, activePatient } from './harness'

/**
 * "Discussed with the patient" under a consultation's released lab results (owner Q24), over hid-system #466's lab-api
 * routes (the calls are faked here; consult-discussed-api.test.ts covers the requests). Everything is fictional.
 */

const api = vi.hoisted(() => ({ labReleasedResultsForOrder: vi.fn() }))
vi.mock('../../../staff/api', () => ({ staffApi: api }))

const calls = vi.hoisted(() => ({ list: vi.fn(), mark: vi.fn(), withdraw: vi.fn() }))
vi.mock('../../../ehr-blue/clinical/consult/orders/discussedApi', () => ({ discussedApi: calls }))

const LAB = 'c0000000-0000-4000-8000-000000000009'
const MARK = 'Mark as discussed with the patient'
const ON_DATE = /^Marked as discussed with the patient on 4 Nov 2026$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function result(overrides: Record<string, unknown> = {}): LabResult {
  return {
    id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: 1, currentReleasedVersion: 1,
    revisions: [{ version: 1, resultType: 'text', numericValue: null, textValue: 'Non-reactive', unit: null, referenceRange: null, abnormalFlag: 'normal',
      entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-11-03T09:00:00.000Z',
      releasedAt: '2026-11-03T10:00:00.000Z', correctionReason: null }],
    ...overrides,
  } as LabResult
}

function released(results: LabResult[]): LabOrderReleasedResults {
  return { workItemId: 'work-item-1', sourceEhrOrderId: LAB, sourceEhrOrderVersion: 1, patientId: PATIENT_ID, acceptedAt: '2026-11-03T08:00:00.000Z',
    test: { codeSystem: 'LOINC', code: '00000-0', name: 'Sample screening test' }, results }
}

/** A result corrected once: version 2 is the one released now, the one the clinician sees. */
const CORRECTED = {
  currentVersion: 2, currentReleasedVersion: 2,
  revisions: [1, 2].map(version => ({ version, resultType: 'text', numericValue: null, textValue: version === 1 ? 'Indeterminate' : 'Non-reactive',
    unit: null, referenceRange: null, abnormalFlag: 'normal', entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released',
    enteredAt: '2026-11-03T09:00:00.000Z', releasedAt: '2026-11-03T10:00:00.000Z', correctionReason: version === 2 ? 'Repeat test' : null })),
}

/** One row of lab-api's list, as hid-system #466 answers it. */
function row(overrides: Record<string, unknown> = {}) {
  return { resultId: 'result-1', resultVersion: 1, test: { codeSystem: 'LOINC', code: '00000-0', name: 'Sample screening test' },
    releasedAt: '2026-11-03T10:00:00.000Z', gate: { sensitive: true, critical: false }, finishedVisit: true, discussion: null,
    visibleToPatient: false, ...overrides }
}
const DISCUSSION = { state: 'discussed', eventNo: 1, at: '2026-11-04T09:30:00.000Z', actorKind: 'staff', byMembershipId: 'membership-1', bySystem: null,
  reasonCode: null }
/** A withdrawal the owner-signed undo wrote (0188): no member, and its own words, which name a migration. */
const UNDONE = { state: 'withdrawn', eventNo: 2, at: '2026-11-04T09:30:00.000Z', actorKind: 'system', byMembershipId: null,
  bySystem: 'Withdrawn by the owner-signed undo of 0188', reasonCode: 'other' }
const DISCUSSED = { discussion: DISCUSSION, visibleToPatient: true }
const WITHDRAWN = { ...DISCUSSION, state: 'withdrawn', eventNo: 2, reasonCode: 'marked_in_error' }
const list = (...rows: unknown[]) => readDiscussionList({ results: rows, nextCursor: null })
const marked = (resultVersion = 1) => readDiscussionAnswer({ resultId: 'result-1', resultVersion, state: 'discussed', eventNo: 1,
  discussedAt: '2026-11-04T09:30:00.000Z', visibleToPatient: true, replayed: false })
const markedAs = (fields: Record<string, unknown>) => readDiscussionAnswer({ resultId: 'result-1', resultVersion: 1, state: 'discussed', eventNo: 1,
  discussedAt: '2026-11-04T09:30:00.000Z', visibleToPatient: false, replayed: false, ...fields })
const withdrawn = (resultVersion = 1) => readDiscussionAnswer({ resultId: 'result-1', resultVersion, state: 'withdrawn', eventNo: 2,
  withdrawnAt: '2026-11-04T11:00:00.000Z', visibleToPatient: false, replayed: false })

function chart(overrides: Partial<Chart> = {}, permissions: readonly string[] = [DISCUSSED_PERMISSION]): Chart {
  return {
    facilityId: FACILITY_ID, facilityName: FACILITY_NAME, patient: activePatient() as never, patientId: PATIENT_ID, facts: {} as never,
    purpose: 'direct-care', canWrite: true, writeNotice: null,
    can: (...wanted: string[]) => wanted.every(permission => permissions.includes(permission)),
    verify: vi.fn(async () => {}), passOn: vi.fn(() => ''), checked: vi.fn(async () => {}), endAccess: vi.fn(), period: { patient: null },
    ...overrides,
  }
}

async function show(results: LabResult[], rows: ReturnType<typeof list> | null, given: Chart | null = chart(), request: 'cancelled' | 'entered_in_error' | null = null) {
  api.labReleasedResultsForOrder.mockResolvedValue(released(results))
  calls.list.mockResolvedValue(rows)
  const onRefresh = vi.fn()
  const view = render(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={0} onRefresh={onRefresh} chart={given ?? undefined} request={request} />)
  await screen.findAllByText('Version 1')
  // The held results' read settles.
  await act(async () => {})
  return { onRefresh, view }
}

/** The same on the page as it is: reading again reads both, and what Lab holds is what it answers by then. */
async function open(results: LabResult[], rows: ReturnType<typeof list>) {
  api.labReleasedResultsForOrder.mockResolvedValue(released(results))
  calls.list.mockResolvedValue(rows)
  function Page() {
    const [revision, setRevision] = useState(0)
    return <ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={revision} onRefresh={() => setRevision(count => count + 1)} chart={chart()} />
  }
  render(<Page />)
  await screen.findAllByText('Version 1')
  await act(async () => {})
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function openWithdraw(code: string, reason: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
  fireEvent.change(screen.getByLabelText('Why are you withdrawing the mark?'), { target: { value: code } })
  fireEvent.change(screen.getByLabelText('Reason for withdrawing the mark'), { target: { value: reason } })
  fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
}

beforeEach(() => {
  vi.clearAllMocks()
})

/** Every sentence on the page, dialogs included, about the patient's chat. */
const aboutChat = () => [...document.querySelectorAll('p, [role="alertdialog"] > div:not(:has(p))')].map(node => node.textContent ?? '').filter(words => /chat/i.test(words))
const pressMark = () => { fireEvent.click(screen.getByRole('button', { name: MARK })); return screen.getByRole('alertdialog') }
const confirmMark = async (answer: ReturnType<typeof marked>) => {
  calls.mark.mockResolvedValue(answer)
  await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: MARK })) })
}

const NOT_KNOWN_HERE = 'The patient\'s chat may use this result. It can\'t be checked here, because another facility ordered the test.'
/** What the list can say of a result's consultation. */
const FINISHED = [['finished', true], ['not finished', false], ['not known here', null]] as const
const NOT_USED = 'The patient\'s chat doesn\'t use this result. It uses results only from finished consultations, never from cancelled, imported or wrong-patient ones.'
const NEWER = 'This result has a newer version. Refresh the released results.'
const READING = 'Reading whether this result was discussed with the patient…'
const PATIENT_NAME = activePatient().lookup.patient.fullName!
const LIST_FAILED = 'Which results were discussed with the patient could not be read. Refresh the released results to try again.'

describe('the shapes of hid-system #466', () => {
  it('reads the list’s rows, leaving out a malformed one, and nothing from another shape', () => {
    const read = list(row(), row({ resultId: 'result-2', discussion: { ...DISCUSSION, state: 'withdrawn', reasonCode: 'wrong_patient' } }),
      row({ resultId: 'result-3', gate: null }), row({ resultId: 'result-4', resultVersion: 0 }), row({ resultId: 'result-5', discussion: { state: 'maybe' } }),
      row({ resultId: 'result-6', discussion: { ...DISCUSSION, actorKind: 'other' } }), row({ resultId: 'result-7', discussion: { ...DISCUSSION, byMembershipId: null } }),
      row({ resultId: 'result-8', discussion: { ...UNDONE, state: 'discussed' } }), row({ resultId: 'result-9', discussion: UNDONE }))
    expect([...read!.results.keys()]).toEqual(['result-1', 'result-2', 'result-9'])
    expect(read!.results.get('result-2')!.discussion).toEqual({ state: 'withdrawn', eventNo: 1, at: DISCUSSION.at, actorKind: 'staff',
      byMembershipId: 'membership-1', reasonCode: 'wrong_patient' })
    expect(read!.results.get('result-9')!.discussion).toEqual({ state: 'withdrawn', eventNo: 2, at: UNDONE.at, actorKind: 'system',
      byMembershipId: null, reasonCode: 'other' })
    expect(read!.nextCursor).toBeNull()
    expect(readDiscussionList({ results: [], nextCursor: 'cursor-1' })).toEqual({ results: new Map(), nextCursor: 'cursor-1' })
    expect(readDiscussionList({ items: [] })).toBeNull()
    expect(readDiscussionList(null)).toBeNull()
    expect(marked()).toMatchObject({ state: 'discussed', at: '2026-11-04T09:30:00.000Z', visibleToPatient: true })
    expect(withdrawn()).toMatchObject({ state: 'withdrawn', at: '2026-11-04T11:00:00.000Z', visibleToPatient: false })
    expect(readDiscussionAnswer({ resultId: 'result-1', resultVersion: 1, state: 'discussed', eventNo: 1, visibleToPatient: true })).toBeNull()
  })

  it('reads a result of a test another facility ordered, where the laboratory can’t know the consultation or what the chat uses', () => {
    const read = list(row({ finishedVisit: null }), row({ resultId: 'result-2', finishedVisit: null, discussion: DISCUSSION, visibleToPatient: null }),
      row({ resultId: 'result-3', finishedVisit: 'unknown' }), row({ resultId: 'result-4', visibleToPatient: undefined }))
    expect([...read!.results.values()].map(({ resultId, finishedVisit, visibleToPatient }) => [resultId, finishedVisit, visibleToPatient]))
      .toEqual([['result-1', null, false], ['result-2', null, null]])
    expect(readDiscussionAnswer({ resultId: 'result-1', resultVersion: 1, state: 'discussed', eventNo: 1, discussedAt: DISCUSSION.at, visibleToPatient: null }))
      .toMatchObject({ state: 'discussed', visibleToPatient: null })
  })

  it('counts a reason as the server does: the trimmed text, an emoji as one character', () => {
    expect(reasonLength('  Mistake ')).toBe(7)
    expect(reasonLength('\u{1F642}'.repeat(8))).toBe(8)
  })

  it('says each withdrawal reason code in plain words, never the code', () => {
    expect(WITHDRAWAL_REASONS.map(reason => reason.code)).toEqual(['marked_in_error', 'not_yet_discussed', 'wrong_patient', 'other'])
    expect(reasonWords('marked_in_error')).toBe('Marked by mistake')
    expect(reasonWords('not_yet_discussed')).toBe('Not discussed with the patient yet')
    expect(reasonWords('wrong_patient')).toBe('Marked for the wrong patient')
    expect(reasonWords('other')).toBe('Another reason')
    expect(reasonWords('something_new')).toBe('Another reason')
    for (const reason of WITHDRAWAL_REASONS) expect(reason.words).not.toContain('_')
  })

  it('says a refusal in plain words: 403, 409 for a stale version, and the rest', () => {
    const refused = (status: number, code: string) => discussedProblem(new HidApiError(status, code, { code }), 'Fallback.')
    expect(refused(403, 'PERMISSION_DENIED')).toBe('Your account cannot mark results as discussed with the patient here.')
    expect(refused(403, 'PATIENT_ACCESS_DENIED')).toBe('Your access to this patient does not let you change this. Open the patient again, or ask for write access.')
    expect(refused(409, 'RESULT_VERSION_CHANGED')).toBe('This result has a newer version. Refresh the results and check it before you try again.')
    expect(refused(409, 'RESULT_NOT_RELEASED')).toBe('This version of the result is not released. Refresh the results.')
    expect(refused(409, 'RESULT_ENTERED_IN_ERROR')).toBe('The laboratory withdrew this result. Do not use it. Refresh the results to see what to tell the patient.')
    expect(refused(409, 'RESULT_NOT_DISCUSSED')).toBe('This result is no longer marked as discussed. Refresh the results.')
    expect(refused(409, 'RESULT_DISCUSSION_CHANGED')).toBe('The mark on this result was changed since this page was read. Refresh the results.')
    expect(refused(409, 'IDEMPOTENCY_KEY_REUSED')).toBe('This could not be saved because the result changed. Refresh the results and try again.')
    expect(refused(404, 'RESULT_NOT_FOUND')).toBe('This result could not be found. Refresh the results.')
    expect(refused(503, 'LAB_SERVICE_UNAVAILABLE')).toBe('Fallback.')
    expect(refused(400, 'RESULT_DISCUSSION_INVALID')).toBe('Fallback.')
    expect(discussedProblem(new Error('network down'), 'Fallback.')).toBe('Fallback.')
  })
})

describe('Discussed with the patient', () => {
  it('reads the patient’s held results for this facility, and shows nothing when the routes are not served', async () => {
    await show([result()], null)
    expect(calls.list).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID)
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    expect(document.body.textContent).not.toContain('Discussed')
  })

  it.each([
    ['refused', new HidApiError(503, 'LAB_SERVICE_UNAVAILABLE', { code: 'LAB_SERVICE_UNAVAILABLE' })],
    ['not that shape', new Error('The list could not be read.')],
  ])('says so when the list can’t be read (%s), and keeps the results shown', async (_, failure) => {
    api.labReleasedResultsForOrder.mockResolvedValue(released([result()]))
    calls.list.mockRejectedValue(failure)
    const view = render(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={0} onRefresh={vi.fn()} chart={chart()} />)
    await screen.findAllByText('Version 1')
    expect((await screen.findByRole('alert')).textContent).toBe(LIST_FAILED)
    expect(document.body.textContent).not.toContain('LAB_SERVICE_UNAVAILABLE')
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    // Read again with the results, as it says: the button is then there, and the message gone.
    calls.list.mockResolvedValue(list(row()))
    view.rerender(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={1} onRefresh={vi.fn()} chart={chart()} />)
    expect(await screen.findByRole('button', { name: MARK })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says nothing of the list where there is no result to mark', async () => {
    api.labReleasedResultsForOrder.mockResolvedValue(released([]))
    calls.list.mockRejectedValue(new Error('network down'))
    render(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={0} onRefresh={vi.fn()} chart={chart()} />)
    await screen.findByText('No result released yet.')
    await act(async () => {})
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('is offered on held results only: sensitive or critical, and not seen by the patient', async () => {
    await show([
      result({ id: 'result-1' }), result({ id: 'result-2' }), result({ id: 'result-3' }), result({ id: 'result-4' }),
      result({ id: 'result-5', status: 'entered_in_error' }), result({ id: 'result-6' }),
    ], list(
      row({ resultId: 'result-1' }),
      row({ resultId: 'result-2', gate: { sensitive: false, critical: true } }),
      // Gated, but the patient sees it (an older mark on this version, its visit finished): nothing to do.
      row({ resultId: 'result-3', visibleToPatient: true }),
      row({ resultId: 'result-4', gate: { sensitive: false, critical: false } }),
      row({ resultId: 'result-5' }),
      // result-6 is not in the list: not gated.
    ))
    const buttons = screen.getAllByRole('button', { name: MARK })
    expect(buttons).toHaveLength(2)
    const describedBy = (button: HTMLElement) => document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent
    expect(buttons.map(describedBy)).toEqual(['Result 1', 'Result 2'])
  })

  it.each([
    ['without lab.result.discuss', chart({}, ['ehr.lab-request.write'])],
    ['without write access', chart({ canWrite: false })],
    ['under emergency access', chart({ purpose: 'emergency' })],
    ['under emergency (read-only) access', chart({ purpose: 'emergency', canWrite: false })],
    ['without a chart', null],
  ])('is not offered, and the list is not read, %s', async (_, given) => {
    await show([result()], list(row(), row({ resultId: 'result-2', ...DISCUSSED })), given)
    expect(calls.list).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    expect(document.body.textContent).not.toContain('Discussed')
  })

  it('offers nothing while the version shown is not the one the server holds, or none is released', async () => {
    await show([result({ id: 'result-1', ...CORRECTED }), result({ id: 'result-2', currentReleasedVersion: null })],
      list(row({ resultId: 'result-1', resultVersion: 1 }), row({ resultId: 'result-2' })))
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    expect(document.body.textContent).not.toContain(NEWER)
  })

  it.each([['marked', DISCUSSED], ['not marked', {}]])('says so where the server holds a newer version than the page shows (%s)', async (_, fields) => {
    await show([result(), result({ id: 'result-2' })], list(row({ resultVersion: 2, ...fields }), row({ resultId: 'result-2' })))
    expect(screen.getAllByText(NEWER)).toHaveLength(1)
    // Nothing of its mark, which is on another value than the one shown; the other result keeps its button.
    expect(screen.queryByText(ON_DATE)).toBeNull()
    expect(screen.getAllByRole('button', { name: MARK })).toHaveLength(1)
  })

  it('says that the marks are being read beside each released result, and nothing of it to a member who can’t mark', async () => {
    const read = deferred<ReturnType<typeof list>>()
    api.labReleasedResultsForOrder.mockResolvedValue(released([result(), result({ id: 'result-2', status: 'entered_in_error' })]))
    calls.list.mockReturnValue(read.promise)
    const view = render(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={0} onRefresh={vi.fn()} chart={chart()} />)
    await screen.findAllByText('Version 1')
    expect(screen.getAllByText(READING)).toHaveLength(1)
    await act(async () => { read.resolve(list(row())) })
    expect(screen.queryByText(READING)).toBeNull()
    expect(screen.getByRole('button', { name: MARK })).toBeTruthy()
    view.unmount()
    calls.list.mockReturnValue(deferred().promise)
    render(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={0} onRefresh={vi.fn()} chart={chart({}, [])} />)
    await screen.findAllByText('Version 1')
    expect(screen.queryByText(READING)).toBeNull()
  })

  it('names the test and the patient in the question before a mark', async () => {
    await show([result()], list(row()))
    const dialog = pressMark()
    expect(within(dialog).getByText((_, node) => node?.tagName === 'P' && node.textContent === `Sample screening test for ${PATIENT_NAME}`)).toBeTruthy()
    // Heard with the question, as its description.
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toContain(`for ${PATIENT_NAME}`)
  })

  it('marks after a confirm with the version shown and an Idempotency-Key, keeping focus on the busy button', async () => {
    const given = chart()
    await show([result(CORRECTED)], list(row({ resultVersion: 2 })), given)
    const answer = deferred<unknown>()
    calls.mark.mockReturnValue(answer.promise)
    const button = screen.getByRole('button', { name: MARK })
    button.focus()
    fireEvent.click(button)
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('Mark this only after you have told the patient the result and what it means. The patient\'s chat can then use this result.')).toBeTruthy()
    expect(calls.mark).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: MARK }))
    await waitFor(() => expect(calls.mark).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, 'result-1', 2, expect.stringMatching(UUID)))
    expect(given.verify).toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect((button as HTMLButtonElement).disabled).toBe(false)
    await act(async () => { answer.resolve(marked(2)) })
    expect(await screen.findByText(ON_DATE)).toBeTruthy()
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    const withdraw = screen.getByRole('button', { name: 'Withdraw the mark' })
    expect(document.activeElement).toBe(withdraw)
    // A screen reader hears at the button that the mark was saved, after the result's heading.
    expect((withdraw.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent))
      .toEqual(['Result 1', 'Marked as discussed with the patient on 4 Nov 2026'])
  })

  it('says, before a mark on a consultation that isn’t finished, that the chat uses results from finished ones only', async () => {
    await show([result()], list(row({ finishedVisit: false })))
    fireEvent.click(screen.getByRole('button', { name: MARK }))
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('Mark this only after you have told the patient the result and what it means. The patient\'s chat can use this result only if its consultation is finished. It never uses results from cancelled, imported or wrong-patient ones.')).toBeTruthy()
    expect(within(dialog).queryByText(/can then use this result/)).toBeNull()
  })

  it('a test another facility ordered: promises nothing before the mark, and after it says that the chat’s use can’t be checked here', async () => {
    await show([result()], list(row({ finishedVisit: null })))
    calls.mark.mockResolvedValue(readDiscussionAnswer({ resultId: 'result-1', resultVersion: 1, state: 'discussed', eventNo: 1, discussedAt: DISCUSSION.at, visibleToPatient: null }))
    fireEvent.click(screen.getByRole('button', { name: MARK }))
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('Mark this only after you have told the patient the result and what it means. The patient\'s chat may then use this result.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: MARK }))
    expect(await screen.findByText(ON_DATE)).toBeTruthy()
    expect(screen.getByText(NOT_KNOWN_HERE)).toBeTruthy()
    expect(screen.queryByText(/chat doesn't use this result/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Withdraw the mark' })).toBeTruthy()
  })

  it.each([
    ['nothing is known here', { finishedVisit: null, visibleToPatient: null }, true],
    ['the chat uses it', { finishedVisit: null, visibleToPatient: true }, false],
  ])('a marked result never says the chat doesn’t use it where %s', async (_what, known, said) => {
    await show([result()], list(row({ discussion: DISCUSSION, ...known })))
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(screen.queryByText(/chat doesn't use this result/)).toBeNull()
    expect(screen.queryAllByText(NOT_KNOWN_HERE)).toHaveLength(said ? 1 : 0)
  })

  it('a withdrawn mark on such a result says so, and offers the mark again', async () => {
    await show([result()], list(row({ finishedVisit: null, visibleToPatient: false, discussion: { ...DISCUSSION, state: 'withdrawn', reasonCode: 'marked_in_error' } })))
    expect(screen.getByText('Mark withdrawn on 4 Nov 2026: marked by mistake.')).toBeTruthy()
    expect(screen.queryByText(NOT_KNOWN_HERE)).toBeNull()
    expect(screen.getByRole('button', { name: MARK })).toBeTruthy()
  })

  describe('a corrected result, an earlier version of which was held back', () => {
    const EARLIER_HELD = 'An earlier version of this result was sensitive or critical, and the patient may already know it. Mark this one only after you have discussed the correction.'
    const corrected = (overrides: Record<string, unknown> = {}) => row({ resultVersion: 2, gate: { sensitive: false, critical: false, earlierVersion: true }, ...overrides })

    it('is offered though this version is ordinary, says why above the button, and calls it neither sensitive nor critical', async () => {
      await show([result(CORRECTED)], list(corrected()))
      const button = screen.getByRole('button', { name: MARK })
      expect(screen.getByText(EARLIER_HELD).compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      // A screen reader hears it at the button, after the result's heading.
      const describedBy = (button.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent)
      expect(describedBy).toEqual(['Result 1', EARLIER_HELD])
      expect(document.body.textContent!.replace(EARLIER_HELD, '')).not.toMatch(/sensitive|critical/i)
    })

    it('can be marked and withdrawn: the sentence stands until it is marked, and again once the mark is withdrawn', async () => {
      await open([result(CORRECTED)], list(corrected()))
      calls.mark.mockResolvedValue(marked(2))
      fireEvent.click(screen.getByRole('button', { name: MARK }))
      const dialog = screen.getByRole('alertdialog')
      // With the sentence before every mark, not in its place.
      expect(within(dialog).getByText('Mark this only after you have told the patient the result and what it means. The patient\'s chat can then use this result.')).toBeTruthy()
      expect(screen.getByText(EARLIER_HELD)).toBeTruthy()
      fireEvent.click(within(dialog).getByRole('button', { name: MARK }))
      expect(await screen.findByText(ON_DATE)).toBeTruthy()
      expect(calls.mark).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, 'result-1', 2, expect.stringMatching(UUID))
      expect(screen.queryByText(EARLIER_HELD)).toBeNull()

      calls.withdraw.mockResolvedValue(withdrawn(2))
      calls.list.mockResolvedValue(list(corrected({ discussion: WITHDRAWN })))
      openWithdraw('marked_in_error', 'Marked by mistake')
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Withdraw the mark' }))
      expect(await screen.findByRole('button', { name: MARK })).toBeTruthy()
      expect(screen.getByText(EARLIER_HELD)).toBeTruthy()
    })

    it('says it beside a sensitive or critical version too, and says nothing of it once marked or where none was held back', async () => {
      await show([result({ id: 'result-1', ...CORRECTED }), result({ id: 'result-2', ...CORRECTED }), result({ id: 'result-3' })], list(
        corrected({ resultId: 'result-1', gate: { sensitive: true, critical: false, earlierVersion: true } }),
        corrected({ resultId: 'result-2', ...DISCUSSED }),
        row({ resultId: 'result-3', gate: { sensitive: true, critical: false, earlierVersion: false } }),
      ))
      expect(screen.getAllByText(EARLIER_HELD)).toHaveLength(1)
      expect(screen.getAllByRole('button', { name: MARK })).toHaveLength(2)
    })

    it('reads a list from before the field as none held back, and leaves out a row where it is malformed', () => {
      const read = list(row(), corrected({ resultId: 'result-2' }), corrected({ resultId: 'result-3', gate: { sensitive: false, critical: false, earlierVersion: 'yes' } }))
      expect([...read!.results.values()].map(({ resultId, gate }) => [resultId, gate.earlierVersion])).toEqual([['result-1', false], ['result-2', true]])
    })
  })

  it('sends a new Idempotency-Key for each mark asked for', async () => {
    await show([result()], list(row()))
    calls.mark.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'RESULT_DISCUSSION_CHANGED' }))
    for (let attempt = 0; attempt < 2; attempt += 1) {
      fireEvent.click(screen.getByRole('button', { name: MARK }))
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: MARK }))
      await waitFor(() => expect(calls.mark).toHaveBeenCalledTimes(attempt + 1))
      await screen.findByRole('alert')
    }
    expect(calls.mark.mock.calls[0]![4]).not.toBe(calls.mark.mock.calls[1]![4])
  })

  it('says a discussed result’s date, and that the chat doesn’t use one whose consultation isn’t finished', async () => {
    await show([result({ id: 'result-1' }), result({ id: 'result-2' })], list(
      row({ resultId: 'result-1', ...DISCUSSED }),
      row({ resultId: 'result-2', discussion: DISCUSSION, finishedVisit: false, visibleToPatient: false }),
    ))
    expect(screen.getAllByText(ON_DATE)).toHaveLength(2)
    expect(screen.getAllByText('The patient\'s chat doesn\'t use this result. It uses results only from finished consultations, never from cancelled, imported or wrong-patient ones.')).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Withdraw the mark' })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
  })

  it.each([['finished', true], ['not known here', null]] as const)(
    'says that the chat doesn’t use a result once the answer to its mark says so, where the list read before it had the consultation as %s', async (_, finishedVisit) => {
      await show([result()], list(row({ finishedVisit })))
      pressMark()
      await confirmMark(markedAs({}))
      expect(screen.getByText(ON_DATE)).toBeTruthy()
      expect(aboutChat()).toEqual([NOT_USED])
    })

  it.each(FINISHED)('says it of a marked result the chat doesn’t use, whatever the list says of its consultation (%s)', async (_, finishedVisit) => {
    await show([result()], list(row({ discussion: DISCUSSION, finishedVisit, visibleToPatient: false })))
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(aboutChat()).toEqual([NOT_USED])
  })

  it.each(WITHDRAWAL_REASONS.map(reason => [reason.code, reason.words] as const))(
    'says a withdrawn mark’s reason %s in plain words, and offers the mark again', async (code, words) => {
      await show([result()], list(row({ discussion: { ...DISCUSSION, state: 'withdrawn', reasonCode: code } })))
      expect(screen.getByText(`Mark withdrawn on 4 Nov 2026: ${words.toLowerCase()}.`)).toBeTruthy()
      expect(document.body.textContent).not.toMatch(new RegExp(`\\b${code}\\b`))
      expect(screen.getByRole('button', { name: MARK })).toBeTruthy()
    })

  it('says Health ID withdrew a mark the undo withdrew, never the server\'s own words, and offers the mark again', async () => {
    await show([result()], list(row({ discussion: UNDONE })))
    expect(screen.getByText('Mark withdrawn on 4 Nov 2026 by Health ID, not by a clinician. Mark it again only if it was discussed with the patient.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/0188|undo/i)
    expect(screen.getByRole('button', { name: MARK })).toBeTruthy()
  })

  it('does nothing when the confirm is cancelled', async () => {
    await show([result()], list(row()))
    fireEvent.click(screen.getByRole('button', { name: MARK }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(calls.mark).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: MARK })).toBeTruthy()
  })

  it.each([
    [new HidApiError(403, 'Forbidden', { code: 'PERMISSION_DENIED' }), 'Your account cannot mark results as discussed with the patient here.'],
    [new HidApiError(409, 'Conflict', { code: 'RESULT_VERSION_CHANGED' }), 'This result has a newer version. Refresh the results and check it before you try again.'],
    [new HidApiError(400, 'Bad request', { code: 'RESULT_DISCUSSION_INVALID' }), 'The result could not be marked as discussed. Try again.'],
  ])('says a refused mark in plain words and keeps the button, with focus (%s)', async (refusal, words) => {
    await show([result()], list(row()))
    calls.mark.mockRejectedValue(refusal)
    const button = screen.getByRole('button', { name: MARK })
    button.focus()
    fireEvent.click(button)
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: MARK }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(words)
    expect(screen.getByRole('button', { name: MARK })).toBe(button)
    expect(document.activeElement).toBe(button)
    expect(button.getAttribute('aria-busy')).toBeNull()
  })

  it('reads the held results again with every read of the results', async () => {
    const { view } = await show([result()], list(row()))
    view.rerender(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={1} onRefresh={vi.fn()} chart={chart()} />)
    await waitFor(() => expect(calls.list).toHaveBeenCalledTimes(2))
  })

  it('withdraws only with a reason code and a reason of at least 8 characters, after a confirm', async () => {
    await open([result(CORRECTED)], list(row({ resultVersion: 2, ...DISCUSSED })))
    const answer = deferred<unknown>()
    calls.withdraw.mockReturnValue(answer.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
    const code = screen.getByLabelText('Why are you withdrawing the mark?') as HTMLSelectElement
    expect(document.activeElement).toBe(code)
    expect(Array.from(code.options).map(option => option.textContent)).toEqual(['Choose a reason', 'Marked by mistake',
      'Not discussed with the patient yet', 'Marked for the wrong patient', 'Another reason'])
    const reason = screen.getByLabelText('Reason for withdrawing the mark')
    const submit = screen.getByRole('button', { name: 'Withdraw the mark' })
    fireEvent.change(reason, { target: { value: 'Marked on the wrong result' } })
    fireEvent.click(submit)
    expect(screen.getByText('Choose why you are withdrawing the mark.')).toBeTruthy()
    expect(document.activeElement).toBe(code)
    fireEvent.change(code, { target: { value: 'marked_in_error' } })
    fireEvent.change(reason, { target: { value: ' Mistake ' } })
    fireEvent.click(submit)
    expect(screen.getByText('Give a reason of at least 8 characters.')).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(reason)
    fireEvent.change(reason, { target: { value: '  Marked on the wrong result  ' } })
    submit.focus()
    fireEvent.click(submit)
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('Without the mark, the patient\'s chat doesn\'t use this result.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw the mark' }))
    await waitFor(() => expect(calls.withdraw).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, 'result-1', 2, 'marked_in_error',
      'Marked on the wrong result', expect.stringMatching(UUID)))
    expect(document.activeElement).toBe(submit)
    expect(submit.getAttribute('aria-busy')).toBe('true')
    calls.list.mockResolvedValue(list(row({ resultVersion: 2, discussion: WITHDRAWN })))
    await act(async () => { answer.resolve(withdrawn(2)) })
    expect(await screen.findByRole('button', { name: MARK })).toBeTruthy()
    // The button pressed is gone with what was read before: focus is kept in the panel, on what stays.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Refresh released results' }))
    expect(screen.getByText('Mark withdrawn on 4 Nov 2026: marked by mistake.')).toBeTruthy()
    expect(screen.queryByText(ON_DATE)).toBeNull()
  })

  it('once a mark is withdrawn, shows what Lab holds by then: a newer version a colleague has marked, which the patient sees', async () => {
    await open([result()], list(row(DISCUSSED)))
    calls.withdraw.mockResolvedValue(withdrawn())
    api.labReleasedResultsForOrder.mockResolvedValue(released([result(CORRECTED)]))
    calls.list.mockResolvedValue(list(row({ resultVersion: 2, ...DISCUSSED })))
    openWithdraw('marked_in_error', 'Marked by mistake')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Withdraw the mark' }))
    expect(await screen.findByText('Version 2')).toBeTruthy()
    expect(await screen.findByText(ON_DATE)).toBeTruthy()
    // Which mark was withdrawn is said, so it isn't taken for the one shown.
    expect(screen.getByRole('status').textContent).toBe('Result 1, version 1: the mark was withdrawn.')
    expect(screen.queryByText(/^Mark withdrawn/)).toBeNull()
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
    expect(calls.list).toHaveBeenCalledTimes(2)
  })

  it('says that the mark was withdrawn also where the results can’t be read again, until they are asked for once more', async () => {
    await open([result()], list(row(DISCUSSED)))
    calls.withdraw.mockResolvedValue(withdrawn())
    api.labReleasedResultsForOrder.mockRejectedValueOnce(new HidApiError(503, 'Unavailable', { code: 'X' }))
    calls.list.mockResolvedValue(list(row({ discussion: WITHDRAWN })))
    openWithdraw('marked_in_error', 'Marked by mistake')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Withdraw the mark' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Result 1, version 1: the mark was withdrawn.')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
    expect(await screen.findByText('Mark withdrawn on 4 Nov 2026: marked by mistake.')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('counts the withdrawal reason in characters, not UTF-16 units: 7 emoji are too few, 501 letters too many, 500 emoji are sent', async () => {
    const { onRefresh } = await show([result()], list(row(DISCUSSED)))
    calls.withdraw.mockResolvedValue(withdrawn())
    openWithdraw('other', '\u{1F642}'.repeat(7))
    expect(screen.getByText('Give a reason of at least 8 characters.')).toBeTruthy()
    const reason = screen.getByLabelText('Reason for withdrawing the mark') as HTMLTextAreaElement
    // The box itself stops nothing early (a browser's maxlength counts UTF-16 units); the message says the limit.
    expect(reason.hasAttribute('maxlength')).toBe(false)
    fireEvent.change(reason, { target: { value: 'a'.repeat(501) } })
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
    expect(screen.getByText('Keep the reason to 500 characters or fewer.')).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    fireEvent.change(reason, { target: { value: '\u{1F642}'.repeat(500) } })
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Withdraw the mark' }))
    await waitFor(() => expect(calls.withdraw).toHaveBeenCalledWith(FACILITY_ID, PATIENT_ID, 'result-1', 1, 'other',
      '\u{1F642}'.repeat(500), expect.stringMatching(UUID)))
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1))
  })

  it('closes the withdraw form on Cancel, clearing its errors, with focus back on Withdraw', async () => {
    await show([result()], list(row(DISCUSSED)))
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
    expect(screen.getByText('Give a reason of at least 8 characters.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Reason for withdrawing the mark')).toBeNull()
    const withdraw = screen.getByRole('button', { name: 'Withdraw the mark' })
    expect(document.activeElement).toBe(withdraw)
    fireEvent.click(withdraw)
    expect(screen.queryByText('Give a reason of at least 8 characters.')).toBeNull()
    expect(calls.withdraw).not.toHaveBeenCalled()
  })

  it('says a refused withdrawal in plain words and keeps the reason', async () => {
    await show([result()], list(row(DISCUSSED)))
    calls.withdraw.mockRejectedValue(new HidApiError(409, 'Conflict', { code: 'RESULT_NOT_DISCUSSED' }))
    openWithdraw('wrong_patient', 'Wrong patient chosen')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Withdraw the mark' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('This result is no longer marked as discussed. Refresh the results.')
    expect((screen.getByLabelText('Reason for withdrawing the mark') as HTMLTextAreaElement).value).toBe('Wrong patient chosen')
    expect(screen.getByText(ON_DATE)).toBeTruthy()
  })
})

// Lane D's words for this part, letter for letter.
const TOLD_FIRST = 'Mark this only after you have told the patient the result and what it means.'
const OTHER_RECORD = 'This result is from the other record of this patient. The patient\'s chat doesn\'t use it.'
const ONCE_CORRECTED = 'You can mark this result once the lab has released the corrected one. If you have already told the patient about it, tell them that the lab is correcting it.'
const TELL_CORRECTING = 'Tell the patient that the lab is correcting this result.'

describe('a result from the other record of this patient', () => {
  const other = (overrides: Record<string, unknown> = {}) => row({ fromMergedRecord: true, visibleToPatient: false, ...overrides })

  it.each(FINISHED)('says so before a mark, in the question and once marked, and nothing else of the chat (consultation %s)', async (_, finishedVisit) => {
    await show([result()], list(other({ finishedVisit })))
    expect(aboutChat()).toEqual([OTHER_RECORD])
    const button = screen.getByRole('button', { name: MARK })
    const describedBy = (button.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent)
    expect(describedBy).toEqual(['Result 1', OTHER_RECORD])
    const dialog = pressMark()
    expect(within(dialog).getByText(`${TOLD_FIRST} This result is from the other record of this patient, so the patient's chat doesn't use it.`)).toBeTruthy()
    await confirmMark(markedAs({ fromMergedRecord: true }))
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(aboutChat()).toEqual([OTHER_RECORD])
  })

  it.each(FINISHED)('says it of a marked one, and asks for its withdrawal with nothing of the chat (consultation %s)', async (_, finishedVisit) => {
    await show([result()], list(other({ finishedVisit, discussion: DISCUSSION })))
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(aboutChat()).toEqual([OTHER_RECORD])
    openWithdraw('marked_in_error', 'Marked by mistake')
    const dialog = screen.getByRole('alertdialog')
    // Only the question and its two buttons.
    expect(dialog.textContent).toBe('Withdraw the mark?CancelWithdraw the mark')
    expect(aboutChat()).toEqual([OTHER_RECORD])
  })

  it('says it beside a withdrawn mark, and offers the mark again', async () => {
    await show([result()], list(other({ discussion: { ...WITHDRAWN } })))
    expect(screen.getByText('Mark withdrawn on 4 Nov 2026: marked by mistake.')).toBeTruthy()
    expect(aboutChat()).toEqual([OTHER_RECORD])
    expect(screen.getByRole('button', { name: MARK })).toBeTruthy()
  })

  it('takes it from the answer to a mark too, where the records were joined since the list was read', async () => {
    await show([result()], list(row()))
    expect(aboutChat()).toEqual([])
    pressMark()
    await confirmMark(markedAs({ fromMergedRecord: true }))
    expect(aboutChat()).toEqual([OTHER_RECORD])
  })

  it('reads a list from before the field as this patient’s own, and leaves out a row where it is malformed', () => {
    const read = list(row(), other({ resultId: 'result-2' }), other({ resultId: 'result-3', fromMergedRecord: false }), other({ resultId: 'result-4', fromMergedRecord: 'yes' }))
    expect([...read!.results.values()].map(({ resultId, fromMergedRecord }) => [resultId, fromMergedRecord]))
      .toEqual([['result-1', false], ['result-2', true], ['result-3', false]])
    expect(marked()).toMatchObject({ fromMergedRecord: false })
    expect(markedAs({ fromMergedRecord: true })).toMatchObject({ fromMergedRecord: true })
  })
})

describe('a result the laboratory is correcting', () => {
  const correcting = (overrides: Record<string, unknown> = {}) => result({ correctionPending: true, ...overrides })
  const follows = (first: string, second: string | RegExp) =>
    Boolean(screen.getByText(first).compareDocumentPosition(screen.getByText(second)) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('can’t be marked, and says when it can and what to tell the patient, after the card’s own sentence', async () => {
    await show([correcting()], list(row({ gate: { sensitive: true, critical: false, earlierVersion: true } })))
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    expect(follows('The lab is correcting this result.', ONCE_CORRECTED)).toBe(true)
    // Of the mark only that: not what a mark would ask of an earlier version, and nothing of the chat.
    expect(screen.queryByText(/An earlier version/)).toBeNull()
    expect(aboutChat()).toEqual([])
  })

  it.each([
    ['the chat uses it', { visibleToPatient: true }],
    ['its consultation isn’t finished', { visibleToPatient: false, finishedVisit: false }],
    ['another facility ordered it', { visibleToPatient: null, finishedVisit: null }],
  ])('keeps the mark and Withdraw, and says to tell the patient, with nothing of the chat (%s)', async (_, known) => {
    await show([correcting()], list(row({ discussion: DISCUSSION, ...known })))
    expect(follows('The lab is correcting this result.', ON_DATE)).toBe(true)
    expect(screen.getByText(TELL_CORRECTING)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Withdraw the mark' })).toBeTruthy()
    expect(screen.queryByText(ONCE_CORRECTED)).toBeNull()
    expect(aboutChat()).toEqual([])
    openWithdraw('marked_in_error', 'Marked by mistake')
    expect(aboutChat()).toEqual([])
  })

  it('whose mark was withdrawn says so, and can’t be marked again yet', async () => {
    await show([correcting()], list(row({ discussion: WITHDRAWN })))
    expect(screen.getByText('Mark withdrawn on 4 Nov 2026: marked by mistake.')).toBeTruthy()
    expect(screen.getByText(ONCE_CORRECTED)).toBeTruthy()
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    expect(aboutChat()).toEqual([])
  })

  it('can be marked once its corrected version is released, with the sentence about the earlier one', async () => {
    await open([correcting()], list(row(DISCUSSED)))
    expect(screen.getByText(TELL_CORRECTING)).toBeTruthy()
    api.labReleasedResultsForOrder.mockResolvedValue(released([result({ ...CORRECTED, correctionPending: false })]))
    calls.list.mockResolvedValue(list(row({ resultVersion: 2, gate: { sensitive: true, critical: false, earlierVersion: true } })))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
    expect(await screen.findByRole('button', { name: MARK })).toBeTruthy()
    expect(screen.getByText('An earlier version of this result was sensitive or critical, and the patient may already know it. Mark this one only after you have discussed the correction.')).toBeTruthy()
    for (const words of [TELL_CORRECTING, ONCE_CORRECTED]) expect(screen.queryByText(words)).toBeNull()
  })

  it.each([['not marked', null, ONCE_CORRECTED], ['marked', DISCUSSION, TELL_CORRECTING]] as const)(
    'from the other record of this patient still says that (%s)', async (_, discussion, words) => {
      await show([correcting()], list(row({ fromMergedRecord: true, discussion })))
      expect(screen.getByText(words)).toBeTruthy()
      expect(aboutChat()).toEqual([OTHER_RECORD])
    })

  it('says nothing of marks where the result isn’t held back, or the member can’t mark', async () => {
    const { view } = await show([correcting()], list())
    expect(document.body.textContent).not.toMatch(/mark|discussed/i)
    view.unmount()
    await show([correcting()], list(row()), chart({}, []))
    expect(document.body.textContent).not.toMatch(/mark|discussed/i)
  })
})

describe.each([
  ['cancelled', 'This request was cancelled, so the patient\'s chat doesn\'t use its results.', 'The patient\'s chat doesn\'t use this result, because the request was cancelled.'],
  ['entered_in_error', 'This request was marked entered in error, so the patient\'s chat doesn\'t use its results.',
    'The patient\'s chat doesn\'t use this result, because the request was marked entered in error.'],
] as const)('a result of a request that was %s', (request, asked, once) => {
  it.each(FINISHED)('says before a mark, and once marked, that the chat doesn’t use it, and nowhere that it will (consultation %s)', async (_, finishedVisit) => {
    await show([result()], list(row({ finishedVisit })), chart(), request)
    expect(aboutChat()).toEqual([])
    const dialog = pressMark()
    const before = `${TOLD_FIRST} ${asked}`
    expect(within(dialog).getByText(before)).toBeTruthy()
    expect(aboutChat()).toEqual([before])
    await confirmMark(markedAs({}))
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Withdraw the mark' })).toBeTruthy()
    expect(aboutChat()).toEqual([once])
  })

  it('from the other record of this patient says that instead', async () => {
    await show([result()], list(row({ fromMergedRecord: true })), chart(), request)
    expect(within(pressMark()).queryByText(/cancelled|entered in error/)).toBeNull()
    await confirmMark(markedAs({ fromMergedRecord: true }))
    expect(aboutChat()).toEqual([OTHER_RECORD])
  })

  it('that the laboratory is correcting says only to tell the patient', async () => {
    await show([result({ correctionPending: true })], list(row({ discussion: DISCUSSION })), chart(), request)
    expect(screen.getByText(TELL_CORRECTING)).toBeTruthy()
    expect(aboutChat()).toEqual([])
  })
})

describe('a result the laboratory withdrew', () => {
  const gone = { status: 'entered_in_error', withdrawal: { at: '2026-11-05T08:00:00.000Z', reason: 'sample_mix_up' } }

  it.each([['marked', DISCUSSED], ['not marked', {}]])('says what to tell the patient, and nothing of marks, whatever the list still says (%s)', async (_, fields) => {
    await show([result(gone), result({ id: 'result-2' })], list(row(fields), row({ resultId: 'result-2' })))
    expect(screen.getByText(/If the patient was told this result, tell them it was withdrawn\./)).toBeTruthy()
    // The one that stands keeps its button.
    expect(screen.getAllByRole('button', { name: MARK })).toHaveLength(1)
    expect(screen.queryByText(ON_DATE)).toBeNull()
    expect(aboutChat()).toEqual([])
  })

  describe('while the page was open', () => {
    const REFUSED = new HidApiError(409, 'This result was entered in error', { code: 'RESULT_ENTERED_IN_ERROR' })
    const SAID = 'the laboratory withdrew this result, so it can\'t be marked. Do not use it.'
    const refusedMark = async () => {
      calls.mark.mockRejectedValue(REFUSED)
      fireEvent.click(screen.getAllByRole('button', { name: MARK })[0]!)
      await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: MARK })) })
    }
    const status = () => screen.getByRole('status').textContent

    it('is read again by itself once the mark is refused: its value goes, and it says what to tell the patient', async () => {
      await open([result(), result({ id: 'result-2' })], list(row(), row({ resultId: 'result-2' })))
      const read = deferred<LabOrderReleasedResults>()
      api.labReleasedResultsForOrder.mockReturnValue(read.promise)
      await refusedMark()
      expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
      // Said at once; the value is gone while it is read.
      expect(status()).toContain(`Result 1, version 1: ${SAID}`)
      expect(status()).not.toMatch(/See below|Refresh the results/)
      expect(screen.queryByText(/^Non-reactive/)).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Refresh released results' }))
      await act(async () => { read.resolve(released([result(gone), result({ id: 'result-2' })])) })
      expect(status()).toBe(`Result 1, version 1: ${SAID} See below what to tell the patient.`)
      expect(screen.getByText('Withdrawn')).toBeTruthy()
      expect(screen.getByText(/If the patient was told this result, tell them it was withdrawn\./)).toBeTruthy()
      expect(screen.getAllByText(/^Non-reactive/)).toHaveLength(1)
      expect(screen.queryByRole('alert')).toBeNull()
      // Until the results are asked for again.
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' })) })
      expect(status()).toBe('')
    })

    it.each([
      ['can’t be read', () => api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(503, 'x', { code: 'LAB_SERVICE_UNAVAILABLE' }))],
      // As from a lab-api that answers a version saved over a withdrawn one as it stands.
      ['don’t say that it was withdrawn', () => api.labReleasedResultsForOrder.mockResolvedValue(released([result()]))],
    ])('asks for a refresh where the results %s', async (_, answer) => {
      await open([result()], list(row()))
      answer()
      await refusedMark()
      expect(status()).toBe(`Result 1, version 1: ${SAID} Refresh the results to see what to tell the patient.`)
      expect(document.body.textContent).not.toContain('See below')
    })

    it('says it also where the results were asked for again before the answer came', async () => {
      await open([result()], list(row()))
      const answer = deferred<unknown>()
      calls.mark.mockReturnValue(answer.promise)
      pressMark()
      await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: MARK })) })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' })) })
      expect(screen.getByText(/^Non-reactive/)).toBeTruthy()
      api.labReleasedResultsForOrder.mockResolvedValue(released([result(gone)]))
      await act(async () => { answer.reject(REFUSED) })
      expect(status()).toBe(`Result 1, version 1: ${SAID} See below what to tell the patient.`)
      expect(screen.queryByText(/^Non-reactive/)).toBeNull()
    })
  })

  it('offers no mark on a version saved over one that was withdrawn', async () => {
    const [first, second] = CORRECTED.revisions
    await show([result({ ...CORRECTED, revisions: [{ ...first, verificationStatus: 'entered_in_error' }, second] })], list(row({ resultVersion: 2 })))
    expect(document.body.textContent).not.toMatch(/mark(ed)? as discussed|discussed with/i)
  })
})

/** The results and their marks on the page, with "Print result", which reads the results again first. */
const paper = { print: vi.fn(), cancel: vi.fn() }
async function openToPrint(results: LabResult[], rows: ReturnType<typeof list> | null) {
  api.labReleasedResultsForOrder.mockResolvedValue(released(results))
  calls.list.mockResolvedValue(rows)
  render(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={0} onRefresh={vi.fn()} chart={chart()} onPrint={() => paper} />)
  await screen.findAllByText('Version 1')
  await act(async () => {})
}
const print = async (now: LabResult[]) => {
  api.labReleasedResultsForOrder.mockResolvedValue(released(now))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print result' })) })
}

describe('a print whose read shows another version of a result', () => {
  it('reads the marks again: none is shown on the new version until then, and what was typed about another result stays', async () => {
    await openToPrint([result(), result({ id: 'result-2' })], list(row(DISCUSSED), row({ resultId: 'result-2', ...DISCUSSED })))
    fireEvent.click(screen.getAllByRole('button', { name: 'Withdraw the mark' })[1]!)
    fireEvent.change(screen.getByLabelText('Reason for withdrawing the mark'), { target: { value: 'Marked on the wrong result' } })
    const again = deferred<ReturnType<typeof list>>()
    calls.list.mockReturnValue(again.promise)
    await print([result(CORRECTED), result({ id: 'result-2' })])
    expect(screen.getByText('Version 2')).toBeTruthy()
    expect(calls.list).toHaveBeenCalledTimes(2)
    // Version 1 was marked, not the one now shown.
    expect(screen.getAllByText(ON_DATE)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
    await act(async () => { again.resolve(list(row({ resultVersion: 2, gate: { sensitive: true, critical: false, earlierVersion: true } }), row({ resultId: 'result-2', ...DISCUSSED }))) })
    expect(screen.getAllByRole('button', { name: MARK })).toHaveLength(1)
    expect(screen.getAllByText(ON_DATE)).toHaveLength(1)
    expect((screen.getByLabelText('Reason for withdrawing the mark') as HTMLTextAreaElement).value).toBe('Marked on the wrong result')
  })

  it('or another result reads them again; the same versions, or one withdrawn since, don’t', async () => {
    await openToPrint([result(), result({ id: 'result-2' })], list(row()))
    await print([result(), result({ id: 'result-2', correctionPending: true })])
    await print([result(), result({ id: 'result-2', status: 'entered_in_error' })])
    expect(calls.list).toHaveBeenCalledTimes(1)
    calls.list.mockResolvedValue(list(row(), row({ resultId: 'result-3' })))
    await print([result(), result({ id: 'result-3' })])
    expect(calls.list).toHaveBeenCalledTimes(2)
    expect(screen.getAllByRole('button', { name: MARK })).toHaveLength(2)
  })

  it('says so where the marks can’t be read again, and keeps those of the versions they were read for', async () => {
    await openToPrint([result(), result({ id: 'result-2' })], list(row(DISCUSSED), row({ resultId: 'result-2', ...DISCUSSED })))
    calls.list.mockRejectedValue(new HidApiError(503, 'Unavailable', { code: 'X' }))
    await print([result(CORRECTED), result({ id: 'result-2' })])
    expect(screen.getByText(LIST_FAILED)).toBeTruthy()
    expect(screen.getAllByText(ON_DATE)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
  })

  it('asks for no marks where the backend doesn’t serve them', async () => {
    await openToPrint([result()], null)
    await print([result(CORRECTED)])
    expect(calls.list).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toMatch(/discussed/i)
  })

  it.each([
    ['is being corrected', { correctionPending: true }],
    ['has a new version', CORRECTED],
    ['was withdrawn', { status: 'entered_in_error' }],
  ])('takes away the question to mark one that %s', async (_, now) => {
    api.labReleasedResultsForOrder.mockResolvedValue(released([result()]))
    calls.list.mockResolvedValue(list(row()))
    render(<ReleasedResults facilityId={FACILITY_ID} requestId={LAB} revision={0} onRefresh={vi.fn()} chart={chart()} onPrint={() => paper} />)
    await screen.findAllByText('Version 1')
    await act(async () => {})
    const read = deferred<LabOrderReleasedResults>()
    api.labReleasedResultsForOrder.mockReturnValue(read.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Print result' }))
    pressMark()
    await act(async () => { read.resolve(released([result(now)])) })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(calls.mark).not.toHaveBeenCalled()
  })
})

describe('a mark or a withdrawal with no clear answer', () => {
  const UNREAD = 'Health ID did not confirm the mark. Reading it again…'
  const NO_ANSWER: Array<[string, () => Promise<unknown>]> = [
    ['no connection', () => Promise.reject(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))],
    ['a timeout', () => Promise.reject(new HidApiError(408, 'Timed out', { code: 'REQUEST_TIMEOUT' }))],
    ['a server fault', () => Promise.reject(new HidApiError(504, 'Gateway timeout', { code: 'UPSTREAM_TIMEOUT' }))],
    ['a failure of its own', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['an answer that can’t be read', () => Promise.resolve(null)],
    ['an answer about another version', () => Promise.resolve(marked(7))],
  ]
  const markNow = async () => { pressMark(); await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: MARK })) }) }
  const withdrawNow = async (reason = 'Marked by mistake') => {
    if (!screen.queryByLabelText('Reason for withdrawing the mark')) fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
    fireEvent.change(screen.getByLabelText('Why are you withdrawing the mark?'), { target: { value: 'marked_in_error' } })
    fireEvent.change(screen.getByLabelText('Reason for withdrawing the mark'), { target: { value: reason } })
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the mark' }))
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Withdraw the mark' })) })
  }
  const saysNeither = () => expect(document.body.textContent).not.toMatch(/could not be marked|could not be withdrawn|was withdrawn|Marked as discussed with/)

  it.each(NO_ANSWER)('a mark (%s) says that it is being read again, then shows what was read: marked', async (_, answer) => {
    await show([result()], list(row()))
    calls.mark.mockImplementation(answer)
    const read = deferred<ReturnType<typeof list>>()
    calls.list.mockReturnValue(read.promise)
    screen.getByRole('button', { name: MARK }).focus()
    await markNow()
    expect(screen.getByText(UNREAD)).toBeTruthy()
    saysNeither()
    expect(screen.queryByText(ON_DATE)).toBeNull()
    expect(screen.getByRole('button', { name: MARK }).getAttribute('aria-busy')).toBe('true')
    await act(async () => { read.resolve(list(row(DISCUSSED))) })
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(screen.queryByText(/did not confirm/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Withdraw the mark' }))
    // Only the marks are read again: the results stay on the page.
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(1)
  })

  it('a mark that isn’t there when read again says so, and the next press sends the same one', async () => {
    await show([result()], list(row()))
    calls.mark.mockRejectedValueOnce(new HidApiError(504, 'Gateway timeout'))
    await markNow()
    expect(screen.getByRole('alert').textContent).toBe('Health ID did not confirm the mark, and this result is not marked. Mark it again if you have told the patient.')
    saysNeither()
    calls.mark.mockResolvedValue(marked())
    await markNow()
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(calls.mark.mock.calls[1]).toEqual(calls.mark.mock.calls[0])
  })

  it('a mark says that it isn’t known where the marks can’t be read either, whatever stops the next press', async () => {
    const given = chart()
    await show([result()], list(row({ discussion: WITHDRAWN })), given)
    calls.mark.mockRejectedValue(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
    calls.list.mockRejectedValue(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
    await markNow()
    const unknown = 'Health ID did not confirm the mark, so this result may or may not be marked as discussed with the patient. You can mark it again: it can\'t be marked twice.'
    expect(screen.getByText(unknown)).toBeTruthy()
    expect(screen.getByText(LIST_FAILED)).toBeTruthy()
    // Not what was read before either.
    expect(screen.queryByText(/^Mark withdrawn/)).toBeNull()
    saysNeither()
    // The check before sending fails: the first one may still have been done.
    vi.mocked(given.verify).mockRejectedValueOnce(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
    await markNow()
    expect(calls.mark).toHaveBeenCalledTimes(1)
    expect(screen.getByText(unknown)).toBeTruthy()
    saysNeither()
    calls.mark.mockResolvedValue(markedAs({ eventNo: 3 }))
    await markNow()
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(screen.queryByText(unknown)).toBeNull()
    expect(calls.mark.mock.calls[1]![4]).toBe(calls.mark.mock.calls[0]![4])
  })

  it('a mark that was never sent failed, and nothing is read again', async () => {
    const given = chart({ verify: vi.fn(async () => { throw new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }) }) })
    await show([result()], list(row()), given)
    await markNow()
    expect(screen.getByRole('alert').textContent).toBe('The result could not be marked as discussed. Try again.')
    expect(calls.mark).not.toHaveBeenCalled()
    expect(calls.list).toHaveBeenCalledTimes(1)
  })

  it('a mark on a version that isn’t the last any more says that it isn’t known, and reads the results again', async () => {
    await open([result()], list(row()))
    calls.mark.mockRejectedValue(new HidApiError(504, 'Gateway timeout'))
    api.labReleasedResultsForOrder.mockResolvedValue(released([result(CORRECTED)]))
    calls.list.mockResolvedValue(list(row({ resultVersion: 2 })))
    await markNow()
    expect(await screen.findByText('Version 2')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Result 1, version 1: Health ID did not confirm the mark, so it isn\'t known whether it was marked as discussed with the patient.')
    expect(await screen.findByRole('button', { name: MARK })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
    await screen.findByText('Version 2')
    expect(screen.getByRole('status').textContent).not.toMatch(/confirm/)
  })

  it('a withdrawal that is read as done says so, as one that was answered', async () => {
    await open([result()], list(row(DISCUSSED)))
    calls.withdraw.mockRejectedValue(new HidApiError(504, 'Gateway timeout'))
    calls.list.mockResolvedValue(list(row({ discussion: WITHDRAWN })))
    await withdrawNow()
    expect(await screen.findByText('Mark withdrawn on 4 Nov 2026: marked by mistake.')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Result 1, version 1: the mark was withdrawn.')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a withdrawal that isn’t there when read again says so, with what was typed, and sends the same one again unless it was changed', async () => {
    await show([result()], list(row(DISCUSSED)))
    calls.withdraw.mockRejectedValue(new HidApiError(504, 'Gateway timeout'))
    await withdrawNow()
    expect(screen.getByRole('alert').textContent).toBe('Health ID did not confirm the withdrawal, and this result is still marked. Withdraw the mark again if it is wrong.')
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect((screen.getByLabelText('Reason for withdrawing the mark') as HTMLTextAreaElement).value).toBe('Marked by mistake')
    await withdrawNow()
    await withdrawNow('Marked on the wrong result')
    const keys = calls.withdraw.mock.calls.map(call => call[6])
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).not.toBe(keys[0])
  })

  it('a withdrawal says that it isn’t known where the marks can’t be read either, and keeps what was typed', async () => {
    await show([result()], list(row({ discussion: DISCUSSION, visibleToPatient: null, finishedVisit: null })))
    calls.withdraw.mockRejectedValue(new HidApiError(0, 'Failed to fetch', { code: 'NETWORK_ERROR' }))
    const read = deferred<ReturnType<typeof list>>()
    calls.list.mockReturnValue(read.promise)
    await withdrawNow()
    expect(screen.getByText('Health ID did not confirm the withdrawal. Reading it again…')).toBeTruthy()
    // Neither the mark nor what the chat makes of it is said meanwhile.
    expect(screen.queryByText(ON_DATE)).toBeNull()
    expect(aboutChat()).toEqual([])
    await act(async () => { read.reject(new HidApiError(503, 'Unavailable')) })
    expect(screen.getByText('Health ID did not confirm the withdrawal, so this result may or may not still be marked as discussed with the patient. You can withdraw the mark again: it can\'t be withdrawn twice.')).toBeTruthy()
    expect(screen.queryByText(ON_DATE)).toBeNull()
    saysNeither()
    expect((screen.getByLabelText('Reason for withdrawing the mark') as HTMLTextAreaElement).value).toBe('Marked by mistake')
  })

  it('a mark answered after the results were asked for again is shown, whatever that read said', async () => {
    await open([result()], list(row()))
    const answer = deferred<unknown>()
    calls.mark.mockReturnValue(answer.promise)
    await markNow()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
    expect(await screen.findByRole('button', { name: MARK })).toBeTruthy()
    await act(async () => { answer.resolve(marked()) })
    expect(screen.getByText(ON_DATE)).toBeTruthy()
    expect(screen.queryByRole('button', { name: MARK })).toBeNull()
  })

  describe('that comes after the results were asked for again', () => {
    const LOST = new HidApiError(504, 'Gateway timeout')
    const MARK_UNKNOWN = 'Result 1, version 1: Health ID did not confirm the mark, so it isn\'t known whether it was marked as discussed with the patient.'
    const WITHDRAW_UNKNOWN = 'Result 1, version 1: Health ID did not confirm the withdrawal, so it isn\'t known whether the mark was withdrawn.'
    const status = () => screen.getByRole('status').textContent

    /** The change is on its way, the results are read again, and its answer is lost: they are read once more, the marks when `marks` answers. */
    async function lose(change: 'mark' | 'withdraw') {
      await open([result()], list(row(change === 'mark' ? {} : DISCUSSED)))
      const answer = deferred<unknown>()
      calls[change].mockReturnValue(answer.promise)
      await (change === 'mark' ? markNow() : withdrawNow())
      fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
      await screen.findByRole('button', { name: change === 'mark' ? MARK : 'Withdraw the mark' })
      const marks = deferred<ReturnType<typeof list>>()
      calls.list.mockReturnValue(marks.promise)
      return { marks, lost: () => act(async () => { answer.reject(LOST) }) }
    }

    it.each([
      ['a mark that was made', 'mark', row(DISCUSSED), ON_DATE, 'Result 1, version 1: marked as discussed with the patient.'],
      ['a mark that was not', 'mark', row(), null, 'Result 1, version 1: Health ID did not confirm the mark, and this result is not marked.'],
      ['a withdrawal that was made', 'withdraw', row({ discussion: WITHDRAWN }), /^Mark withdrawn on 4 Nov 2026: marked by mistake\.$/, 'Result 1, version 1: the mark was withdrawn.'],
      ['a withdrawal that was not', 'withdraw', row(DISCUSSED), ON_DATE, 'Result 1, version 1: Health ID did not confirm the withdrawal, and this result is still marked.'],
    ] as const)('%s says so once the marks are read, and never that it isn’t known', async (_, change, now, shown, words) => {
      const { marks, lost } = await lose(change)
      await lost()
      await screen.findByText('Version 1')
      // The results are there before the marks: neither is said yet.
      expect(status()).toBe(change === 'mark' ? UNREAD : 'Health ID did not confirm the withdrawal. Reading it again…')
      expect(document.body.textContent).not.toMatch(/isn't known/)
      await act(async () => { marks.resolve(list(now)) })
      expect(status()).toBe(words)
      if (shown) expect(screen.getByText(shown)).toBeTruthy()
      else expect(screen.getByRole('button', { name: MARK })).toBeTruthy()
      expect(calls.list).toHaveBeenCalledTimes(3)
      calls.list.mockResolvedValue(list(now))
      fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
      await screen.findByText('Version 1')
      expect(status()).toBe('')
    })

    it.each([
      ['a mark', 'mark', MARK_UNKNOWN],
      ['a withdrawal', 'withdraw', WITHDRAW_UNKNOWN],
    ] as const)('%s isn’t known where the marks can’t be read, aren’t served any more, or have no such version', async (_, change, words) => {
      for (const answer of ['unreadable', null, list(), list(row({ resultVersion: 2 }))] as const) {
        calls.list.mockReset()
        const { marks, lost } = await lose(change)
        await lost()
        await screen.findByText('Version 1')
        expect(document.body.textContent).not.toMatch(/isn't known/)
        await act(async () => { if (answer === 'unreadable') marks.reject(new HidApiError(503, 'Unavailable')); else marks.resolve(answer as ReturnType<typeof list>) })
        expect(status()).toBe(words)
        cleanup()
      }
    })

    it('is said also where the results can’t be read again', async () => {
      const { marks, lost } = await lose('mark')
      api.labReleasedResultsForOrder.mockRejectedValue(new HidApiError(503, 'Unavailable'))
      await lost()
      await act(async () => { marks.resolve(list(row(DISCUSSED))) })
      expect(screen.queryByText('Version 1')).toBeNull()
      expect(status()).toBe('Result 1, version 1: marked as discussed with the patient.')
    })

    it('goes by the newest read where the results are asked for once more before the marks are read', async () => {
      const { marks, lost } = await lose('mark')
      await lost()
      await screen.findByText('Version 1')
      const newer = deferred<ReturnType<typeof list>>()
      calls.list.mockReturnValue(newer.promise)
      fireEvent.click(screen.getByRole('button', { name: 'Refresh released results' }))
      await screen.findByText('Version 1')
      await act(async () => { marks.resolve(list(row())) })
      expect(status()).toBe(UNREAD)
      await act(async () => { newer.resolve(list(row(DISCUSSED))) })
      expect(status()).toBe('Result 1, version 1: marked as discussed with the patient.')
      expect(screen.getByText(ON_DATE)).toBeTruthy()
    })
  })
})

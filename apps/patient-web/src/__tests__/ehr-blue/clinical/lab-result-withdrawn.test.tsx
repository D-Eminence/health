import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabOrderReleasedResults, LabResult, LabResultRevision } from '../../../staff/api'
import { RevisionList } from '../../../staff/labRevisions'
import { ReleasedResults as OrderResults } from '../../../ehr-blue/clinical/consult/orders/Results'
import { ReleasedResults as EmergencyResults } from '../../../ehr-blue/clinical/emergency/ReleasedResults'
import { LabResultPaper, labPaperLines, type LabPaperLine } from '../../../ehr-blue/clinical/parts/clinicalPrint'
import {
  cancelEndText, cancelNotTold, canBeCancelled, labHasNoCopy, labNeedsAttention, labResultWithdrawn, notCancelledText, ownProgressText, progressDetail,
} from '../../../ehr-blue/clinical/consult/orders/progress'

/**
 * A lab result that the laboratory withdrew, wherever a clinician meets it: it says that it was withdrawn, when and why,
 * and never shows or prints its value, whichever backend answers. Every person and value here is fictional.
 */
const api = vi.hoisted(() => ({ labReleasedResultsForOrder: vi.fn() }))
vi.mock('../../../staff/api', () => ({ staffApi: api }))

const revision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({
  version: 1, resultType: 'numeric', numericValue: 7.1, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5',
  abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released',
  enteredAt: '2026-12-28T10:00:00.000Z', releasedAt: '2026-12-28T12:00:00.000Z', correctionReason: null, ...overrides,
})
const result = (id: string, overrides: Partial<LabResult> = {}, value = 7.1): LabResult => ({
  id, executionId: `${id}-execution`, status: 'released', verificationStatus: 'verified', currentVersion: 1, currentReleasedVersion: 1,
  revisions: [revision({ numericValue: value })], ...overrides,
})
const answer = (...results: LabResult[]): LabOrderReleasedResults => ({
  workItemId: 'work-item-1', sourceEhrOrderId: 'lab-1', sourceEhrOrderVersion: 1, patientId: 'patient-1', acceptedAt: '2026-12-28T08:00:00.000Z',
  test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, results,
})
/** As the released view answers it: nothing of the result but when and why. */
const withdrawn = (reason: string | null = 'other_person', more: Record<string, unknown> = {}) => result('r1', { status: 'entered_in_error', verificationStatus: 'entered_in_error',
  currentReleasedVersion: null, correctionPending: false, revisions: [], withdrawal: { at: '2026-12-29T09:14:03.000Z', reason, ...more } } as Partial<LabResult>)
/** The same from an older backend: the values are still there, and nothing says when or why. */
const withdrawnBefore = () => result('r1', { status: 'entered_in_error', verificationStatus: 'entered_in_error', currentVersion: 2, currentReleasedVersion: 2,
  revisions: [revision(), revision({ version: 2, numericValue: 8.8, verificationStatus: 'entered_in_error', correctionReason: 'Typed 7.1 for 8.8' })] })

const onPrint = vi.fn<(test: string, lines: readonly LabPaperLine[]) => void>()
async function onTheOrder(value: LabOrderReleasedResults) {
  api.labReleasedResultsForOrder.mockResolvedValue(value)
  render(<OrderResults facilityId="facility-1" requestId="lab-1" revision={0} onRefresh={() => {}} onPrint={() => ({ print: onPrint, cancel: vi.fn() })} />)
  await screen.findByText('Result 1')
}
async function inTheEmergencySummary(value: LabOrderReleasedResults) {
  api.labReleasedResultsForOrder.mockResolvedValue(value)
  render(<EmergencyResults facilityId="facility-1" requestId="lab-1" />)
  fireEvent.click(screen.getByRole('button', { name: 'Show results' }))
  await screen.findByText('Result 1')
}
/** For every reason: a wrong value may have led to a wrong decision, whatever made it wrong. */
const LOOK_AGAIN = 'Look again at anything decided because of it. The laboratory can tell you what it said. If the patient was told this result, tell them it was withdrawn.'
const VALUES = /7\.1|8\.8|g\/dL|12\.0|\blow\b|unknown|Not recorded/i

beforeEach(() => { vi.clearAllMocks() })

describe.each([['the order’s page', onTheOrder], ['the emergency summary', inTheEmergencySummary]] as const)('a withdrawn result, on %s', (_place, open) => {
  it('says of another person’s result since when it could be seen, and to look again at what was decided', async () => {
    // 23:30 UTC is the next day in Nigeria.
    await open(answer(withdrawn('other_person', { releasedAt: '2026-12-27T23:30:00.000Z' })))
    expect(screen.getByText('Withdrawn')).toBeTruthy()
    expect(screen.getByText('Withdrawn on 29 Dec 2026: this was not this patient’s result. It could be seen from 28 Dec 2026, 00:30. '
      + 'Look again at anything decided because of it. The laboratory can tell you what it said. If the patient was told this result, tell them it was withdrawn.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(VALUES)
    expect(document.body.textContent).not.toMatch(/critical/i)
  })

  it.each([[undefined], [null], ['not a date']])('leaves the time out where it isn’t known (%s)', async releasedAt => {
    await open(answer(withdrawn('other_person', { releasedAt })))
    expect(screen.getByText('Withdrawn on 29 Dec 2026: this was not this patient’s result. Look again at anything decided because of it. The laboratory can tell you what it said. If the patient was told this result, tell them it was withdrawn.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(VALUES)
    expect(document.body.textContent).not.toMatch(/entered in error|Released$|Version \d/i)
  })

  it.each([
    ['sample_mix_up', 'the sample may not be this patient’s'],
    ['sample_unusable', 'the sample was not good enough'],
    ['result_not_reliable', 'the test or the machine went wrong'],
    ['wrong_test_or_double', 'wrong test, or entered twice'],
  ])('says %s in plain words, since when it could be seen, and to look again too', async (reason, words) => {
    await open(answer(withdrawn(reason, { releasedAt: '2026-12-27T23:30:00.000Z' })))
    expect(screen.getByText(`Withdrawn by the laboratory on 29 Dec 2026: ${words}. Do not use it. It could be seen from 28 Dec 2026, 00:30. ${LOOK_AGAIN}`)).toBeTruthy()
    // Only the first reason is sure of this.
    expect(document.body.textContent).not.toContain('this was not this patient’s result')
  })

  it.each([[null], ['a_reason_added_later']])('says it without the reason where that is %s', async reason => {
    await open(answer(withdrawn(reason)))
    expect(screen.getByText(`Withdrawn by the laboratory on 29 Dec 2026. Do not use it. ${LOOK_AGAIN}`)).toBeTruthy()
    expect(document.body.textContent).not.toContain('a_reason')
  })

  it('shows no value an older backend still sends with it, of any version', async () => {
    await open(answer(withdrawnBefore()))
    expect(screen.getByText(`Withdrawn by the laboratory. Do not use it. ${LOOK_AGAIN}`)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(VALUES)
  })

  it('says of a critical one that it was withdrawn, with no value, no flag and nothing to close it', async () => {
    await open(answer(withdrawn('other_person', { wasCritical: true })))
    expect(screen.getByText('A critical result was withdrawn: it was not this patient’s. Look again at anything done because of it.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/critical candidate|possibly critical|critical result notice/i)
    expect(document.body.textContent).not.toMatch(VALUES)
    expect(screen.queryByRole('button', { name: /close|dismiss|seen/i })).toBeNull()
  })

  // A bad sample doesn’t make a dangerous value false: the commonest is a high potassium from a haemolysed one.
  it.each([
    ['sample_mix_up', 'A critical result was withdrawn: the sample may not be this patient’s. It may still be true. See the patient, and repeat the test now.'],
    ['sample_unusable', 'A critical result was withdrawn: the sample was not good enough. It may still be true. See the patient, and repeat the test now.'],
    ['result_not_reliable', 'A critical result was withdrawn: the test or the machine went wrong. It may still be true. See the patient, and repeat the test now.'],
    [null, 'A critical result was withdrawn. It may still be true. See the patient, and repeat the test now.'],
    ['a_reason_added_later', 'A critical result was withdrawn. It may still be true. See the patient, and repeat the test now.'],
    ['wrong_test_or_double', 'A critical result was withdrawn: wrong test, or entered twice. Look at the results that stand, and phone the lab if you are unsure.'],
  ])('says of a critical one what to do now, by the reason: %s', async (reason, words) => {
    await open(answer(withdrawn(reason, { wasCritical: true })))
    expect(screen.getByText(words)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Look again at anything done/)
    expect(document.body.textContent).not.toMatch(VALUES)
  })

  it('knows a critical one by the versions an older backend still sends', async () => {
    const before = withdrawnBefore()
    await open(answer({ ...before, revisions: [{ ...before.revisions[0]!, abnormalFlag: 'critical_candidate' }, before.revisions[1]!] }))
    expect(screen.getByText('A critical result was withdrawn. It may still be true. See the patient, and repeat the test now.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(VALUES)
  })

  it('keeps a result that stands as it is, and hides only the earlier version that was withdrawn', async () => {
    await open(answer(withdrawn(), result('r2', { currentVersion: 2, currentReleasedVersion: 2,
      revisions: [revision({ numericValue: 6.6, verificationStatus: 'entered_in_error' }), revision({ version: 2, numericValue: 9.8 })] })))
    expect(screen.getByText(/9\.8/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/6\.6/)
    expect(screen.getByText('The laboratory withdrew this version. Do not use it.')).toBeTruthy()
  })
})

describe('the emergency summary says first what was withdrawn, as the top of the order’s page does', () => {
  const PLACE = /accepted by the lab/
  const notice = () => within(screen.getByRole('alert')).getAllByRole('paragraph').map(line => line.textContent)

  it('above every result, also where one that stands comes first', async () => {
    await inTheEmergencySummary(answer(result('r2', {}, 9.8), withdrawn('sample_unusable', { wasCritical: true })))
    expect(notice()).toEqual(['A critical result was withdrawn: the sample was not good enough. It may still be true. See the patient, and repeat the test now.'])
    const box = screen.getByRole('alert')
    for (const below of [screen.getByText(PLACE), screen.getByText('Result 1'), screen.getByText(/9\.8/)]) expect(box.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Which of them it was stands beside that one.
    expect(screen.getAllByText(/^A critical result was withdrawn/)).toHaveLength(2)
    expect(screen.getAllByText(/^A critical result was withdrawn/)[1]!.closest('li')!.textContent).toContain('Result 2')
  })

  it('once, where it is the only result', async () => {
    await inTheEmergencySummary(answer(withdrawn('other_person', { wasCritical: true })))
    expect(notice()).toEqual(['A critical result was withdrawn: it was not this patient’s. Look again at anything done because of it.'])
    expect(screen.getAllByText(/^A critical result was withdrawn/)).toHaveLength(1)
  })

  it('each of several once, the critical one first, and one that wasn’t critical too', async () => {
    const [plain, critical] = [withdrawn('sample_mix_up'), { ...withdrawn('wrong_test_or_double', { wasCritical: true }), id: 'r3' }]
    await inTheEmergencySummary(answer(plain, critical))
    expect(notice()).toEqual(['A critical result was withdrawn: wrong test, or entered twice. Look at the results that stand, and phone the lab if you are unsure.',
      'A result was withdrawn: the sample may not be this patient’s. Look again at anything decided because of it.'])
  })

  it('nothing where every result stands', async () => {
    await inTheEmergencySummary(answer(result('r1')))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('printing a request’s released results', () => {
  it('offers no print where the one result was withdrawn, and never says that it is being corrected', async () => {
    await onTheOrder(answer({ ...withdrawn(), correctionPending: true }))
    expect(screen.queryByRole('button', { name: 'Print result' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/correcting|Being corrected/)
  })

  it('prints the others, and in the withdrawn one’s place only that it is not printed and why', async () => {
    await onTheOrder(answer(withdrawnBefore(), result('r2', {}, 9.8)))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print result' })) })
    expect(onPrint).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(onPrint.mock.calls[0])).toContain('9.8')
    expect(JSON.stringify(onPrint.mock.calls[0])).not.toMatch(/7\.1|8\.8/)
    const [test, lines] = onPrint.mock.calls[0]!
    const { container } = render(<LabResultPaper facility="Demo Hospital" patient={{ name: 'Ada Example', hid: 'HID-AB12CD', ageSex: null }} test={test} lines={lines} printedAt="29 Dec 2026, 13:00" />)
    expect([...container.querySelectorAll('tbody tr')].map(row => row.textContent)).toEqual(['Not printed: the lab withdrew this result.', expect.stringMatching(/^9\.8 g\/dL/)])
  })

  it('prints nothing of a result withdrawn since the page was opened, and shows it as withdrawn', async () => {
    await onTheOrder(answer(result('r1')))
    api.labReleasedResultsForOrder.mockResolvedValue(answer(withdrawn()))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print result' })) })
    expect(onPrint).not.toHaveBeenCalled()
    expect(screen.getByText(/^Withdrawn on 29 Dec 2026: this was not this patient’s result\./)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(VALUES)
  })

  it('gives the paper nothing of it, whatever the answer says of its status', () => {
    const odd = { ...result('r1'), withdrawal: { at: '2026-12-29T09:14:03.000Z', reason: null } } as LabResult
    const lines = labPaperLines([withdrawn(), withdrawnBefore(), odd])
    expect(lines.map(line => [line.value, line.withheld])).toEqual(Array(3).fill(['Not printed: the lab withdrew this result.', true]))
    expect(JSON.stringify(lines)).not.toMatch(/7\.1|8\.8|12\.0|Low|2026|another/)
  })
})

it('hides a withdrawn version’s value, range, flag and reason in the list of versions', () => {
  render(<RevisionList revisions={[revision(), revision({ version: 2, numericValue: 8.8, verificationStatus: 'entered_in_error', correctionReason: 'Typed 7.1 for 8.8' })]} />)
  expect(document.body.textContent).toMatch(/7\.1 g\/dL/)
  expect(document.body.textContent).not.toMatch(/8\.8|entered in error/i)
  expect(screen.getByText('Withdrawn')).toBeTruthy()
})

it('shows them to the laboratory’s own staff, each version of a withdrawn result marked', () => {
  render(<RevisionList withdrawn showWithdrawn revisions={[revision(), revision({ version: 2, numericValue: 8.8, verificationStatus: 'entered_in_error', correctionReason: 'Typed 7.1 for 8.8' })]} />)
  expect(document.body.textContent).toMatch(/7\.1 g\/dL[^]*8\.8 g\/dL/)
  expect(screen.getAllByText('Withdrawn')).toHaveLength(2)
  expect(screen.getAllByText('The laboratory withdrew this version. Do not use it.')).toHaveLength(2)
  expect(document.body.textContent).not.toMatch(/entered in error/i)
})

describe('the request, where its result was withdrawn (progress result_withdrawn)', () => {
  const NOW = new Date('2026-12-29T11:00:00.000Z')
  const order = (fields: Record<string, unknown> = {}) => ({ id: 'lab-1', patientId: 'patient-1', encounterId: 'encounter-1', createdAt: '2026-12-28T08:00:00.000Z',
    status: 'active', rowVersion: 3, orderRoute: null, ownProgress: { status: 'result_withdrawn', receivedAt: '2026-12-28T08:30:00.000Z', collectedAt: null, lastResultAt: null }, ...fields })
  const WORDS = 'The lab withdrew this result. Open the request to see what to do.'

  it('says so, and what to do', () => {
    expect(ownProgressText('laboratory', order(), NOW, 'Demo Hospital laboratory')).toBe(WORDS)
    expect(progressDetail('laboratory', order())).toEqual([WORDS])
    expect(labNeedsAttention(order())).toBe(true)
    expect(labNeedsAttention(order({ ownProgress: { status: 'results_ready' } }))).toBe(false)
    expect(labHasNoCopy(order())).toBe(false)
  })

  it('says beside any other progress that a result was withdrawn, only where the answer says so', () => {
    const flagged = (status: string, withdrawn: unknown = true) => order({ ownProgress: { status, receivedAt: '2026-12-29T08:30:00.000Z', collectedAt: '2026-12-29T08:40:00.000Z',
      lastResultAt: '2026-12-29T09:15:00.000Z', withdrawn } })
    expect(ownProgressText('laboratory', flagged('some_results_ready'), NOW)).toBe('Some results ready 10:15. A result was withdrawn.')
    expect(ownProgressText('laboratory', flagged('results_ready'), NOW)).toBe('Results ready 10:15. A result was withdrawn.')
    expect(ownProgressText('laboratory', flagged('sample_collected'), NOW)).toBe('Sample taken 09:40. A result was withdrawn.')
    expect(ownProgressText('laboratory', flagged('received'), NOW, 'Demo Hospital laboratory')).toBe('Sent to Demo Hospital laboratory at 09:30. A result was withdrawn.')
    expect(ownProgressText('laboratory', flagged('result_withdrawn'), NOW)).toBe(WORDS)
    expect(ownProgressText('laboratory', flagged('unknown'), NOW)).toBe('Progress not available right now')
    expect(labNeedsAttention(flagged('results_ready'))).toBe(true)
    // A backend that doesn't say, or says something else.
    for (const other of [null, false, 'true', 1]) {
      expect(ownProgressText('laboratory', flagged('results_ready', other), NOW), String(other)).toBe('Results ready 10:15')
      expect(labNeedsAttention(flagged('results_ready', other))).toBe(false)
    }
    expect(ownProgressText('laboratory', order({ ownProgress: { status: 'results_ready' } }), NOW)).toBe('Results ready')
    // It has nothing to do with whether the request can be cancelled.
    expect(labResultWithdrawn(flagged('results_ready'))).toBe(false)
    expect(canBeCancelled(flagged('results_ready'), 3)).toBe(false)
  })

  it('is a laboratory’s word only', () => {
    expect(ownProgressText('pharmacy', order(), NOW)).toBe('Progress not available right now')
  })

  it('can be cancelled at the version read, and only there', () => {
    expect(labResultWithdrawn(order())).toBe(true)
    expect(canBeCancelled(order(), 3)).toBe(true)
    expect(canBeCancelled(order({ rowVersion: 4 }), 3)).toBe(false)
    expect(canBeCancelled(order({ status: 'completed' }), 3)).toBe(false)
    expect(canBeCancelled(order({ ownProgress: { status: 'results_ready' } }), 3)).toBe(false)
  })

  it('never says to stop the test: there is none to stop', () => {
    expect(cancelNotTold(order({ status: 'cancelled' }), 'the laboratory')).toBeNull()
    expect(notCancelledText(order({ rowVersion: 4 }), 'the laboratory')).toBe('This lab request changed since it was loaded, so it was not cancelled. Check the request.')
    expect(cancelEndText('unanswered', order(), 'the laboratory', 3)).toBe('Health ID didn’t confirm the cancellation. This request still stands. Cancel it again.')
    expect(cancelEndText('refused', order(), 'the laboratory', 3)).toBe('Your cancellation did not go through. This request still stands.')
    expect(cancelEndText('unchecked', order(), 'the laboratory', 3)).toMatch(/so it was not cancelled\. Try again\.$/)
  })
})

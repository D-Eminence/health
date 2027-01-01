import { HidApiError } from '@hid/http'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabOrderReleasedResults, LabResult, LabResultRevision } from '../../../staff/api'
import { ReleasedResults } from '../../../ehr-blue/clinical/consult/orders/Results'
import type { PdfLost } from '../../../print/printPaper'
import type { LabPaperLine } from '../../../ehr-blue/clinical/parts/clinicalPrint'

/**
 * "Print result" reads the released results again before it prints: a paper lasts longer than a page that was left open.
 * It prints only what the page shows. Every person and value here is fictional.
 */
const api = vi.hoisted(() => ({ labReleasedResultsForOrder: vi.fn() }))
vi.mock('../../../staff/api', () => ({ staffApi: api }))

const CHANGED = 'These results have changed since you opened them, so they were not printed. Check them'
const revision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({
  version: 1, resultType: 'numeric', numericValue: 7.1, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5',
  abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released',
  enteredAt: '2026-10-09T10:00:00.000Z', releasedAt: '2026-10-09T12:00:00.000Z', correctionReason: null, ...overrides,
})
const result = (id: string, overrides: Partial<LabResult> = {}, value = 7.1): LabResult => ({
  id, executionId: `${id}-execution`, status: 'released', verificationStatus: 'verified', currentVersion: 1, currentReleasedVersion: 1,
  revisions: [revision({ numericValue: value })], ...overrides,
})
const answer = (...results: LabResult[]): LabOrderReleasedResults => ({
  workItemId: 'work-item-1', sourceEhrOrderId: 'lab-1', sourceEhrOrderVersion: 1, patientId: 'patient-1', acceptedAt: '2026-10-09T08:00:00.000Z',
  test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin' }, results,
})
const corrected = answer(result('r1', { currentVersion: 2, currentReleasedVersion: 2, revisions: [revision(), revision({ version: 2, numericValue: 9.8, correctionReason: 'Wrong tube' })] }))

/** The paper's print, as the order's page gives it: started in the press, then printed or dropped. */
const paper = { started: vi.fn(), print: vi.fn<(test: string, lines: readonly LabPaperLine[], tell: (what: PdfLost) => void) => void>(), cancel: vi.fn() }
const onPrint = () => { paper.started(); return { print: paper.print, cancel: paper.cancel } }
const onShown = vi.fn()
const page = (revisionShown = 0) => <ReleasedResults facilityId="facility-1" requestId="lab-1" revision={revisionShown} onRefresh={() => {}} onShown={onShown} onPrint={onPrint} />
/** What is said of the read; the other line says that a paper wasn't printed. */
const reading = () => screen.getAllByRole('status')[0]!.textContent
const printButton = () => screen.getByRole('button', { name: 'Print result' })

/** The results shown as `first`, then "Print result" pressed; `next` answers its read. */
async function press(first: LabOrderReleasedResults, byTheClock = false) {
  api.labReleasedResultsForOrder.mockResolvedValueOnce(first)
  const view = render(page())
  await screen.findByText('Result 1')
  if (byTheClock) vi.useFakeTimers()
  let settle!: { answer: (value: LabOrderReleasedResults) => void; fail: (error: unknown) => void }
  api.labReleasedResultsForOrder.mockImplementationOnce(() => new Promise((answered, fail) => { settle = { answer: answered, fail } }))
  printButton().focus()
  fireEvent.click(printButton())
  return { ...view, answer: (value: LabOrderReleasedResults) => act(async () => { settle.answer(value) }), fail: (error: unknown) => act(async () => { settle.fail(error) }) }
}

beforeEach(() => { vi.resetAllMocks() })
afterEach(() => { vi.useRealTimers() })

describe('Print result', () => {
  it('starts the print in the press, and prints once the results have been read again and are as shown', async () => {
    const { answer: answered } = await press(answer(result('r1')))
    // A browser opens the paper's tab only in the press itself.
    expect(paper.started).toHaveBeenCalledTimes(1)
    expect(api.labReleasedResultsForOrder).toHaveBeenLastCalledWith('facility-1', 'lab-1', 'direct-care')
    expect(paper.print).not.toHaveBeenCalled()
    expect(reading()).toBe('Reading the results again before printing…')
    // What was read stays on the page meanwhile.
    expect(screen.getByText(/7\.1 g\/dL/)).toBeTruthy()
    await answered(answer(result('r1')))
    expect(paper.print).toHaveBeenCalledTimes(1)
    expect(paper.print).toHaveBeenCalledWith('Haemoglobin', [expect.objectContaining({ key: 'r1', value: '7.1 g/dL' })], expect.any(Function))
    expect(paper.cancel).not.toHaveBeenCalled()
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
    expect(reading()).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(printButton())
  })

  it('says when the browser didn’t print it, until Print result is pressed again', async () => {
    const { answer: answered } = await press(answer(result('r1')))
    await answered(answer(result('r1')))
    act(() => { paper.print.mock.calls[0]![2]('refused') })
    expect(screen.getByText('Not printed. Print it again.').closest('[role="status"]')).toBeTruthy()
    api.labReleasedResultsForOrder.mockResolvedValueOnce(answer(result('r1')))
    await act(async () => { fireEvent.click(printButton()) })
    expect(screen.queryByText('Not printed. Print it again.')).toBeNull()
  })

  it('doesn’t ask to print it again once it can’t be printed', async () => {
    const { answer: answered, rerender } = await press(answer(result('r1')))
    await answered(answer(result('r1')))
    act(() => { paper.print.mock.calls[0]![2]('refused') })
    api.labReleasedResultsForOrder.mockResolvedValueOnce(answer(result('r1', { correctionPending: true })))
    await act(async () => { rerender(page(1)) })
    expect(screen.queryByRole('button', { name: 'Print result' })).toBeNull()
    expect(screen.queryByText('Not printed. Print it again.')).toBeNull()
  })

  it.each([
    ['a corrected value', corrected, /9\.8 g\/dL/],
    ['another result', answer(result('r1'), result('r2', {}, 9.8)), /9\.8 g\/dL/],
    ['another test name', { ...answer(result('r1')), test: { codeSystem: 'LOINC', code: '718-7', name: 'Haemoglobin (repeat)' } }, /Haemoglobin \(repeat\)/],
  ] as const)('prints nothing the page hasn’t shown: %s is shown first, and the next press prints it', async (_what, now, shown) => {
    const { answer: answered } = await press(answer(result('r1')))
    await answered(now)
    expect(paper.print).not.toHaveBeenCalled()
    expect(paper.cancel).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert').textContent).toBe(`${CHANGED}, then press Print result again.`)
    expect(screen.getAllByText(shown).length).toBeGreaterThan(0)
    expect(onShown).toHaveBeenLastCalledWith(now)
    api.labReleasedResultsForOrder.mockResolvedValueOnce(now)
    await act(async () => { fireEvent.click(printButton()) })
    expect(paper.print).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['is being corrected', answer(result('r1', { correctionPending: true })), 'Not printed: the lab is correcting this result.'],
    ['was entered in error', answer(result('r1', { status: 'entered_in_error', verificationStatus: 'entered_in_error', revisions: [revision({ verificationStatus: 'entered_in_error' })] })), /[Dd]o not use it/],
  ] as const)('prints nothing where the one result, since it was opened, %s', async (_what, now, words) => {
    const { answer: answered } = await press(answer(result('r1')))
    await answered(now)
    expect(paper.print).not.toHaveBeenCalled()
    expect(paper.cancel).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert').textContent).toBe(`${CHANGED}.`)
    expect(screen.getByText(words)).toBeTruthy()
    // The button is gone with nothing to print, so the focus goes to the one beside it, not to the top of the page.
    expect(screen.queryByRole('button', { name: 'Print result' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Refresh released results' }))
  })

  it.each([
    ['there is no connection', new TypeError('Failed to fetch')],
    ['the laboratory doesn’t answer', new HidApiError(503, 'x', { code: 'LAB_UNAVAILABLE' })],
  ])('prints nothing where the results can’t be read again: %s; they stay, and the next press tries again', async (_what, error) => {
    const { fail } = await press(answer(result('r1')))
    await fail(error)
    expect(paper.print).not.toHaveBeenCalled()
    expect(paper.cancel).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert').textContent).toMatch(/ Nothing was printed\.$/)
    expect(screen.getByText(/7\.1 g\/dL/)).toBeTruthy()
    api.labReleasedResultsForOrder.mockResolvedValueOnce(answer(result('r1')))
    await act(async () => { fireEvent.click(printButton()) })
    expect(paper.print).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([403, 404])('shows them no longer where the read is refused (%s), as Refresh does', async status => {
    const { fail } = await press(answer(result('r1')))
    await fail(new HidApiError(status, 'x', { code: 'REFUSED' }))
    expect(paper.print).not.toHaveBeenCalled()
    expect(paper.cancel).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert').textContent).toMatch(/ Nothing was printed\.$/)
    expect(screen.queryByText(/7\.1 g\/dL/)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Refresh released results' }))
  })

  it('waits fifteen seconds for the read, then drops the print and says so; a later answer prints nothing, and the next press does', async () => {
    const { answer: answered } = await press(answer(result('r1')), true)
    expect(paper.cancel).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(14_999) })
    expect(paper.cancel).not.toHaveBeenCalled()
    expect(reading()).toBe('Reading the results again before printing…')
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(paper.cancel).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert').textContent).toBe('The results could not be read again in time. Nothing was printed. Press Print result again.')
    expect(reading()).toBe('')
    expect(screen.getByText(/7\.1 g\/dL/)).toBeTruthy()
    await answered(answer(result('r1')))
    expect(paper.print).not.toHaveBeenCalled()
    api.labReleasedResultsForOrder.mockResolvedValueOnce(answer(result('r1')))
    await act(async () => { fireEvent.click(printButton()) })
    expect(paper.print).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
    // An answer in time leaves no wait behind it.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(paper.cancel).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('drops the print where the page is left, or the results are refreshed, before the answer comes', async () => {
    const left = await press(answer(result('r1')))
    left.unmount()
    expect(paper.cancel).toHaveBeenCalledTimes(1)
    await left.answer(answer(result('r1')))
    const refreshed = await press(answer(result('r1')))
    api.labReleasedResultsForOrder.mockResolvedValueOnce(answer(result('r1', {}, 9.8)))
    await act(async () => { refreshed.rerender(page(1)) })
    expect(paper.cancel).toHaveBeenCalledTimes(2)
    await refreshed.answer(answer(result('r1')))
    expect(paper.print).not.toHaveBeenCalled()
    // The late answer doesn't take the place of the newer read either.
    expect(screen.getByText(/9\.8 g\/dL/)).toBeTruthy()
    expect(screen.queryByText(/7\.1 g\/dL/)).toBeNull()
    expect(reading()).toBe('')
  })

  it('reads and prints once, however often it is pressed meanwhile', async () => {
    const { answer: answered } = await press(answer(result('r1')))
    fireEvent.click(printButton())
    fireEvent.click(printButton())
    await answered(answer(result('r1')))
    expect(paper.started).toHaveBeenCalledTimes(1)
    expect(api.labReleasedResultsForOrder).toHaveBeenCalledTimes(2)
    expect(paper.print).toHaveBeenCalledTimes(1)
  })
})

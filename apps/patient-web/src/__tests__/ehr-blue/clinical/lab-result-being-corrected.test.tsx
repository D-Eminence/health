import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabOrderReleasedResults, LabResult, LabResultRevision } from '../../../staff/api'
import { ReleasedResults as OrderResults } from '../../../ehr-blue/clinical/consult/orders/Results'
import { ReleasedResults as EmergencyResults } from '../../../ehr-blue/clinical/emergency/ReleasedResults'
import { LabResultPaper, labPaperLines, type LabPaperLine } from '../../../ehr-blue/clinical/parts/clinicalPrint'

/**
 * A released lab result that the laboratory is correcting (`correctionPending`, INTERFACE_CONTRACT.md "The released view
 * of a result"): the clinician is told before the value, and the result is left out of the printout, which says why.
 * The words are the clinical lead's. Every person and value here is fictional.
 */
const api = vi.hoisted(() => ({ labReleasedResultsForOrder: vi.fn() }))
vi.mock('../../../staff/api', () => ({ staffApi: api }))

const SENTENCE = ['The lab is correcting this result.', 'The value below is the earlier one. Check with the lab before you use it.'] as const
const NOT_PRINTED = 'Not printed: the lab is correcting this result.'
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
const inError = (overrides: Partial<LabResult> = {}) => result('wrong', { status: 'entered_in_error', verificationStatus: 'entered_in_error',
  revisions: [revision({ verificationStatus: 'entered_in_error' })], ...overrides })

const onPrint = vi.fn<(test: string, lines: readonly LabPaperLine[]) => void>()
async function onTheOrder(value: LabOrderReleasedResults, print = true) {
  api.labReleasedResultsForOrder.mockResolvedValue(value)
  render(<OrderResults facilityId="facility-1" requestId="lab-1" revision={0} onRefresh={() => {}} onPrint={print ? () => ({ print: onPrint, cancel: vi.fn() }) : undefined} />)
  await screen.findByText('Result 1')
}
async function inTheEmergencySummary(value: LabOrderReleasedResults) {
  api.labReleasedResultsForOrder.mockResolvedValue(value)
  render(<EmergencyResults facilityId="facility-1" requestId="lab-1" />)
  fireEvent.click(screen.getByRole('button', { name: 'Show results' }))
  await screen.findByText('Result 1')
}
/** The part of the page about one result: from its "Result n" to the next. */
const about = (n: number) => screen.getByText(`Result ${n}`).parentElement!.parentElement!
const before = (first: Node, second: Node) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

beforeEach(() => { vi.clearAllMocks() })

describe.each([['the order’s page', onTheOrder], ['the emergency summary', inTheEmergencySummary]] as const)('a result the laboratory is correcting, on %s', (_place, open) => {
  it('says so before the value, with a badge beside "Released"', async () => {
    await open(answer(result('r1', { correctionPending: true })))
    const one = within(about(1))
    for (const words of SENTENCE) expect(before(one.getByText(words), one.getByText(/7\.1/))).toBe(true)
    expect(one.getByText('Being corrected').parentElement).toBe(one.getAllByText('Released')[0]!.parentElement)
  })

  it('says it of that result only', async () => {
    await open(answer(result('r1'), result('r2', { correctionPending: true }, 9.8)))
    expect(within(about(1)).queryByText('Being corrected')).toBeNull()
    expect(within(about(1)).queryByText(SENTENCE[0])).toBeNull()
    expect(within(about(2)).getByText('Being corrected')).toBeTruthy()
    expect(within(about(2)).getByText(SENTENCE[1])).toBeTruthy()
  })

  it.each([['missing (an older backend)', {}], ['false', { correctionPending: false }]])('says nothing where the field is %s', async (_, field) => {
    await open(answer(result('r1', field)))
    expect(screen.getByText(/7\.1/)).toBeTruthy()
    for (const words of ['Being corrected', ...SENTENCE, NOT_PRINTED]) expect(screen.queryByText(words)).toBeNull()
  })

  it('never softens one that was withdrawn: it is not to be used, whatever the laboratory does next', async () => {
    await open(answer(inError({ correctionPending: true })))
    expect(screen.getByText(/[Dd]o(n’t| not) use it/)).toBeTruthy()
    // Nor says that a right value is on its way.
    expect(screen.queryByText('Being corrected')).toBeNull()
    for (const words of SENTENCE) expect(screen.queryByText(words)).toBeNull()
  })
})

describe('printing a request’s released results', () => {
  it('has nothing to print where the one result is being corrected, and says why', async () => {
    await onTheOrder(answer(result('r1', { correctionPending: true })))
    expect(screen.queryByRole('button', { name: 'Print result' })).toBeNull()
    expect(within(about(1)).getByText(NOT_PRINTED)).toBeTruthy()
  })

  it('says nothing of printing where the page doesn’t print', async () => {
    await onTheOrder(answer(result('r1', { correctionPending: true })), false)
    expect(screen.queryByText(NOT_PRINTED)).toBeNull()
  })

  it('prints the others, and the paper says in its place that one was left out', async () => {
    await onTheOrder(answer(result('r1', { correctionPending: true }), result('r2', {}, 9.8)))
    expect(within(about(1)).getByText(NOT_PRINTED)).toBeTruthy()
    expect(within(about(2)).queryByText(NOT_PRINTED)).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Print result' })) })
    const [test, lines] = onPrint.mock.calls[0]!
    const { container } = render(<LabResultPaper facility="Demo Hospital" patient={{ name: 'Ada Example', hid: 'HID-AB12CD', ageSex: null }}
      test={test} lines={lines} printedAt="9 Oct 2026, 13:00" />)
    const rows = [...container.querySelectorAll('tbody tr')]
    expect(rows.map(row => row.textContent)).toEqual([NOT_PRINTED, expect.stringMatching(/^9\.8 g\/dL12\.0-15\.5Low/)])
    expect(rows[0]!.querySelector('td')!.colSpan).toBe(4)
    expect(container.textContent).not.toContain('7.1')
  })

  it('gives the paper nothing of a result that is being corrected: no value, range, flag or date', () => {
    const lines = labPaperLines([result('r1', { correctionPending: true }), result('r2', {}, 9.8), inError({ correctionPending: true })])
    expect(lines.map(line => line.value)).toEqual([NOT_PRINTED, '9.8 g/dL', 'Not printed: the lab withdrew this result.'])
    expect(JSON.stringify(lines[0])).not.toMatch(/7\.1|12\.0|Low|2026/)
  })
})

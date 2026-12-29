import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabExecution, LabOrderReleasedResults, LabResult, LabResultRevision } from '../../../../staff/api'
import { Value } from '../../../../kasuwa/parts'
import { ResultHistory, ResultValue } from '../../../../ehr-blue/departments/laboratory/labSteps'
import { ResultSlip } from '../../../../ehr-blue/departments/laboratory/labPrint'
import { LabResultPaper, labPaperLines } from '../../../../ehr-blue/clinical/parts/clinicalPrint'
import { ReleasedResults as ConsultReleasedResults } from '../../../../ehr-blue/clinical/consult/orders/Results'
import { ReleasedResults as EmergencyReleasedResults } from '../../../../ehr-blue/clinical/emergency/ReleasedResults'
import { RevisionList } from '../../../../staff/labRevisions'

/**
 * A lab result typed as text, one value per line (a full blood count), keeps its line breaks wherever it is shown or
 * printed: one line per break. A number is shown as before. Every person and value here is fictional.
 */
const api = vi.hoisted(() => ({ labReleasedResultsForOrder: vi.fn(), labResultHistory: vi.fn() }))
vi.mock('../../../../staff/api', () => ({ staffApi: api }))
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test' }) }))

const FBC = 'Haemoglobin 12.1 g/dL\nWBC 6.2 x10^9/L\nPlatelets 250 x10^9/L'

const textRevision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({
  version: 1, resultType: 'text', numericValue: null, textValue: FBC, unit: null, referenceRange: null, abnormalFlag: 'normal',
  entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-11-10T10:00:00.000Z',
  releasedAt: '2026-11-10T11:00:00.000Z', correctionReason: null, ...overrides,
})
const numericRevision = (overrides: Partial<LabResultRevision> = {}) => textRevision({
  resultType: 'numeric', numericValue: 9.8, textValue: null, unit: 'g/dL', referenceRange: '12.0-15.5', abnormalFlag: 'low', ...overrides,
})
const result = (revisions: LabResultRevision[]): LabResult => ({
  id: 'result-1', executionId: 'execution-1', status: 'released', verificationStatus: 'verified', currentVersion: revisions.length,
  currentReleasedVersion: revisions.length, revisions,
})
const released = (revisions: LabResultRevision[]): LabOrderReleasedResults => ({
  workItemId: 'work-item-1', sourceEhrOrderId: 'lab-1', sourceEhrOrderVersion: 1, patientId: 'patient-1', acceptedAt: '2026-11-10T08:00:00.000Z',
  test: { codeSystem: 'LOINC', code: '58410-2', name: 'Full blood count' },
  results: [{ ...result(revisions), id: 'result-1' }],
})
const execution = (labResult: LabResult): LabExecution => ({
  id: 'execution-1', accessionId: 'accession-1', specimenId: 'specimen-1', requestedTestId: 'requested-test-1',
  test: { codeSystem: 'LOINC', code: '58410-2', name: 'Full blood count' }, patientId: 'patient-1', facilityId: 'facility-1',
  status: 'completed', method: null, startedAt: '2026-11-10T09:00:00.000Z', completedAt: '2026-11-10T09:30:00.000Z', version: 2, result: labResult,
})

/** The elements whose own text holds the text result with its line breaks as typed (no white space folded). */
function holding(text: string, root: HTMLElement = document.body) {
  return within(root).getAllByText(content => content.includes(text), { normalizer: content => content })
}

/** The one element whose own text holds the text result as typed, its line breaks kept. */
function theText(root?: HTMLElement) {
  const found = holding(FBC, root)
  expect(found).toHaveLength(1)
  return found[0]!
}

const PATIENT = { name: 'Ada Example', hid: 'HID-AB12CD', ageSex: '36 years · Female' }

beforeEach(() => { vi.clearAllMocks() })

describe('the shared Value part', () => {
  it('keeps the line breaks of a text value when asked, one line per break', () => {
    render(<Value value={FBC} lines />)
    expect(theText().className).toMatch(/\bwhitespace-pre-line\b/)
  })

  it('shows a number as before', () => {
    render(<Value value={9.8} unit="g/dL" />)
    expect(screen.getByText('9.8').className).not.toMatch(/whitespace-pre/)
  })
})

describe('the lab’s screens', () => {
  it('a flagged result without a value keeps its flag', () => {
    const { container } = render(<ResultValue result={result([numericRevision({ numericValue: null, referenceRange: null, abnormalFlag: 'critical_candidate' })])} />)
    expect(container.textContent).toBe('Not recordedPossibly critical')
  })

  it('the current result (the second check, the request) keeps a text result’s line breaks', () => {
    render(<ResultValue result={result([textRevision()])} />)
    expect(theText().className).toMatch(/\bwhitespace-pre-line\b/)
  })

  it('the current result shows a number as before', () => {
    render(<ResultValue result={result([numericRevision()])} />)
    expect(screen.getByText('9.8').className).not.toMatch(/whitespace-pre/)
  })

  it('the result history keeps a text version’s line breaks, and shows a number as before', async () => {
    const history = result([numericRevision(), textRevision({ version: 2, correctionReason: 'Typed as a full count' })])
    api.labResultHistory.mockResolvedValue(history)
    render(<ResultHistory facilityId="facility-1" execution={execution(history)} onRefused={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'View result history' }))
    await screen.findByText(/^Version 2 · /)
    const text = theText()
    expect(text.className).toMatch(/\bwhitespace-pre-line\b/)
    expect(text.textContent).toBe(`${FBC} · Normal`)
    const number = screen.getByText('9.8 g/dL · Low')
    expect(number.className).not.toMatch(/whitespace-pre/)
  })

  it('the result slip prints a text result one line per break, and a number as before', () => {
    const { container } = render(<ResultSlip facility="Demo Laboratory" name="Ada Example" ageSex="36 years · Female" hid="HID-AB12CD"
      requestNumber="LAB-0001" released="10 Nov 2026" lines={[
        { key: 'r-1', test: 'Full blood count', value: FBC, text: true, unit: null, range: null, flag: 'normal' },
        { key: 'r-2', test: 'Haemoglobin', value: '9.8', text: false, unit: 'g/dL', range: '12.0-15.5', flag: 'low' },
      ]} />)
    const cell = theText(container)
    expect(cell.tagName).toBe('TD')
    expect(cell.className).toMatch(/\bwhitespace-pre-line\b/)
    // Kept as text, never read as markup.
    expect(cell.children).toHaveLength(0)
    expect(within(container).getByText('9.8 g/dL').className).not.toMatch(/whitespace-pre/)
  })
})

describe('the clinician’s screens', () => {
  it('the consultation’s released results keep a text result’s line breaks, and show a number as before', async () => {
    api.labReleasedResultsForOrder.mockResolvedValue(released([numericRevision(), textRevision({ version: 2 })]))
    render(<ConsultReleasedResults facilityId="facility-1" requestId="lab-1" revision={0} onRefresh={() => {}} />)
    await screen.findByText('Version 2')
    const text = theText()
    expect(text.tagName).toBe('P')
    expect(text.className).toMatch(/\bwhitespace-pre-line\b/)
    expect(text.textContent).toBe(`${FBC} · normal`)
    expect(screen.getByText('9.8 g/dL · low').className).not.toMatch(/whitespace-pre/)
  })

  it('the emergency summary’s released results keep a text result’s line breaks', async () => {
    api.labReleasedResultsForOrder.mockResolvedValue(released([numericRevision(), textRevision({ version: 2 })]))
    render(<EmergencyReleasedResults facilityId="facility-1" requestId="lab-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Show results' }))
    await screen.findByText('Version 2')
    expect(theText().className).toMatch(/\bwhitespace-pre-line\b/)
    expect(screen.getByText('9.8').className).not.toMatch(/whitespace-pre/)
  })
})

describe('the lab result paper from the consultation', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../ehr-blue/clinical/parts/clinicalPrint.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  /** The declarations of every rule whose selector list includes `selector`. */
  function declarations(selector: string) {
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selectors]) => selectors!.split(',').map(item => item.trim()).includes(selector))
      .map(([, , body]) => body!).join(';')
  }

  it('prints a text result one line per break, and a number as before', () => {
    const lines = labPaperLines([
      { id: 'r1', status: 'released', revisions: [textRevision()] },
      { id: 'r2', status: 'released', revisions: [numericRevision()] },
    ])
    expect(lines.map(line => line.text)).toEqual([true, false])
    const { container } = render(<LabResultPaper facility="Demo Hospital" patient={PATIENT} test="Full blood count" lines={lines}
      printedAt="11 Nov 2026, 09:00" />)
    const value = theText(container)
    expect(value.className).toBe('hid-clinical-paper-lines')
    expect(value.children).toHaveLength(0)
    expect(declarations('.hid-clinical-paper-lines')).toMatch(/white-space:\s*pre-line/)
    expect(within(container).getByText('9.8 g/dL').className).toBe('')
  })
})

describe('a possibly critical value', () => {
  const critical = numericRevision({ abnormalFlag: 'critical_candidate' })

  it.each([
    ['the laboratory’s steps', <ResultValue key="steps" result={result([critical])} />, /text-danger-ink/],
    ['the classic pages', <RevisionList key="classic" revisions={[critical]} />, /text-critical/],
  ])('has the red mark in %s, and never "Critical" alone', (_where, page, mark) => {
    const { container } = render(page)
    expect(`${screen.getByText('Possibly critical').className} ${screen.getByText('Possibly critical').outerHTML}`).toMatch(mark)
    expect(container.textContent).not.toMatch(/Critical|critical.candidate/)
  })
})

describe('the classic staff pages', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../staff/style.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')

  it('the released results and the history keep a text result’s line breaks, and show a number as before', () => {
    render(<RevisionList revisions={[numericRevision(), textRevision({ version: 2 })]} />)
    const text = theText()
    expect(text.className).toBe('staff-multiline')
    expect(text.textContent).toBe(`${FBC} · normal`)
    expect(screen.getByText(/^9\.8 g\/dL/).className).toBe('')
    expect(css).toMatch(/\.staff-multiline\s*\{[^}]*white-space:\s*pre-line/)
  })
})

import { HidApiError } from '@hid/http'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AllergyList, RecordedAllergy } from '../../../staff/allergies'
import type { Chart } from '../../../ehr-blue/clinical/parts/chart'
import { PrescriptionPaper } from '../../../ehr-blue/clinical/parts/clinicalPrint'
import type { PaperAllergies } from '../../../ehr-blue/clinical/parts/paperAllergies'
import { PAPER_ALLERGIES_AWAY_MS, PAPER_ALLERGIES_MS, olderAllergies, paperAllergies, readPaperAllergies } from '../../../ehr-blue/clinical/parts/readPaperAllergies'
import { GETTING_READY, NOT_PRINTED_CHANGED, NOT_PRINTED_CLOSED, NOT_PRINTED_LEFT, NOT_PRINTED_OVER, NOT_PRINTED_SINCE, NOT_PRINTED_UNREAD, NOT_PRINTED_UNSURE, NOT_PRINTED_VISIT_CHANGED, NOT_PRINTED_VISIT_UNSURE, PAPER_IN_TAB,
  medicineMayHaveChanged, refusedText, usePapers, type AllergyPaper, type PaperNow } from '../../../ehr-blue/clinical/parts/usePapers'
import { closePrintTabs, type PaperPrint, type PdfLost, type PrintJob } from '../../../print/printPaper'
import { setStaffSessionActor, setStaffSessionReady, startStaffSessionGeneration } from '../../../staff/session'

/**
 * The patient's allergies on a printed prescription and discharge summary: read when Print is pressed, and never the
 * reason a paper isn't printed. Every person and value here is fictional.
 */
const api = vi.hoisted(() => ({ allergies: vi.fn(), importedRecords: vi.fn() }))
vi.mock('../../../staff/api', () => ({ staffApi: api }))
/** Whether this build shows the older health records on the visit's page. */
const older = vi.hoisted(() => ({ on: false }))
vi.mock('../../../staff/stagingOnlyFeatures', async original => ({ ...await original<object>(), importedRecordsEnabled: () => older.on }))
const startPrint = vi.hoisted(() => vi.fn())
vi.mock('../../../print/printPaper', async original => ({ ...await original<object>(), startPrint }))
const { startPrint: pagePrints } = await vi.importActual<{ startPrint: (paper: PaperPrint) => PrintJob }>('../../../print/printPaper')

const NOT_LOADED = 'Allergies couldn’t be loaded when this was printed. Ask the patient.'
const recorded = (overrides: Partial<RecordedAllergy> = {}): RecordedAllergy => ({
  id: 'al-1', substance: 'Penicillin', category: 'medicine', reaction: 'Anaphylaxis', severity: 'severe', status: 'active', rowVersion: 1,
  createdAt: '2026-10-01T08:00:00.000Z', ...overrides,
} as RecordedAllergy)
const list = (items: RecordedAllergy[], patientReported: AllergyList['patientReported'] = { allergies: null, updatedAt: null }): AllergyList => ({ recorded: items, patientReported })
const chartOf = (overrides: Partial<Chart> = {}) => ({ facilityId: 'facility-1', patientId: 'patient-1', purpose: 'direct-care', can: () => true, ...overrides }) as Chart

/** The "Allergies" part of a prescription printed with these. */
function onPaper(allergies: PaperAllergies) {
  const { container } = render(<PrescriptionPaper facility="Demo Hospital" patient={{ name: 'Ada Example', hid: 'HID-AB12CD', ageSex: '36 years · Female' }}
    allergies={allergies} drugs={[]} prescriber={null} printedAt="30 Dec 2026, 09:00" />)
  const part = container.querySelector('[data-paper-allergies]')!
  // Above the medicines.
  expect(part.compareDocumentPosition(container.querySelector('.hid-clinical-paper-sign')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(part.compareDocumentPosition([...container.querySelectorAll('h2')].find(item => item.textContent === 'Rx')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  return part
}
const lines = (part: Element) => part.matches('p') ? [part.textContent] : [...part.querySelectorAll('li, p:not([data-pdf-lost])')].map(item => item.textContent)
/** The tab in front of the page (Safari's PDF), or the page itself. */
function look(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.resetAllMocks()
  older.on = false
})
afterEach(() => {
  vi.useRealTimers()
  look('visible')
  setStaffSessionActor(null)
})

describe('what the paper says', () => {
  it('names every active allergy clinicians recorded, in the EHR’s order, and leaves out one entered in error', () => {
    const part = onPaper(paperAllergies(list([recorded(), recorded({ id: 'al-2', substance: 'Ibuprofen', severity: 'mild', reaction: null, status: 'entered_in_error' }),
      recorded({ id: 'al-3', substance: 'Latex', severity: 'unknown', reaction: null })])))
    expect(lines(part)).toEqual(['Penicillin (severe: Anaphylaxis)', 'Latex (severity not known)'])
  })

  it('adds what the patient reported, whole and in its own lines, as not checked', () => {
    const part = onPaper(paperAllergies(list([recorded()], { allergies: 'Peanuts\nSulfa tablets', updatedAt: '2026-11-01T08:00:00.000Z' })))
    expect(lines(part)).toEqual(['Penicillin (severe: Anaphylaxis)', 'Reported by the patient, not checked by a clinician: Peanuts\nSulfa tablets'])
  })

  it('names the old Health ID where the words came from it', () => {
    const part = onPaper(paperAllergies(list([], { allergies: 'Chloroquine: itching', updatedAt: '2025-03-04T08:00:00.000Z', fromOldHealthId: true })))
    expect(lines(part)).toHaveLength(2)
    expect(lines(part)[0]).toMatch(/old Health ID.*, not checked by a clinician: Chloroquine: itching$/)
  })

  it.each(['None', 'NKDA', 'no known allergies'])('still says to ask where a patient’s own “%s” is all there is', words => {
    expect(lines(onPaper(paperAllergies(list([], { allergies: words, updatedAt: '2026-11-01T08:00:00.000Z' })))))
      .toEqual([`Reported by the patient, not checked by a clinician: ${words}`, 'Ask the patient.'])
  })

  it('keeps ready what the PDF says when its font lacks a letter of them, with nothing of it on the page', () => {
    const lost = (part: Element) => { const line = part.querySelector<HTMLElement>('[data-pdf-lost]'); return [line?.textContent, line?.dataset.pdfLost] }
    expect(lost(onPaper(paperAllergies(list([recorded({ substance: 'بنسلين' })]))))).toEqual(['', 'Letters that couldn’t be printed show as “?”. Ask the patient.'])
    cleanup()
    expect(lost(onPaper(paperAllergies(list([], { allergies: '青霉素', updatedAt: null }))))).toEqual(['', 'Letters that couldn’t be printed show as “?”.'])
  })

  it('names the patient again beside the signature, for a paper that runs to a second sheet', () => {
    const { container } = render(<PrescriptionPaper facility="Demo Hospital" patient={{ name: 'Ada Example', hid: 'HID-AB12CD', ageSex: null }}
      allergies={{ state: 'unread' }} drugs={[]} prescriber={null} printedAt="30 Dec 2026, 09:00" />)
    expect(container.querySelector('.hid-clinical-paper-for')?.textContent).toBe('For Ada Example, HID-AB12CD. Allergies: at the top of the first page.')
  })

  it('says none is recorded, and to ask, only where both were read and are empty', () => {
    expect(lines(onPaper(paperAllergies(list([]))))).toEqual(['Allergies: No allergies recorded. Ask the patient.'])
    cleanup()
    expect(lines(onPaper(paperAllergies(list([recorded({ status: 'entered_in_error' })]))))).toEqual(['Allergies: No allergies recorded. Ask the patient.'])
    cleanup()
    expect(lines(onPaper({ state: 'unread' }))).toEqual([`Allergies: ${NOT_LOADED}`])
  })
})

describe('an allergy recorded as "none"', () => {
  it.each(['No known drug allergy', 'NIL KNOWN', 'No known food or drug allergies.', 'NKFA', 'No drug allergy'])('“%s” is printed in its own words, as no allergy, and the paper still says to ask', substance => {
    expect(lines(onPaper(paperAllergies(list([recorded({ substance, reaction: null, severity: 'unknown' })]))))).toEqual([substance, 'Ask the patient.'])
  })

  it.each(['No known allergy but a rash with sulfa', 'Nil by mouth adhesive', 'Notatum mould'])('“%s” is printed as the allergy it is', substance => {
    expect(lines(onPaper(paperAllergies(list([recorded({ substance })]))))).toEqual([`${substance} (severe: Anaphylaxis)`])
  })

  it('doesn’t ask beside one that is an allergy', () => {
    expect(lines(onPaper(paperAllergies(list([recorded(), recorded({ id: 'al-2', substance: 'NKDA', reaction: null })])))))
      .toEqual(['Penicillin (severe: Anaphylaxis)', 'NKDA'])
  })
})

describe('allergies among the older health records', () => {
  const record = (id: string, overrides: object = {}, structuredData: unknown = { allergy_name: 'Penicillin', severity: 'Severe', symptoms: ['rash', 'swollen lips'] }) => ({
    id, infoType: 'allergy', title: 'Penicillin', category: null, origin: 'provider-authored', currentVersionId: `${id}-2`,
    createdAt: '2024-03-02T09:00:00.000Z', updatedAt: '2024-03-02T09:00:00.000Z', files: [], versionsTruncated: false, filesTruncated: false,
    versions: [{ id: `${id}-2`, versionNo: 2, structuredData }, { id: `${id}-1`, versionNo: 1, structuredData: { allergy_name: 'Peanuts' } }]
      .map(item => ({ origin: 'legacy', createdAt: '2024-03-02T09:00:00.000Z', record: null, notes: null, transcriptionText: null, ...item })), ...overrides })
  const answer = (records: unknown[], limit: unknown = 50) => ({ importedRecords: records, limit })
  /** A record of another kind; `words`: its notes, transcript and `record`. */
  const other = (title: string, structuredData: unknown = null, words: object = {}) =>
    record('other', { infoType: 'diagnosis', title, versions: [{ id: 'other-2', versionNo: 2, origin: 'legacy', createdAt: '2024-03-02T09:00:00.000Z', record: null, notes: null, transcriptionText: null, structuredData, ...words }] })
  const noted = (words: object) => record('old-1', { versions: [{ id: 'old-1-2', versionNo: 2, origin: 'legacy', createdAt: '2024-03-02T09:00:00.000Z', record: null, notes: null, transcriptionText: null, structuredData: { severity: 'Severe' }, ...words }] })
  const paperOf = async () => onPaper(await readPaperAllergies(chartOf()))
  beforeEach(() => {
    older.on = true
    api.allergies.mockResolvedValue(list([]))
  })

  it('are on the paper, whole, from the version that counts, and never as none recorded', async () => {
    api.importedRecords.mockResolvedValue(answer([record('old-1'), other('Malaria', { diagnosis: 'Malaria' }),
      record('old-3', { title: null, origin: 'patient-provided' }, { allergy_name: 'Sulfa tablets', category: 'Drug' })]))
    expect(lines(await paperOf())).toEqual([
      'Penicillin (severity: Severe; symptoms: rash, swollen lips). Older health record, from a healthcare provider.',
      'Sulfa tablets (category: Drug). Older health record, added by the patient, not checked by a clinician.', 'Ask the patient.'])
    expect(api.importedRecords.mock.calls[0]!.slice(0, 3)).toEqual(['facility-1', 'patient-1', 'direct-care'])
  })

  it('stand beside what clinicians recorded here, which the paper can be dispensed by', async () => {
    api.allergies.mockResolvedValue(list([recorded({ substance: 'Latex' })]))
    api.importedRecords.mockResolvedValue(answer([record('old-1')]))
    expect(lines(await paperOf())).toEqual(['Latex (severe: Anaphylaxis)',
      'Penicillin (severity: Severe; symptoms: rash, swollen lips). Older health record, from a healthcare provider.'])
  })

  const NOT_ALL = 'Older health records couldn’t be loaded when this was printed. They may name allergies. Ask the patient.'
  it.each([
    ['couldn’t be read', () => api.importedRecords.mockRejectedValue(new HidApiError(503, 'x', { code: 'UNAVAILABLE' }))],
    ['were cut short, with none among those read', () => api.importedRecords.mockResolvedValue(answer([other('Malaria')], 1))],
    ['came without how many they may be', () => api.importedRecords.mockResolvedValue({ importedRecords: [other('Malaria')] })],
    ['came with a limit that is none', () => api.importedRecords.mockResolvedValue(answer([other('Malaria')], '50'))],
  ])('that %s: the paper says so, never that none is recorded', async (_what, arrange) => {
    arrange()
    expect(lines(await paperOf())).toEqual([`Allergies: ${NOT_ALL}`])
    cleanup()
    api.allergies.mockResolvedValue(list([recorded()]))
    expect(lines(await paperOf())).toEqual(['Penicillin (severe: Anaphylaxis)', NOT_ALL])
  })

  it('aren’t asked for where this build shows none, nor printed alone where the allergies’ own list couldn’t be read', async () => {
    api.allergies.mockRejectedValue(new HidApiError(503, 'x', { code: 'UNAVAILABLE' }))
    api.importedRecords.mockResolvedValue(answer([record('old-1')]))
    expect(lines(await paperOf())).toEqual([`Allergies: ${NOT_LOADED}`])
    older.on = false
    api.allergies.mockResolvedValue(list([]))
    expect(await readPaperAllergies(chartOf())).toEqual({ state: 'shown', recorded: [], reported: null })
    expect(api.importedRecords).toHaveBeenCalledTimes(1)
  })

  it('says none is recorded once they were read too and name none', async () => {
    api.importedRecords.mockResolvedValue(answer([other('Malaria', { diagnosis: 'Malaria', allergies: '' }, { notes: 'Fever for three days' })]))
    expect(lines(await paperOf())).toEqual(['Allergies: No allergies recorded. Ask the patient.'])
    expect(olderAllergies(answer([]) as never)).toEqual({ older: [] })
  })

  it('that were cut short with one among those read: it is named, and the paper says that there may be more', async () => {
    const MORE = 'Not all older health records could be loaded when this was printed. They may name more allergies. Ask the patient.'
    api.importedRecords.mockResolvedValue(answer([record('old-1'), other('Malaria')], 2))
    const OLD = 'Penicillin (severity: Severe; symptoms: rash, swollen lips). Older health record, from a healthcare provider.'
    expect(lines(await paperOf())).toEqual([OLD, MORE])
    cleanup()
    api.allergies.mockResolvedValue(list([recorded({ substance: 'Latex' })]))
    expect(lines(await paperOf())).toEqual(['Latex (severe: Anaphylaxis)', OLD, MORE])
    cleanup()
    api.importedRecords.mockResolvedValue(answer([record('old-1'), other('Malaria')], 3))
    expect(lines(await paperOf())).not.toContain(MORE)
    cleanup()
    api.importedRecords.mockResolvedValue(answer([record('old-1'), other('Malaria')], 0))
    expect(lines(await paperOf())).toContain(MORE)
  })

  it.each([
    ['written with it', { notes: 'Swollen face at the clinic in Ikeja', record: 'Notes\n\nSwollen face at the clinic in Ikeja' }, 'severity: Severe; notes: Swollen face at the clinic in Ikeja'],
    ['spoken with it, kept only in the whole record', { notes: 'Itching', record: 'Notes\n\nItching\n\nAudio to text note\n\nShe could not breathe after the injection' }, 'severity: Severe; notes: Itching; She could not breathe after the injection'],
    ['spoken with it, kept on their own', { transcriptionText: 'She could not breathe', record: 'Audio to text note\n\nshe could  not breathe' }, 'severity: Severe; notes: She could not breathe'],
    ['the name again', { notes: 'penicillin', record: 'Notes\n\nPenicillin' }, 'severity: Severe'],
    ['the old form’s own words for none', { notes: 'No additional notes provided.', record: 'No additional notes provided.' }, 'severity: Severe'],
  ])('come with the words %s, each once', async (_what, words, said) => {
    api.importedRecords.mockResolvedValue(answer([noted(words)]))
    expect(lines(await paperOf())[0]).toBe(`Penicillin (${said}). Older health record, from a healthcare provider.`)
  })

  const MENTIONS = 'Another older health record mentions allergies. Ask the patient.'
  it.each([
    ['its title', other('HIV clinic: allergy to nevirapine')],
    ['a detail', other('Clinic letter', { remarks: { seen: ['Rash', 'ALLERGIC to sulfa'] } })],
    ['the name of a detail', other('Clinic letter', { known_allergies: ['Penicillin'] })],
    ['its notes', other('Clinic letter', null, { notes: 'Allergic to penicillin' })],
    ['its transcript', other('Clinic letter', null, { transcriptionText: 'the patient has an allergy' })],
    ['the whole record', other('Clinic letter', null, { record: 'Audio to text note\n\nallergic to penicillin' })],
    ['more than that there is none', other('Clinic letter', null, { notes: 'No known allergies but a rash with sulfa' })],
  ])('that stand in a record of another kind, in %s: one fixed line, never what the record is, nor that none is recorded', async (_where, item) => {
    api.importedRecords.mockResolvedValue(answer([item]))
    const part = await paperOf()
    expect(lines(part)).toEqual([`Allergies: ${MENTIONS}`])
    cleanup()
    api.allergies.mockResolvedValue(list([recorded()]))
    api.importedRecords.mockResolvedValue(answer([record('old-1'), item, { ...other('Another letter', { allergy: 'Penicillin' }), id: 'other-3' }]))
    expect(lines(await paperOf())).toEqual(['Penicillin (severe: Anaphylaxis)', 'Penicillin (severity: Severe; symptoms: rash, swollen lips). Older health record, from a healthcare provider.', MENTIONS])
  })

  it('aren’t mentioned by a record that only says there are none', async () => {
    api.importedRecords.mockResolvedValue(answer([other('Clinic letter', { allergies: 'NKDA', drug_allergy: 'None' }, { notes: 'No known allergies.', record: 'Notes\n\nNo known allergies.' })]))
    expect(lines(await paperOf())).toEqual(['Allergies: No allergies recorded. Ask the patient.'])
  })

  it('mentioned in one of a list that was cut short: the paper says both', async () => {
    api.importedRecords.mockResolvedValue(answer([other('Clinic letter', { allergies: 'Penicillin' })], 1))
    expect(lines(await paperOf())).toEqual([MENTIONS, 'Not all older health records could be loaded when this was printed. They may name more allergies. Ask the patient.'])
  })
})

describe('reading them for a paper', () => {
  it('reads this patient’s, at this hospital', async () => {
    api.allergies.mockResolvedValue(list([recorded()]))
    expect(await readPaperAllergies(chartOf())).toEqual({ state: 'shown', recorded: [{ id: 'al-1', line: 'Penicillin (severe: Anaphylaxis)' }], reported: null })
    expect(api.allergies.mock.calls[0]!.slice(0, 2)).toEqual(['facility-1', 'patient-1'])
  })

  it.each([
    ['refused', () => api.allergies.mockRejectedValue(new HidApiError(403, 'x', { code: 'PERMISSION_DENIED' }))],
    ['not served', () => api.allergies.mockRejectedValue(new HidApiError(404, 'x', { code: 'NOT_FOUND' }))],
    ['down', () => api.allergies.mockRejectedValue(new HidApiError(503, 'x', { code: 'UNAVAILABLE' }))],
    ['no connection', () => api.allergies.mockRejectedValue(new TypeError('Failed to fetch'))],
    ['an answer that can’t be read whole', () => api.allergies.mockRejectedValue(new Error('The allergies could not be read.'))],
  ])('never fails: %s is "couldn’t be loaded"', async (_what, arrange) => {
    arrange()
    expect(await readPaperAllergies(chartOf())).toEqual({ state: 'unread' })
  })

  it.each([
    ['without the right to read them', { can: (permission: string) => permission !== 'ehr.note.read' }],
    ['in emergency access', { purpose: 'emergency' as const }],
  ])('asks for nothing %s', async (_what, overrides) => {
    expect(await readPaperAllergies(chartOf(overrides as Partial<Chart>))).toEqual({ state: 'unread' })
    expect(api.allergies).not.toHaveBeenCalled()
  })

  /** A read with no answer: how long until the paper prints without it, with the page as `during` leaves it. */
  async function waitsFor(during: (read: () => PaperAllergies | null) => Promise<void>) {
    vi.useFakeTimers()
    api.allergies.mockImplementation(() => new Promise(() => {}))
    let read: PaperAllergies | null = null
    void readPaperAllergies(chartOf()).then(value => { read = value })
    await during(() => read)
    expect(read).toEqual({ state: 'unread' })
    expect((api.allergies.mock.calls[0]![2] as AbortSignal).aborted).toBe(true)
  }

  it('waits eight seconds and no longer, and stops the read', () => waitsFor(async read => {
    await vi.advanceTimersByTimeAsync(PAPER_ALLERGIES_MS - 1)
    expect(read()).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
  }))

  it('waits longer behind the paper’s own tab, where a read may be held until someone is back', () => waitsFor(async read => {
    look('hidden')
    await vi.advanceTimersByTimeAsync(PAPER_ALLERGIES_AWAY_MS - 1)
    expect(read()).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
  }))

  it('gives a read eight seconds from the return to the page', () => waitsFor(async read => {
    look('hidden')
    await vi.advanceTimersByTimeAsync(PAPER_ALLERGIES_AWAY_MS - 1_000)
    look('visible')
    await vi.advanceTimersByTimeAsync(PAPER_ALLERGIES_MS - 1)
    expect(read()).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
  }))
})

describe('the papers that wait for them', () => {
  type Papers = Partial<Record<AllergyPaper, PaperNow>>
  interface Job extends PrintJob { readonly kind: string; readonly finish: () => void; readonly tell: (what: PdfLost) => void }
  let jobs: Job[]
  /** What was printed, in order: which paper, and its words then. */
  let printed: string[]
  /** The ones let go while their PDF was made. */
  let dropped: string[]
  let answers: Array<(value: AllergyList) => void>
  let inTab: boolean
  /** Whether the paper's tab has been closed. */
  let tabClosed: boolean
  const ready = (words: string, unsure = false): PaperNow => ({ state: 'ready', unsure, paper: allergies => `${words}, ${allergies.state}` })

  beforeEach(() => {
    jobs = []
    printed = []
    dropped = []
    answers = []
    inTab = false
    tabClosed = false
    startPrint.mockImplementation(({ kind }: { kind: string }): Job => {
      let end = () => {}
      let told: (what: PdfLost) => void = () => {}
      let making = false
      const drop = () => {
        if (!making) return false
        dropped.push(kind)
        end()
        return true
      }
      const job: Job = { kind, inTab, finish: () => end(), tell: what => told(what), cancel: vi.fn(), ...(inTab ? { tabClosed: () => tabClosed, drop } : {}),
        run: vi.fn((root: Element | null, done: () => void, tell?: (what: PdfLost) => void) => {
          printed.push(`${kind}: ${root?.textContent}`)
          making = true
          end = () => { making = false; done() }
          told = what => tell?.(what)
          return () => {}
        }) }
      jobs.push(job)
      return job
    })
    api.allergies.mockImplementation(() => new Promise(done => { answers.push(done) }))
  })
  // Signed out: nothing waits, or is said, in the next test.
  afterEach(() => {
    cleanup()
    closePrintTabs()
  })

  function Page({ chart = chartOf(), subject = 'visit-1', papers }: { chart?: Chart; subject?: string; papers: Papers }) {
    const { press, waits, status, area } = usePapers(chart, subject, papers)
    return <>
      {(['prescription', 'discharge'] as const).map(kind =>
        <button key={kind} type="button" aria-disabled={waits(kind) || undefined} onClick={() => { press(kind) }}>{kind}</button>)}
      <p role="status">{status}</p>
      {area}
    </>
  }
  const press = (kind: AllergyPaper) => { fireEvent.click(screen.getByRole('button', { name: kind })) }
  const says = () => screen.getByRole('status').textContent
  const answer = async (at = answers.length - 1) => { await act(async () => { answers[at]!(list([recorded()])) }) }
  const finish = (at: number) => { act(() => { jobs[at]!.finish() }) }

  it('starts in the press, says so, and prints once; a second press meanwhile does nothing', async () => {
    render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
    press('prescription')
    // A browser opens the paper's tab only in the press itself.
    expect([jobs.length, answers.length, says()]).toEqual([1, 1, GETTING_READY])
    press('prescription')
    expect([jobs.length, answers.length, printed.length]).toEqual([1, 1, 0])
    await answer()
    expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
    expect(jobs[0]!.cancel).not.toHaveBeenCalled()
    expect(says()).toBe('')
    finish(0)
    // The next press reads them again.
    press('prescription')
    expect(answers).toHaveLength(2)
  })

  it('reads the allergies in the press of a paper still waiting for its parts, not after them', async () => {
    const view = render(<Page papers={{ discharge: { state: 'reading' } }} />)
    press('discharge')
    expect([jobs.length, answers.length]).toEqual([1, 1])
    await answer()
    expect(printed).toEqual([])
    expect(says()).toBe(GETTING_READY)
    view.rerender(<Page papers={{ discharge: ready('Fever') }} />)
    expect(printed).toEqual(['Discharge summary: Fever, shown'])
  })

  it('prints one after the other, each once, whichever is ready first', async () => {
    const view = render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: { state: 'reading' } }} />)
    press('discharge')
    press('prescription')
    press('discharge')
    expect(jobs.map(job => job.kind)).toEqual(['Discharge summary', 'Prescription'])
    await answer(0)
    await answer(1)
    expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
    view.rerender(<Page papers={{ prescription: ready('Amoxicillin'), discharge: ready('Fever') }} />)
    // The first is on the page still.
    expect(printed).toHaveLength(1)
    finish(1)
    expect(printed).toEqual(['Prescription: Amoxicillin, shown', 'Discharge summary: Fever, shown'])
  })

  /** The page prints itself, and the browser says nothing of it; what each window.print() would put on paper. */
  function silentPage(): string[][] {
    const out: string[][] = []
    vi.useFakeTimers()
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(window, 'print').mockImplementation(() => { out.push([...document.querySelectorAll('[data-clinical-print]')].map(item => item.textContent ?? '')) })
    startPrint.mockImplementation(pagePrints)
    return out
  }
  const seconds = (count: number) => act(async () => { await vi.advanceTimersByTimeAsync(count * 1_000) })

  it('says so when the browser refuses to print one, takes it off the page, and goes on to the next', async () => {
    const out = silentPage()
    render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: ready('Fever') }} />)
    press('prescription')
    press('discharge')
    await answer(0)
    await answer(1)
    // The other waits.
    expect([out, says()]).toEqual([[['Amoxicillin, shown']], GETTING_READY])
    await seconds(3)
    expect([out, says()]).toEqual([[['Amoxicillin, shown'], ['Fever, shown']], refusedText('prescription')])
    act(() => { window.dispatchEvent(new Event('beforeprint')); window.dispatchEvent(new Event('afterprint')) })
    expect(document.querySelector('[data-clinical-print]')).toBeNull()
    press('prescription')
    expect(says()).toBe(GETTING_READY)
  })

  it('leaves one in a phone’s dialog for as long as that is open: the next one waits', async () => {
    const out = silentPage()
    render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: ready('Fever') }} />)
    press('prescription')
    press('discharge')
    await answer(0)
    window.dispatchEvent(new Event('beforeprint'))
    await answer(1)
    await seconds(60)
    expect([out, document.querySelector('[data-clinical-print]')?.textContent, says()]).toEqual([[['Amoxicillin, shown']], 'Amoxicillin, shown', GETTING_READY])
    act(() => { window.dispatchEvent(new Event('afterprint')) })
    expect(out).toEqual([['Amoxicillin, shown'], ['Fever, shown']])
  })

  it('prints what the page holds once all is read: a part read again after a change is waited for', async () => {
    const view = render(<Page papers={{ prescription: ready('Amoxicillin 250 mg') }} />)
    press('prescription')
    view.rerender(<Page papers={{ prescription: { state: 'reading' } }} />)
    await answer()
    expect(printed).toEqual([])
    view.rerender(<Page papers={{ prescription: ready('Amoxicillin 500 mg') }} />)
    expect(printed).toEqual(['Prescription: Amoxicillin 500 mg, shown'])
  })

  it.each([
    ['is no longer active', { state: 'not', why: NOT_PRINTED_OVER } as PaperNow, NOT_PRINTED_OVER],
    ['may have changed and couldn’t be read again', ready('Amoxicillin', true), NOT_PRINTED_UNSURE],
    ['can’t be made, as the page says already', { state: 'not' } as PaperNow, ''],
  ])('drops one that %s by then, and says so', async (_what, now, words) => {
    const view = render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
    press('prescription')
    view.rerender(<Page papers={{ prescription: { state: 'reading' } }} />)
    view.rerender(<Page papers={{ prescription: now }} />)
    expect(jobs[0]!.cancel).toHaveBeenCalledTimes(1)
    await answer()
    expect(printed).toEqual([])
    expect(says()).toBe(words)
    expect(screen.getByRole('button', { name: 'prescription' }).getAttribute('aria-disabled')).toBeNull()
  })

  it('prints one pressed when it may have changed: as the page shows it', async () => {
    render(<Page papers={{ prescription: ready('Amoxicillin', true) }} />)
    press('prescription')
    await answer()
    expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
  })

  it('opens and reads nothing for one that can’t be printed', () => {
    render(<Page papers={{ discharge: { state: 'not' } }} />)
    press('discharge')
    expect([jobs.length, answers.length, says()]).toEqual([0, 0, ''])
  })

  describe('once its page is left', () => {
    it.each([
      ['another patient is open', (view: ReturnType<typeof render>) => view.rerender(<Page chart={chartOf({ patientId: 'patient-2' })} papers={{ prescription: ready('Metformin') }} />)],
      ['the page is gone', (view: ReturnType<typeof render>) => view.unmount()],
    ])('prints as the page held it, when %s: never another patient’s, and never one of which a part is missing', async (_what, leave) => {
      const view = render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: { state: 'reading' } }} />)
      press('prescription')
      press('discharge')
      act(() => { leave(view) })
      expect(jobs.map(job => vi.mocked(job.cancel).mock.calls.length)).toEqual([0, 1])
      expect(printed).toEqual([])
      await answer(0)
      await answer(1)
      expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
      finish(0)
      await act(async () => {})
      expect(document.querySelector('[data-clinical-print]')).toBeNull()
    })

    it('drawn again as a side drawer closes: it still says so, a second press does nothing, and it prints once', async () => {
      render(<Page key="before" papers={{ prescription: ready('Amoxicillin') }} />).unmount()
      const page = render(<Page key="1" papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      page.rerender(<Page key="2" papers={{ prescription: { state: 'reading' } }} />)
      expect(says()).toBe(GETTING_READY)
      expect(screen.getByRole('button', { name: 'prescription' }).getAttribute('aria-disabled')).toBe('true')
      press('prescription')
      expect([jobs.length, answers.length]).toEqual([1, 1])
      await answer()
      expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
      expect(says()).toBe('')
    })

    it.each([
      ['a part of it was still being read', { state: 'reading' } as PaperNow, NOT_PRINTED_LEFT],
      ['it may have changed since the press', ready('Amoxicillin', true), NOT_PRINTED_UNSURE],
    ])('isn’t printed where %s: the next page of the patient says so, and no other patient’s', async (_what, last, words) => {
      const view = render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      view.rerender(<Page papers={{ prescription: last }} />)
      view.rerender(<Page key="other" chart={chartOf({ patientId: 'patient-2' })} papers={{ prescription: ready('Metformin') }} />)
      expect(says()).toBe('')
      // Dropped while its page was there still, that page said it.
      if (last.state === 'ready') return
      view.rerender(<Page key="again" papers={{ prescription: ready('Amoxicillin') }} />)
      expect(says()).toBe(words)
      await answer(0)
      expect(printed).toEqual([])
      press('prescription')
      expect(says()).toBe(GETTING_READY)
    })

    it('prints nothing once the session is over, and takes off the page what was printing', async () => {
      const view = render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: ready('Fever') }} />)
      press('prescription')
      press('discharge')
      view.unmount()
      await answer(0)
      expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
      expect(document.querySelectorAll('[data-clinical-print]')).toHaveLength(1)
      await act(async () => { closePrintTabs() })
      expect(document.querySelector('[data-clinical-print]')).toBeNull()
      await answer(1)
      expect(printed).toHaveLength(1)
      expect(jobs[1]!.cancel).toHaveBeenCalled()
    })

    it('waits for the locked screen to go, and prints nothing for another account', async () => {
      setStaffSessionActor('actor-1')
      setStaffSessionReady(false)
      const view = render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: ready('Fever') }} />)
      press('prescription')
      view.unmount()
      await answer()
      expect(printed).toEqual([])
      await act(async () => { setStaffSessionReady(true) })
      expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
      finish(0)
      const next = render(<Page papers={{ discharge: ready('Fever') }} />)
      press('discharge')
      next.unmount()
      setStaffSessionActor('actor-2')
      await answer()
      expect(printed).toHaveLength(1)
    })

    // As staff/App.tsx does it: the prints are closed first, then the session is changed, and only then does the page go.
    it.each([
      ['they sign out', () => { startStaffSessionGeneration(); setStaffSessionActor(null) }],
      ['another account signs in', () => { startStaffSessionGeneration(); setStaffSessionActor('actor-2'); setStaffSessionReady(true) }],
      ['the same account signs in again', () => { startStaffSessionGeneration(); setStaffSessionReady(true) }],
    ])('prints nothing of what waited when %s', async (_what, change) => {
      setStaffSessionActor('actor-1')
      setStaffSessionReady(true)
      const view = render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: ready('Fever') }} />)
      press('prescription')
      press('discharge')
      act(() => { closePrintTabs() })
      expect(jobs.map(job => vi.mocked(job.cancel).mock.calls.length)).toEqual([1, 1])
      change()
      view.unmount()
      await answer(0)
      await answer(1)
      expect(printed).toEqual([])
    })

    it.each([['the page goes', true], ['the page is drawn again', false]])('prints nothing for a session that is over where %s before the prints are closed', async (_what, goes) => {
      setStaffSessionActor('actor-1')
      setStaffSessionReady(true)
      const view = render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      startStaffSessionGeneration()
      setStaffSessionActor(goes ? null : 'actor-2')
      setStaffSessionReady(true)
      if (goes) view.unmount()
      else view.rerender(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      await answer()
      expect(printed).toEqual([])
      expect(jobs[0]!.cancel).toHaveBeenCalled()
    })

    it('goes from the page when the browser refuses to print it, says so where it was asked for, and leaves nothing for another patient’s paper to print with', async () => {
      const out = silentPage()
      const papers = { prescription: ready('Amoxicillin'), discharge: ready('Fever') }
      const view = render(<Page papers={papers} />)
      press('prescription')
      press('discharge')
      view.unmount()
      await answer(0)
      await answer(1)
      // The first is printed; the second is refused.
      await act(async () => { window.dispatchEvent(new Event('beforeprint')); window.dispatchEvent(new Event('afterprint')) })
      expect([out, document.querySelectorAll('[data-clinical-print]').length]).toEqual([[['Amoxicillin, shown'], ['Fever, shown']], 1])
      // Another patient's paper, by then.
      const next = render(<Page chart={chartOf({ patientId: 'patient-2' })} subject="visit-2" papers={{ discharge: ready('Asthma') }} />)
      expect(says()).toBe('')
      press('discharge')
      await answer(2)
      await seconds(3)
      expect(out.slice(2)).toEqual([['Asthma, shown']])
      next.unmount()
      render(<Page papers={papers} />)
      expect(says()).toBe('Discharge summary not printed. Print it again.')
      await seconds(3)
      expect(document.querySelector('[data-clinical-print]')).toBeNull()
    })

    it.each<['prescription' | 'discharge', string]>([['prescription', ''], ['discharge', 'Prescription not printed. Print it again.']])('refused after its page was left, and the %s printed on the page opened again: it says only what is true', async (kind, words) => {
      const out = silentPage()
      const papers = { prescription: ready('Amoxicillin'), discharge: ready('Fever') }
      const view = render(<Page papers={papers} />)
      press('prescription')
      view.unmount()
      await answer(0)
      expect(out).toEqual([['Amoxicillin, shown']])
      render(<Page papers={papers} />)
      vi.mocked(window.print).mockImplementation(() => { window.dispatchEvent(new Event('beforeprint')); window.dispatchEvent(new Event('afterprint')) })
      press(kind)
      await answer(1)
      // The first is over by then, and the second has printed.
      await seconds(3)
      expect([says(), document.querySelector('[data-clinical-print]')]).toEqual([words, null])
    })

    it('is off the page before a receipt prints, which it would hide', async () => {
      silentPage()
      const view = render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      view.unmount()
      await answer()
      expect(document.querySelector('[data-clinical-print]')).not.toBeNull()
      const receipt = document.body.appendChild(document.createElement('section'))
      const beside: number[] = []
      vi.mocked(window.print).mockImplementation(() => { beside.push(document.querySelectorAll('[data-clinical-print]').length) })
      act(() => { pagePrints({ size: 'slip', kind: 'Receipt' }).run(receipt, () => {}) })
      expect(beside).toEqual([0])
      await seconds(3)
      receipt.remove()
    })
  })

  it('prints in turn with a page over it: two that are ready at the same moment never come out together', async () => {
    const both = render(<><Page papers={{ discharge: ready('Fever') }} /><Page subject="rx-1" papers={{ prescription: ready('Amoxicillin') }} /></>)
    fireEvent.click(both.getAllByRole('button', { name: 'discharge' })[0]!)
    fireEvent.click(both.getAllByRole('button', { name: 'prescription' })[1]!)
    await act(async () => { for (const give of answers) give(list([recorded()])) })
    expect(printed).toHaveLength(1)
    finish(printed[0]!.startsWith('Discharge') ? 0 : 1)
    expect(printed).toHaveLength(2)
  })

  it.each([['here', false], ['once its page is left', true]])('isn’t printed when a medicine on it is changed on another page while it waits %s', async (_what, left) => {
    const of = (id: string): PaperNow => ({ ...ready('Amoxicillin') as Extract<PaperNow, { state: 'ready' }>, medicines: [id] })
    const view = render(<Page papers={{ prescription: of('rx-1') }} />)
    press('prescription')
    if (left) view.rerender(<Page key="again" papers={{ prescription: of('rx-1') }} />)
    act(() => { medicineMayHaveChanged('rx-2') })
    expect(says()).toBe(GETTING_READY)
    act(() => { medicineMayHaveChanged('rx-1') })
    expect(says()).toBe(NOT_PRINTED_CHANGED)
    await answer()
    expect(printed).toEqual([])
    // Drawn again as the drawer closes, the page still says so.
    view.rerender(<Page key="closed" papers={{ prescription: of('rx-1') }} />)
    expect(says()).toBe(NOT_PRINTED_CHANGED)
  })

  it('isn’t printed when a medicine is changed while another part of the paper is still read: it may be on it', async () => {
    const view = render(<Page papers={{ discharge: { state: 'reading' } }} />)
    press('discharge')
    act(() => { medicineMayHaveChanged('rx-1') })
    expect(says()).toBe(NOT_PRINTED_CHANGED)
    view.rerender(<Page papers={{ discharge: ready('Amoxicillin') }} />)
    await answer()
    expect(printed).toEqual([])
  })

  it('isn’t printed once the visit was changed as a whole, where its page was left; its own page knows by itself', async () => {
    const view = render(<Page papers={{ discharge: ready('Fever') }} />)
    press('discharge')
    act(() => { medicineMayHaveChanged(['rx-1'], { on: 'visit-1' }) })
    expect(says()).toBe(GETTING_READY)
    view.rerender(<Page key="again" papers={{ discharge: ready('Fever') }} />)
    act(() => { medicineMayHaveChanged(['rx-1'], { on: 'visit-2' }) })
    expect(says()).toBe(GETTING_READY)
    act(() => { medicineMayHaveChanged(['rx-1'], { on: 'visit-1' }) })
    expect(says()).toBe(NOT_PRINTED_VISIT_CHANGED)
    await answer()
    expect(printed).toEqual([])
  })

  it('leaves its own paper to the prescription’s page, which reads it again', async () => {
    render(<Page subject="rx-1" papers={{ prescription: { ...ready('Amoxicillin') as Extract<PaperNow, { state: 'ready' }>, medicines: ['rx-1'] } }} />)
    press('prescription')
    act(() => { medicineMayHaveChanged('rx-1') })
    expect(says()).toBe(GETTING_READY)
  })

  it('no longer says to open the page again once it can print: "Try again" has read it', () => {
    const view = render(<Page papers={{ prescription: { state: 'not', why: NOT_PRINTED_UNREAD } }} />)
    press('prescription')
    expect(says()).toBe(NOT_PRINTED_UNREAD)
    view.rerender(<Page papers={{ prescription: ready('Amoxicillin') }} />)
    expect(says()).toBe('Not printed. Print it again.')
    press('prescription')
    view.rerender(<Page papers={{ prescription: { state: 'not', why: NOT_PRINTED_UNREAD } }} />)
    expect(says()).toBe(NOT_PRINTED_UNREAD)
    view.rerender(<Page papers={{ prescription: ready('Amoxicillin') }} />)
    expect(says()).toBe('Not printed. Print it again.')
    view.rerender(<Page papers={{ prescription: { state: 'not', why: NOT_PRINTED_OVER } }} />)
    expect(says()).toBe(NOT_PRINTED_OVER)
  })

  it('doesn’t say to print it again once nothing is left to print', async () => {
    const paper: PaperNow = { ...ready('Amoxicillin') as Extract<PaperNow, { state: 'ready' }>, medicines: ['rx-1'] }
    const view = render(<Page papers={{ prescription: paper }} />)
    press('prescription')
    act(() => { medicineMayHaveChanged('rx-1') })
    expect(says()).toBe(NOT_PRINTED_CHANGED)
    view.rerender(<Page papers={{ prescription: { state: 'reading' } }} />)
    expect(says()).toBe(NOT_PRINTED_CHANGED)
    view.rerender(<Page papers={{ prescription: { state: 'not', why: NOT_PRINTED_OVER } }} />)
    expect(says()).toBe(NOT_PRINTED_OVER)
    // Another paper's state says nothing about this one.
    view.rerender(<Page papers={{ prescription: paper, discharge: { state: 'not', why: NOT_PRINTED_VISIT_UNSURE } }} />)
    expect(says()).toBe(NOT_PRINTED_CHANGED)
  })

  it('says why the summary of a changed visit isn’t printed', async () => {
    const view = render(<Page papers={{ discharge: ready('Draft') }} />)
    press('discharge')
    view.rerender(<Page papers={{ discharge: { ...ready('Draft', true) as Extract<PaperNow, { state: 'ready' }>, unsureWhy: NOT_PRINTED_VISIT_UNSURE } }} />)
    expect(says()).toBe(NOT_PRINTED_VISIT_UNSURE)
  })

  describe('in its own tab', () => {
    beforeEach(() => { inTab = true })

    it('says so once the tab is closed before the paper is ready, and opens another at the next press', async () => {
      render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      act(() => { look('hidden') })
      tabClosed = true
      act(() => { look('visible') })
      expect(says()).toBe(NOT_PRINTED_CLOSED)
      tabClosed = false
      press('prescription')
      expect([jobs.length, says()]).toEqual([2, GETTING_READY])
      await answer(0)
      expect(printed).toEqual([])
      await answer(1)
      expect(printed).toHaveLength(1)
    })

    it('opens another at a press before the page has noticed that the first was closed', () => {
      render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      press('prescription')
      expect(jobs).toHaveLength(1)
      tabClosed = true
      press('prescription')
      expect(jobs).toHaveLength(2)
    })

    it('looks again a moment later, where the browser says late that it is closed', async () => {
      vi.useFakeTimers()
      render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      act(() => { look('visible') })
      expect(says()).toBe(GETTING_READY)
      tabClosed = true
      await act(async () => { await vi.advanceTimersByTimeAsync(500) })
      expect(says()).toBe(NOT_PRINTED_CLOSED)
    })

    it.each([['here', false], ['once its page is left', true]])('says so where it is closed while the PDF is made %s', async (_what, left) => {
      const view = render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      if (left) view.rerender(<Page key="again" papers={{ prescription: ready('Amoxicillin') }} />)
      await answer()
      act(() => { jobs[0]!.tell('closed'); jobs[0]!.finish() })
      expect(says()).toBe(NOT_PRINTED_CLOSED)
    })

    it.each([
      ['a medicine on it is changed on another page', false, () => { medicineMayHaveChanged('rx-1') }, NOT_PRINTED_CHANGED],
      ['a medicine on it is changed on another page, its own left', true, () => { medicineMayHaveChanged('rx-1') }, NOT_PRINTED_CHANGED],
      ['the visit is changed as a whole', false, () => { medicineMayHaveChanged(['rx-2'], { on: 'visit-1' }) }, NOT_PRINTED_VISIT_CHANGED],
      ['the visit is changed as a whole, its page left', true, () => { medicineMayHaveChanged(['rx-2'], { on: 'visit-1' }) }, NOT_PRINTED_VISIT_CHANGED],
    ])('isn’t shown when %s while the PDF is made', async (_what, left, change, words) => {
      const paper: PaperNow = { ...ready('Amoxicillin') as Extract<PaperNow, { state: 'ready' }>, medicines: ['rx-1'] }
      const view = render(<Page papers={{ prescription: paper }} />)
      press('prescription')
      if (left) view.rerender(<Page key="again" papers={{ prescription: paper }} />)
      await answer()
      expect(printed).toHaveLength(1)
      act(() => { medicineMayHaveChanged(['rx-9'], { on: 'visit-9' }) })
      expect(dropped).toEqual([])
      act(change)
      expect([dropped, says()]).toEqual([['Prescription'], words])
      press('prescription')
      await answer()
      expect(printed).toHaveLength(2)
      // Shown by now: nothing is left to let go.
      finish(jobs.length - 1)
      act(change)
      expect(dropped).toHaveLength(1)
    })

    it('isn’t shown when its own page changes something on it while the PDF is made', async () => {
      const view = render(<Page papers={{ discharge: ready('Fever, in progress') }} />)
      press('discharge')
      await answer()
      view.rerender(<Page papers={{ discharge: { state: 'reading' } }} />)
      expect([dropped, says()]).toEqual([['Discharge summary'], NOT_PRINTED_SINCE])
      view.rerender(<Page papers={{ discharge: ready('Fever, completed') }} />)
      press('discharge')
      await answer()
      expect(printed).toEqual(['Discharge summary: Fever, in progress, shown', 'Discharge summary: Fever, completed, shown'])
    })

    it('doesn’t say that the first was closed once the second press printed it', async () => {
      render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
      press('prescription')
      await answer(0)
      press('prescription')
      expect(jobs).toHaveLength(2)
      act(() => { look('hidden') })
      act(() => { jobs[0]!.tell('closed'); jobs[0]!.finish() })
      await answer(1)
      expect(printed).toHaveLength(2)
      act(() => { look('visible') })
      expect(says()).not.toBe(NOT_PRINTED_CLOSED)
    })

    it('no longer says that it opens there when the page prints it itself, and says so if the browser refuses that', async () => {
      render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: ready('Fever') }} />)
      press('prescription')
      await answer()
      expect(says()).toBe(PAPER_IN_TAB)
      act(() => { jobs[0]!.tell('page') })
      expect(says()).toBe('')
      act(() => { jobs[0]!.tell('refused') })
      expect(says()).toBe('Prescription not printed. Print it again.')
      press('discharge')
      await answer()
      expect(printed).toHaveLength(1)
      finish(0)
      expect(printed).toHaveLength(2)
    })
  })

  it('prints nothing over the locked screen: once the session is back', async () => {
    setStaffSessionActor('actor-1')
    setStaffSessionReady(false)
    render(<Page papers={{ prescription: ready('Amoxicillin') }} />)
    press('prescription')
    await answer()
    expect([printed.length, says()]).toEqual([0, GETTING_READY])
    await act(async () => { setStaffSessionReady(true) })
    expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
  })

  it('makes the paper behind its own tab, which is what puts the page out of view, and says where it is', async () => {
    inTab = true
    setStaffSessionActor('actor-1')
    render(<Page papers={{ prescription: ready('Amoxicillin'), discharge: ready('Fever') }} />)
    press('prescription')
    look('hidden')
    setStaffSessionReady(false)
    await answer()
    expect(printed).toEqual(['Prescription: Amoxicillin, shown'])
    expect(says()).toBe('')
    look('visible')
    await act(async () => { setStaffSessionReady(true) })
    // Its PDF is made from the paper on the page: the next one waits for that, however long.
    press('discharge')
    await answer()
    expect(printed).toHaveLength(1)
    finish(0)
    expect(printed).toHaveLength(2)
    expect(says()).toBe(PAPER_IN_TAB)
  })
})

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabExecution, LabResultRevision, LabWorkItem } from '../../../../staff/api'
import { Results } from '../../../../ehr-blue/departments/laboratory/Results'
import { onPaperOnly } from '../../../../ehr-blue/departments/laboratory/asFile'
import type { SlipLine } from '../../../../ehr-blue/departments/laboratory/labPrint'
import { DEMO_LABORATORY_ID, fakeFacility, renderDept, walkInRequest, walkInRow, type FakeFacility } from '../harness'

/*
 * "Give the result" for a walk-in (laboratory/results/:id): a PDF made on this device and given to its own share list, or saved,
 * and words that say the result is ready. Nothing is sent by Health ID. Every person, number and facility here is made up.
 */
const api = vi.hoisted(() => ({ labWorkItems: vi.fn(), labWalkInRequest: vi.fn(), labAccession: vi.fn(), labExecutions: vi.fn() }))
const session = vi.hoisted(() => ({ facility: undefined as FakeFacility | undefined }))
vi.mock('../../../../staff/api', () => ({ staffApi: api, orderRoutesApi: {} }))
vi.mock('../../../../staff/App', async () => {
  const { staffContext } = await import('../harness')
  return { useStaff: () => staffContext(session.facility) }
})
const paperPdf = vi.hoisted(() => vi.fn<(root: Element, options: { size: string; title: string }) => Promise<Blob>>())
vi.mock('../../../../print/paperPdf', () => ({ paperPdf }))

const REAL_LAB = 'f7000000-0000-4000-8000-0000000000aa'
const MAY = ['lab.work-item.read', 'lab.accession.read', 'lab.execution.read', 'lab.result.share']
const walkIn = walkInRow({ number: 'LR-000121', age: { value: 34, unit: 'years' } })
const item = (overrides: Record<string, unknown> = {}) => ({ id: 'work-item-1', patientId: null, version: 1, status: 'accepted', testName: 'Full blood count',
  accessionId: 'accession-1', accessionNumber: 'ACC/2026 000123', acceptedAt: '2026-10-09T08:00:00.000Z', specimenStatuses: ['received'],
  patient: { fullName: 'Ada Example (fictional)', sex: 'female', dateOfBirth: null, healthIdLast4: null }, walkIn, ...overrides }) as unknown as LabWorkItem
const revision = (overrides: Partial<LabResultRevision> = {}): LabResultRevision => ({ version: 1, resultType: 'numeric', numericValue: 7.1, textValue: null, unit: 'g/dL',
  referenceRange: '12.0-15.5', abnormalFlag: 'low', entrySource: 'manual', verificationStatus: 'verified', releaseStatus: 'released', enteredAt: '2026-10-09T10:00:00.000Z',
  releasedAt: '2026-10-09T12:00:00.000Z', correctionReason: null, ...overrides })
const execution = (of: Partial<LabResultRevision> = {}, name = 'Haemoglobin', id = '1'): LabExecution => ({ id: `execution-${id}`, accessionId: 'accession-1', specimenId: 'specimen-1',
  requestedTestId: `test-${id}`, test: { codeSystem: 'LOINC', code: '718-7', name }, patientId: null as unknown as string, facilityId: DEMO_LABORATORY_ID, status: 'completed', method: null,
  startedAt: '2026-10-09T09:00:00.000Z', completedAt: '2026-10-09T09:30:00.000Z', version: 2, result: { id: `result-${id}`, executionId: `execution-${id}`, status: 'released',
    verificationStatus: 'verified', currentVersion: 1, currentReleasedVersion: 1, revisions: [revision(of)] } }) as LabExecution
const reads = (...executions: LabExecution[]) => api.labExecutions.mockResolvedValue({ items: executions })

/** This device's share list, as it answers; without `share` it has none, and saves. */
function device(share?: (data: ShareData) => Promise<void>) {
  const spy = vi.fn<(data: ShareData) => Promise<void>>(share)
  if (share) Object.defineProperty(navigator, 'share', { configurable: true, value: spy })
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
  return spy
}
const fails = (name: string) => () => Promise.reject(new DOMException('', name))
const saves: string[] = []

async function open(overrides: Record<string, unknown> = {}, facility: Partial<FakeFacility> = {}) {
  session.facility = fakeFacility(MAY, facility)
  api.labWorkItems.mockResolvedValue({ items: [item(overrides)] })
  const view = renderDept(<Results />, { route: '/provider/laboratory/results/work-item-1' })
  await screen.findByRole('heading', { level: 1, name: String(overrides.testName ?? 'Full blood count') })
  await screen.findByRole('button', { name: 'Print' })
  return view
}
const press = async (name: string, where: HTMLElement = document.body) => { await act(async () => { fireEvent.click(within(where).getByRole('button', { name })) }) }
const tick = (name: RegExp | string) => fireEvent.click(screen.getByRole('checkbox', { name }))
const sheet = () => screen.getByRole('dialog')
/** The sheet, with what it asks for ticked. */
async function ready(button = 'Share the file') {
  await press(button)
  tick('Name: Ada Example (fictional)'); tick('Age: 34 y'); tick(/^I read the name/)
}

beforeEach(() => {
  vi.clearAllMocks(); saves.length = 0
  paperPdf.mockImplementation(async () => new Blob(['%PDF-'], { type: 'application/pdf' }))
  api.labAccession.mockResolvedValue({ id: 'accession-1', accessionNumber: 'ACC/2026 000123', workItemId: 'work-item-1', status: 'open',
    specimens: [{ id: 'specimen-1', accessionId: 'accession-1', specimenIdentifier: 'SPC-000123', specimenType: 'Venous blood', status: 'received', version: 2 }] })
  reads(execution())
  api.labWalkInRequest.mockResolvedValue(walkInRequest())
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:demo', revokeObjectURL: () => {} }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saves.push(this.download) })
})
afterEach(() => { for (const name of ['share', 'canShare']) Reflect.deleteProperty(navigator, name); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('the number on the request, which the list doesn’t carry', () => {
  it('shares nothing until it is read, says when it can’t be, and reads it again', async () => {
    device(async () => {})
    api.labWalkInRequest.mockRejectedValueOnce(new Error('offline'))
    await open()
    expect(await screen.findByText('Couldn’t load the number on the request')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Share the file' })).toBeNull()
    // The paper needs no number.
    expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy()
    await press('Try again')
    expect(await screen.findByRole('button', { name: 'Share the file' })).toBeTruthy()
    expect(api.labWalkInRequest).toHaveBeenLastCalledWith(DEMO_LABORATORY_ID, 'lr-1', expect.anything())
  })

  it('keeps the result of somebody whose age nobody knows on paper', async () => {
    device(async () => {})
    await open({ walkIn: walkInRow({ number: 'LR-000121', age: null }) })
    expect(await screen.findByText('On paper only. Hand it to the patient, in private.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Share the file' })).toBeNull()
  })
})

describe('the result as a file', () => {
  it('asks for two checks of the person and the number read back, with nothing ticked before, then opens this device’s share list', async () => {
    const share = device(async () => {})
    await open()
    await press('Share the file')
    expect(sheet().textContent).toContain('Ada Example (fictional)')
    expect(sheet().textContent).toContain('Send it to 0803 123 4567, the number on the request. If they aren’t here, send it to no other number: ask them to come.')
    expect(sheet().textContent).toContain('Anyone who has the file can read it, and it can’t be taken back.')
    const boxes = screen.getAllByRole<HTMLInputElement>('checkbox')
    expect(boxes.map(box => box.checked)).toEqual([false, false, false, false, false])
    expect(boxes.slice(0, 4).map(box => box.labels![0]!.textContent)).toEqual(['Name: Ada Example (fictional)', 'Age: 34 y', 'Phone: 0803 123 4567', 'Request number: LR-000121'])
    tick('Phone: 0803 123 4567')
    await press('Share the file', sheet())
    const said = () => document.getElementById(document.activeElement?.getAttribute('aria-describedby') ?? '')?.textContent
    // To the first one that isn't ticked yet.
    expect([document.activeElement, said()]).toEqual([boxes[0], 'Check two things first.'])
    tick('Phone: 0803 123 4567'); tick(/^Name/)
    await press('Share the file', sheet())
    expect([document.activeElement, said()]).toEqual([boxes[1], 'Check two things first.'])
    tick('Request number: LR-000121')
    expect(screen.queryByText('Check two things first.')).toBeNull()
    await press('Share the file', sheet())
    expect([document.activeElement, said()]).toEqual([boxes[4], 'Read it back to them first.'])
    expect([share.mock.calls.length, paperPdf.mock.calls.length, api.labExecutions.mock.calls.length]).toEqual([0, 0, 1])
    tick('I read the name and the number back to them')
    await press('Share the file', sheet())
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    // Read again first. The file is named by the result's number, never by the person.
    expect(api.labExecutions).toHaveBeenCalledTimes(2)
    expect(share.mock.calls[0]![0].files!.map(file => [file.name, file.type])).toEqual([['Result-ACC-2026-000123.pdf', 'application/pdf']])
    expect(Object.keys(share.mock.calls[0]![0])).toEqual(['files'])
    expect(await screen.findByText(/^The share list was opened at \d\d:\d\d\. Finish sending it in the app you picked\. Health ID can’t see whether it was sent\.$/)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    // The next one is checked anew.
    await press('Share the file')
    expect(screen.getAllByRole<HTMLInputElement>('checkbox').some(box => box.checked)).toBe(false)
  })

  it('is made from the paper that prints, without the Health ID', async () => {
    device(async () => {})
    let paper = ''
    paperPdf.mockImplementation(async root => { paper = root.textContent ?? ''; return new Blob(['%PDF-']) })
    await open()
    await ready()
    await press('Share the file', sheet())
    await waitFor(() => expect(paperPdf).toHaveBeenCalledTimes(1))
    expect(paperPdf.mock.calls[0]![1]).toEqual({ size: 'A4', title: `${session.facility!.name} · Lab result` })
    for (const words of ['Ada Example (fictional)', '34 y · Female', 'Haemoglobin', '7.1 g/dL', 'Low', 'ACC/2026 000123', '9 Oct 2026, 13:00']) expect(paper).toContain(words)
    expect(paper).not.toContain('HID-')
  })

  it('names the last release on the paper, where its tests were released at different times', async () => {
    vi.spyOn(window, 'print').mockImplementation(() => {})
    reads(execution(), execution({ releasedAt: '2026-10-10T08:30:00.000Z' }, 'Platelet count', '2'))
    await open()
    await press('Print')
    await waitFor(() => expect(document.querySelector('[data-lab-print="slip"]')?.textContent).toContain('Released 10 Oct 2026, 09:30'))
  })

  it.each([
    ['corrected since', () => reads(execution({ numericValue: 11.7 })), 'These results have changed since you opened them, so they were not shared. Check them, then press Share the file again.'],
    ['one that can’t be read again', () => api.labExecutions.mockRejectedValue(new Error('offline')), 'The result could not be read again. Nothing was shared.'],
  ])('makes no file of a result %s, and says so on the page', async (_what, now, words) => {
    const share = device(async () => {})
    await open()
    await ready()
    now()
    await press('Share the file', sheet())
    expect(await screen.findByText(words)).toBeTruthy()
    expect(screen.getByText('Not shared')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect([share.mock.calls.length, paperPdf.mock.calls.length]).toEqual([0, 0])
  })

  it('keeps the file ready for a second press where the device asks for one, and says when nothing was picked', async () => {
    let answer: () => Promise<void> = fails('NotAllowedError')
    const share = device(() => answer())
    await open()
    await ready()
    await press('Share the file', sheet())
    expect(await within(sheet()).findByText('The file is ready. Press Share the file again.')).toBeTruthy()
    // The button was off while the file was made: the focus is on the answer, just before the buttons.
    expect(document.activeElement?.textContent).toBe('The file is ready. Press Share the file again.')
    answer = fails('AbortError')
    await press('Share the file', sheet())
    expect(await within(sheet()).findByText('Nothing was shared. Press Share the file to try again.')).toBeTruthy()
    // Neither read nor made again for the second press.
    expect([share.mock.calls.length, paperPdf.mock.calls.length, api.labExecutions.mock.calls.length]).toEqual([2, 1, 2])
    expect(screen.queryByText(/The share list was opened/)).toBeNull()
    // A list closed without a pick may have been open for long: the next press reads again.
    reads()
    await press('Share the file', sheet())
    expect(await screen.findByText('Not shared')).toBeTruthy()
    expect([share.mock.calls.length, paperPdf.mock.calls.length, api.labExecutions.mock.calls.length]).toEqual([2, 1, 3])
  })

  it('reads the result again where the second press comes late, and where the sheet was closed between', async () => {
    const share = device(fails('NotAllowedError'))
    await open()
    await ready()
    await press('Share the file', sheet())
    expect(await within(sheet()).findByText('The file is ready. Press Share the file again.')).toBeTruthy()
    const later = Date.now() + 61_000
    vi.spyOn(Date, 'now').mockImplementation(() => later)
    await press('Share the file', sheet())
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2))
    expect([paperPdf.mock.calls.length, api.labExecutions.mock.calls.length]).toEqual([2, 3])
    await press('Cancel', sheet())
    await ready()
    await press('Share the file', sheet())
    await waitFor(() => expect(share).toHaveBeenCalledTimes(3))
    expect([paperPdf.mock.calls.length, api.labExecutions.mock.calls.length]).toEqual([3, 4])
  })

  it('closes the sheet where the page shows another result by then, and never shares what nobody looked at', async () => {
    const share = device(async () => {})
    vi.spyOn(window, 'print').mockImplementation(() => {})
    await open()
    let answer: (value: unknown) => void = () => {}
    api.labExecutions.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    await press('Print')
    await ready()
    await act(async () => { answer({ items: [execution({ numericValue: 2.1, abnormalFlag: 'critical_candidate' })] }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText(/^Needs a doctor now: on paper, and call the patient\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Share the file' })).toBeNull()
    expect([share.mock.calls.length, paperPdf.mock.calls.length]).toEqual([0, 0])
  })

  it.each([
    ['while it is read', () => { let go = () => {}; api.labExecutions.mockReturnValueOnce(new Promise(resolve => { go = () => resolve({ items: [execution()] }) })); return () => go() }],
    ['while the file is made', () => { let go = () => {}; paperPdf.mockReturnValueOnce(new Promise(resolve => { go = () => resolve(new Blob(['%PDF-'])) })); return () => go() }],
  ])('shares nothing where the page is left %s', async (_when, hold) => {
    const share = device(async () => {})
    const view = await open()
    await ready()
    const go = hold()
    await press('Share the file', sheet())
    view.unmount()
    await act(async () => { go() })
    expect(share).not.toHaveBeenCalled()
  })

  it('takes one press at a time, and lets the sheet be closed while the share list is open', async () => {
    let shared = () => {}
    const share = device(() => new Promise<void>(resolve => { shared = resolve }))
    await open()
    await ready()
    const button = within(sheet()).getByRole('button', { name: 'Share the file' })
    fireEvent.click(button); fireEvent.click(button)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(api.labExecutions).toHaveBeenCalledTimes(2)
    await press('Cancel', sheet())
    expect(screen.queryByRole('dialog')).toBeNull()
    await ready()
    await act(async () => { shared() })
    // The first list's answer is said, and the sheet opened since stays.
    expect(screen.getByText(/^The share list was opened at/)).toBeTruthy()
    expect(sheet()).toBeTruthy()
  })

  it('offers the button again only where it is still there', async () => {
    device(async () => {})
    await open()
    await ready()
    reads(execution({ abnormalFlag: 'critical_candidate' }))
    await press('Share the file', sheet())
    expect(await screen.findByText('These results have changed since you opened them, so they were not shared. Check them.')).toBeTruthy()
  })

  it('says on the file where a letter of the result is missing', async () => {
    device(async () => {})
    let line: HTMLElement | null = null
    paperPdf.mockImplementation(async root => { line = root.querySelector('[data-pdf-lost]'); return new Blob(['%PDF-']) })
    await open()
    await ready()
    await press('Share the file', sheet())
    await waitFor(() => expect(line?.dataset.pdfLost).toBe('Letters or signs that couldn’t be printed show as “?”. Ask the laboratory.'))
    expect(line!.textContent).toBe('')
  })

  it('says when the file couldn’t be made', async () => {
    device(async () => {})
    paperPdf.mockRejectedValue(new Error('no'))
    await open()
    await ready()
    await press('Share the file', sheet())
    expect(await within(sheet()).findByText('The file could not be made. Check your internet and press Share the file again, or print the result.')).toBeTruthy()
  })

  it('is saved where the device has no share list, and asks to delete it afterwards', async () => {
    await open()
    expect(screen.queryByRole('button', { name: 'Share the file' })).toBeNull()
    await ready('Save as PDF')
    await press('Save as PDF', sheet())
    expect(await screen.findByText(/^Look for the file in the Downloads on this device\..*Delete it from this device once it is sent\.$/)).toBeTruthy()
    expect(saves).toEqual(['Result-ACC-2026-000123.pdf'])
  })

  it('says that the person has to be there where the request has no phone number', async () => {
    device(async () => {})
    api.labWalkInRequest.mockResolvedValue(walkInRequest({ phone: null }))
    await open()
    expect(screen.getByText('There is no phone number on this request.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Tell the patient it’s ready' })).toBeNull()
    await press('Share the file')
    expect(sheet().textContent).toContain('There is no phone number on this request. Share the file only while they are here.')
    expect(screen.queryByRole('checkbox', { name: /^Phone/ })).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'I read the name back to them' })).toBeTruthy()
  })
})

describe('what stays on paper', () => {
  const line = (overrides: Partial<SlipLine> = {}): SlipLine => ({ key: '1', test: 'Haemoglobin', value: '12.1', text: false, unit: 'g/dL', range: null, flag: 'normal', ...overrides })
  const PRIVATE = 'On paper only. Hand it to the patient, in private.'

  it.each(['Full blood count', ' full  blood count (FBC)', 'FBC and malaria parasite test', 'Urea, electrolytes & creatinine', 'E/U/Cr', 'Urinalysis', 'HbA1c'])('may leave as a file: %s', test => {
    expect(onPaperOnly(34, [line({ test })])).toBeNull()
  })

  // What the list doesn't know stays on paper too.
  it.each(['HIV 1 and 2', 'HBsAg', 'Hepatitis B screen', 'VDRL', 'Genotype', 'Pregnancy test', 'PSA', 'Full blood count with HIV', 'FBC and VDRL', 'Urea, HBsAg', 'Blood group', 'Lab test', 'Demo panel 7', '', '()'])('stays on paper: %s', test => {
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

  it('puts a doctor first where the result may be critical: no file, and no words that it is ready', async () => {
    device(async () => {})
    reads(execution({ abnormalFlag: 'critical_candidate' }))
    await open()
    expect(screen.getByText('Needs a doctor now: on paper, and call the patient. Their number: 0803 123 4567.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Share the file' })).toBeNull()
    expect(screen.queryByText('Tell the patient it’s ready')).toBeNull()
  })

  it('does the same where no value carries the flag, and there is a critical call to make', async () => {
    device(async () => {})
    await open({ walkIn: walkInRow({ number: 'LR-000121', age: { value: 34, unit: 'years' }, call: { about: 'critical', state: 'needed' } }) })
    expect(screen.getByText('Needs a doctor now: on paper, and call the patient. Their number: 0803 123 4567.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Share the file' })).toBeNull()
    expect(screen.queryByText('Tell the patient it’s ready')).toBeNull()
  })

  it('offers no file of a private test, and can still say that it is ready', async () => {
    device(async () => {})
    reads(execution({}, 'Genotype'))
    await open({ testName: 'Genotype' })
    expect(screen.getByText(PRIVATE)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Share the file' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Tell the patient it’s ready' })).toBeTruthy()
  })
})

describe('telling the patient it’s ready', () => {
  const words = () => `Your result from ${session.facility!.name} is ready. Please come with your slip.`

  it('shares words alone: no name, no test, no value, no link', async () => {
    const share = device(async () => {})
    await open()
    expect(screen.getByText(`“${words()}”`)).toBeTruthy()
    await press('Tell the patient it’s ready')
    expect(share.mock.calls).toEqual([[{ text: words() }]])
    expect(await screen.findByText(/^The share list was opened at \d\d:\d\d\./)).toBeTruthy()
  })

  it('says so when nothing was picked', async () => {
    device(fails('AbortError'))
    await open()
    await press('Tell the patient it’s ready')
    expect(await screen.findByText('Nothing was shared. Press Tell the patient it’s ready to try again.')).toBeTruthy()
  })

  it('opens WhatsApp at the number on the request where the device has no share list', async () => {
    await open()
    const link = screen.getByRole('link', { name: 'Open WhatsApp' })
    expect(link.getAttribute('href')).toBe(`https://wa.me/2348031234567?text=${encodeURIComponent(words())}`)
    expect(link.getAttribute('rel')).toContain('noreferrer')
    fireEvent.click(link)
    expect(await screen.findByText(/^WhatsApp was opened at \d\d:\d\d\. Press Send there\.$/)).toBeTruthy()
  })
})

describe('where it isn’t offered', () => {
  it.each([
    ['at a facility where the laboratory’s counter isn’t served', {}, { id: REAL_LAB }, execution()],
    ['for a hospital’s order, which has its own pages', { walkIn: undefined, patientId: 'a0000000-0000-4000-8000-0000004f9c2e' }, {}, execution()],
  ])('%s', async (_where, work, facility, result) => {
    device(async () => {})
    reads(result)
    await open(work, facility)
    expect(screen.queryByRole('heading', { name: 'Give the result' })).toBeNull()
  })

  it.each<[string, Parameters<typeof walkInRow>[0], string]>([
    ['its sample may be someone else’s', { swap: 'asked' }, 'The sample may be someone else’s.'],
    ['another request says that this one may be swapped', { swap: 'named' }, 'The sample may be someone else’s.'],
    ['the sex or the age was corrected after it', { checkAgain: true }, 'Sex or age changed. Save, check and release it again.'],
    ['it isn’t for this age', { notForAge: true }, 'Not for somebody under 18. Ask the clinical lead.'],
    ['it was ended', { ended: {} }, 'This test was ended.'],
  ])('while %s: nor on paper', async (_what, row, words) => {
    device(async () => {})
    session.facility = fakeFacility(MAY)
    api.labWorkItems.mockResolvedValue({ items: [item({ walkIn: walkInRow({ number: 'LR-000121', age: { value: 34, unit: 'years' }, ...row }) })] })
    renderDept(<Results />, { route: '/provider/laboratory/results/work-item-1' })
    expect(await screen.findByText('7.1')).toBeTruthy()
    expect(screen.getByText('Don’t give this out now').closest('[data-intent]')!.textContent).toContain(words)
    for (const name of ['Print', 'Share the file', /it’s ready/]) expect(screen.queryByRole('button', { name }), String(name)).toBeNull()
  })

  it('lists no test that was cancelled', async () => {
    session.facility = fakeFacility(MAY)
    api.labWorkItems.mockResolvedValue({ items: [item({ id: 'work-item-2', testName: 'Urinalysis', accessionId: null, walkIn: walkInRow({ ended: {} }) }), item({ resultStatuses: ['released'] })] })
    renderDept(<Results />, { route: '/provider/laboratory/results' })
    expect(await screen.findByText('Full blood count')).toBeTruthy()
    expect(screen.queryByText('Urinalysis')).toBeNull()
  })

  it('while a correction waits to be checked', async () => {
    device(async () => {})
    const waiting = execution()
    reads({ ...waiting, result: { ...waiting.result!, currentVersion: 2, revisions: [revision(), revision({ version: 2, releaseStatus: 'not_released', verificationStatus: 'unverified', releasedAt: null })] } } as LabExecution)
    session.facility = fakeFacility(MAY)
    api.labWorkItems.mockResolvedValue({ items: [item()] })
    renderDept(<Results />, { route: '/provider/laboratory/results/work-item-1' })
    expect(await screen.findByText('A correction is waiting to be checked')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Give the result' })).toBeNull()
  })
})

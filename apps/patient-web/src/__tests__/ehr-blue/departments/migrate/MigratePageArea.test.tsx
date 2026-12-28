import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Migrate } from '../../../../ehr-blue/departments/migrate/Migrate'
import {
  AREA_HINT, AREA_UNUSABLE_WORDS, JPEG_MAX_PIXELS, NO_POSITION_WORDS, PAGE_DELETED_WORDS, PAGE_FAILED_WORDS, PAGE_LOADING_WORDS, PAGE_WAIT_MS, PICTURE_WAIT_MS, TAB_BLOCKED_WORDS,
} from '../../../../ehr-blue/departments/migrate/pageArea'
import { forgetReviewLearningServed } from '../../../../readingLearningServed'
import { SOURCE_DELETED, SOURCE_DELETED_WORDS } from '../../../../documentSource'
import { renderDept } from '../harness'
import { handwrittenPage, paperReading } from './paperReadingPayload'
import { jpegPage, segment, scan, turnedBy, xmpSegment } from './jpegPages'
import { chunk, exif, pngPage } from './pngPages'

/**
 * Check and save shows the part of the page each item was read from, beside it, from the same signed link "Open file"
 * uses: a picture drawn in the browser only, "Open page N" for a PDF, one calm line once the source was deleted after 7
 * days, and "Handwritten" where the item's lines were. Fictional data only.
 */
const api = vi.hoisted(() => ({
  findOcrJob: vi.fn(), ocrExtractions: vi.fn(), ocrValidations: vi.fn(), ocrPublications: vi.fn(),
  createOcrJob: vi.fn(), retryOcrJob: vi.fn(), validateOcrJob: vi.fn(), confirmOcrPatient: vi.fn(), publishOcrValidation: vi.fn(),
  labImport: vi.fn(), pharmacyImport: vi.fn(), encounters: vi.fn(), lookupPatient: vi.fn(), documents: vi.fn(), consentStatus: vi.fn(),
  documentDownload: vi.fn(),
}))
const session = vi.hoisted(() => ({ permissions: [] as string[] }))

vi.mock('../../../../staff/api', () => ({ staffApi: api,
  isAllowedPatientLookup: (lookup: { authorization: { decision: string }; patient?: object }) => lookup.authorization.decision === 'allow' && !!lookup.patient }))
vi.mock('../../../../staff/env', () => ({ getEnvironment: () => ({ name: 'test', apiBaseUrl: 'https://gateway.example.test' }) }))
const staffSession = vi.hoisted(() => ({ generation: 1 }))
vi.mock('../../../../staff/session', () => ({ staffSessionGeneration: () => staffSession.generation, untilStaffSessionReady: async () => {},
  staffSessionReadyOrAwayFor: () => true, nextStaffSessionChange: async () => {}, assertStaffSessionFacility: () => {} }))
vi.mock('../../../../staff/App', async () => {
  const { fakeFacility, staffContext } = await import('../harness')
  return {
    useStaff: () => {
      const context = staffContext(fakeFacility(session.permissions, { id: '98d00002-0000-4000-8000-000000000001', name: 'Demo Hospital' }))
      return { ...context, lock: null, activePatient: null, setActivePatient: () => {},
        state: { ...context.state, session: { actor: { ...context.state.session.actor, id: 'staff-demo-1' } } } }
    },
  }
})

const OCR = ['ocr.job.read', 'ocr.job.write', 'ocr.job.start', 'ocr.validation.write', 'ocr.patient.confirm', 'ocr.publication.write']
const PATIENT = 'a0000000-0000-4000-8000-000000000001'
const DOCUMENT = 'd0000000-0000-4000-8000-000000000001'
const awaiting = { id: 'j0000000-0000-4000-8000-000000000001', documentId: DOCUMENT, patientId: PATIENT, provider: 'textract', version: 3,
  attemptCount: 1, maxAttempts: 3, patientConfirmation: null, status: 'awaiting_validation' }
const AMLODIPINE = 'it-00000000000000a1'
const ALLERGY = 'it-00000000000000c1'
const signed = (type: string) => ({ url: `https://documents.example.test/scan?X-Amz-Signature=abc&response-content-type=${encodeURIComponent(type)}`, expiresInSeconds: 60 })

/** The page in storage: its bytes, whether the browser may read them (CORS), and how the picture then loads. */
const stored = { bytes: pngPage(), readable: true, reads: 0 }
const pictures = { made: 0, width: 1000, height: 1400, fails: false }
class FakeImage {
  naturalWidth = 0; naturalHeight = 0; decoding = ''; referrerPolicy = ''
  onload: (() => void) | null = null; onerror: (() => void) | null = null
  constructor() { pictures.made += 1 }
  set src(_value: string) {
    queueMicrotask(() => {
      if (pictures.fails) { this.onerror?.(); return }
      this.naturalWidth = pictures.width; this.naturalHeight = pictures.height; this.onload?.()
    })
  }
}
const drawn: unknown[][] = []
/** The new tab a press opens, or null when the browser stops it. */
function fakeTab() {
  const tab = { closed: false, opener: {} as unknown, document: document.implementation.createHTMLDocument(''),
    location: { replace: vi.fn() }, close: vi.fn(() => { tab.closed = true }) }
  return tab
}

beforeEach(() => {
  vi.clearAllMocks()
  forgetReviewLearningServed()
  Object.assign(pictures, { made: 0, width: 1000, height: 1400, fails: false })
  staffSession.generation = 1
  Object.assign(stored, { bytes: pngPage(), readable: true, reads: 0 })
  drawn.length = 0
  session.permissions = [...OCR, 'ehr.document.read']
  api.ocrValidations.mockResolvedValue({ items: [] })
  api.ocrPublications.mockResolvedValue({ items: [] })
  vi.stubGlobal('Image', FakeImage)
  vi.stubGlobal('fetch', vi.fn(async () => {
    stored.reads += 1
    if (!stored.readable) throw new TypeError('Failed to fetch')
    return new Response(stored.bytes)
  }))
  URL.createObjectURL = vi.fn(() => 'blob:fictional')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    clearRect: () => {}, strokeRect: () => {}, lineWidth: 0, strokeStyle: '',
    drawImage: (...args: unknown[]) => { drawn.push(args) },
  }) as unknown as CanvasRenderingContext2D)
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

async function press(button: HTMLElement) {
  button.focus()
  await act(async () => { fireEvent.click(button) })
}

const openReading = async (payload?: unknown) => (await openReadingIn(payload)).form

async function openReadingIn(payload: unknown = paperReading()) {
  api.ocrExtractions.mockResolvedValue({ items: [{ id: 'extraction-1', jobId: awaiting.id, version: 1, provider: 'textract', confidence: 0.92,
    rawText: 'Amlodipine 5mg od', structuredPayload: payload, createdAt: '2026-10-12T09:00:00.000Z' }] })
  api.findOcrJob.mockResolvedValue({ job: awaiting })
  const { unmount } = renderDept(<Migrate />)
  fireEvent.change(screen.getByLabelText(/^Document ID/), { target: { value: DOCUMENT } })
  await press(screen.getByRole('button', { name: 'Find job' }))
  await screen.findByRole('heading', { name: 'Progress' })
  return { form: within(await screen.findByRole('form', { name: 'Check and save' })), unmount }
}

const card = (itemId: string) => within(document.querySelector(`[data-item-id="${itemId}"] > [role="group"]`) as HTMLElement)

describe('the page area beside each item', () => {
  it('draws a picture’s area beside each item on its one page, and offers the file for an item on another page', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    await openReading()
    const area = await card(AMLODIPINE).findByRole('img', { name: 'Page 1: the part of the page this item was read from, outlined' })
    expect(area.tagName).toBe('CANVAS')
    expect(api.documentDownload).toHaveBeenCalledTimes(1)
    // Asked for by the check itself, so the audit log says the page was viewed, not a document downloaded.
    expect(api.documentDownload.mock.calls).toEqual([['98d00002-0000-4000-8000-000000000001', DOCUMENT, { view: 'page' }]])
    // One picture for the whole check, drawn for each item on page 1 (the fixture's area: 10% in, 10% down, half wide).
    expect(pictures.made).toBe(1)
    await waitFor(() => expect(drawn.length).toBeGreaterThanOrEqual(2))
    expect(drawn[0]!.slice(1, 5)).toEqual([65, 98, 570, 154])
    // The file can be opened beside a drawn area too: an area of several lines can be too small to read.
    expect(card(AMLODIPINE).getByRole('button', { name: 'Open the file' })).toBeTruthy()
    // The allergy is on page 2, past the picture's one page: it is opened, not drawn.
    expect(card(ALLERGY).queryByRole('img')).toBeNull()
    expect(card(ALLERGY).getByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(card(AMLODIPINE).queryByText('Handwritten')).toBeNull()
  })

  it('offers "Open page N" for a PDF, without loading it, and opens a fresh link at that page', async () => {
    api.documentDownload.mockResolvedValue(signed('application/pdf'))
    const tab = fakeTab()
    const opened = vi.fn(() => tab)
    vi.stubGlobal('open', opened)
    await openReading()
    const open = await card(ALLERGY).findByRole('button', { name: 'Open page 2' })
    expect(card(AMLODIPINE).getByRole('button', { name: 'Open page 1' })).toBeTruthy()
    expect(pictures.made).toBe(0)
    // The button is described by its item's line, so "Open page 2" is heard with what it is for.
    expect(document.getElementById(open.getAttribute('aria-describedby')!)!.textContent).toMatch(/penicillin/i)
    await press(open)
    // Pressing it asks as "Open file" does anywhere else, with nothing that says the check asked: a document downloaded.
    expect(api.documentDownload.mock.calls).toEqual([['98d00002-0000-4000-8000-000000000001', DOCUMENT, { view: 'page' }],
      ['98d00002-0000-4000-8000-000000000001', DOCUMENT, { opening: expect.any(AbortSignal) }]])
    expect(opened).toHaveBeenCalledWith('', '_blank')
    expect(tab.opener).toBeNull()
    expect(tab.location.replace).toHaveBeenCalledWith(`${signed('application/pdf').url}#page=2`)
  })

  it('opens the tab in the press itself, and pressing again while it opens does nothing', async () => {
    api.documentDownload.mockResolvedValueOnce(signed('application/pdf'))
    const tab = fakeTab()
    const opened = vi.fn(() => tab)
    vi.stubGlobal('open', opened)
    await openReading()
    const open = await card(ALLERGY).findByRole('button', { name: 'Open page 2' })
    let answer: (value: unknown) => void = () => {}
    api.documentDownload.mockReturnValue(new Promise(resolve => { answer = resolve }))
    fireEvent.click(open)
    // Before any answer: a browser opens a tab only in the press.
    expect(opened).toHaveBeenCalledTimes(1)
    expect(tab.document.body.textContent).toMatch(/^Opening the page…/)
    expect(open.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(open); fireEvent.click(open)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(api.documentDownload).toHaveBeenCalledTimes(2)
    await act(async () => { answer(signed('application/pdf')) })
    expect(tab.location.replace).toHaveBeenCalledTimes(1)
    expect(open.getAttribute('aria-busy')).toBeNull()
  })

  it('says under the button pressed when the browser stops the tab, and asks for no download', async () => {
    api.documentDownload.mockResolvedValue(signed('image/jpeg'))
    vi.stubGlobal('open', vi.fn(() => null))
    await openReading()
    await press(await card(ALLERGY).findByRole('button', { name: 'Open the file' }))
    expect(card(ALLERGY).getByRole('alert').textContent).toBe(TAB_BLOCKED_WORDS)
    expect(card(AMLODIPINE).queryByRole('alert')).toBeNull()
    expect(api.documentDownload).toHaveBeenCalledTimes(1)
  })

  it('closes the waiting tab and says why under the button when the file can’t be opened', async () => {
    api.documentDownload.mockResolvedValueOnce(signed('image/jpeg')).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(SOURCE_DELETED)
    const tabs = [fakeTab(), fakeTab()]
    let at = 0
    vi.stubGlobal('open', vi.fn(() => tabs[at++]))
    await openReading()
    const open = await card(ALLERGY).findByRole('button', { name: 'Open the file' })
    await press(open)
    expect(card(ALLERGY).getByRole('alert').textContent).toMatch(/couldn’t be opened/)
    expect(tabs[0]!.close).toHaveBeenCalled()
    await press(open)
    expect(card(ALLERGY).getByRole('alert').textContent).toBe(`${SOURCE_DELETED_WORDS}.`)
    expect(tabs[1]!.close).toHaveBeenCalled()
    expect(tabs[1]!.location.replace).not.toHaveBeenCalled()
  })

  it('says once, calmly, when the source was deleted after 7 days, and offers nothing per item', async () => {
    api.documentDownload.mockResolvedValue(SOURCE_DELETED)
    const form = await openReading()
    expect(await form.findByText(PAGE_DELETED_WORDS)).toBeTruthy()
    expect(form.getAllByText(PAGE_DELETED_WORDS)).toHaveLength(1)
    expect(form.queryByRole('button', { name: /^Open/ })).toBeNull()
    expect(form.queryByRole('img')).toBeNull()
    expect(pictures.made).toBe(0)
  })

  it('a picture the browser can’t show is offered as a file to open', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    pictures.fails = true
    await openReading()
    expect(await card(AMLODIPINE).findByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(await card(AMLODIPINE).findByText(AREA_UNUSABLE_WORDS)).toBeTruthy()
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
  })

  it('draws no area from a TIFF, reads none of it, and offers the file', async () => {
    api.documentDownload.mockResolvedValue(signed('image/tiff'))
    await openReading()
    expect(stored.reads).toBe(0)
    expect(await card(AMLODIPINE).findByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
    expect(pictures.made).toBe(0)
    expect(drawn).toEqual([])
  })

  it.each([['no camera notes', {}], ['a camera setting of 1', { before: turnedBy(1, 'II') }], ['several scans', { after: scan }]])(
    'draws a JPEG page’s areas when it is known to stand as it was stored (%s)', async (_what, parts) => {
      api.documentDownload.mockResolvedValue(signed('image/jpeg'))
      stored.bytes = jpegPage(parts)
      await openReading()
      expect((await card(AMLODIPINE).findByRole('img')).tagName).toBe('CANVAS')
      expect(URL.createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/jpeg', size: stored.bytes.length }))
      await waitFor(() => expect(drawn.length).toBeGreaterThanOrEqual(2))
      expect(drawn[0]!.slice(1, 5)).toEqual([65, 98, 570, 154])
      expect(card(AMLODIPINE).getByRole('button', { name: 'Open the file' })).toBeTruthy()
    })

  it.each([['its EXIF', { before: turnedBy(6) }], ['an EXIF that mirrors it', { before: turnedBy(2, 'II') }], ['its XMP', { before: xmpSegment('<x tiff:Orientation="8"/>') }],
    ['an EXIF that can’t be read', { before: turnedBy(9) }], ['an EXIF after its size', { late: turnedBy(3) }]])(
    'a JPEG not known to be upright (%s) only offers the file, with no space kept for a picture', async (_where, parts) => {
      api.documentDownload.mockResolvedValue(signed('image/jpeg'))
      stored.bytes = jpegPage(parts)
      await openReading()
      expect(await card(AMLODIPINE).findByRole('button', { name: 'Open the file' })).toBeTruthy()
      expect(card(AMLODIPINE).queryByText(AREA_UNUSABLE_WORDS)).toBeNull()
      expect(document.querySelector('form canvas')).toBeNull()
      expect(pictures.made).toBe(0)
      expect(drawn).toEqual([])
    })

  it('draws nothing on a JPEG found turned, or cut short, only once the rest of it has come, and its space stays', async () => {
    for (const bytes of [jpegPage({ after: turnedBy(6) }), jpegPage({ end: [] })]) {
      api.documentDownload.mockResolvedValue(signed('image/jpeg'))
      stored.bytes = bytes
      const { unmount } = await openReadingIn()
      expect(await card(AMLODIPINE).findByText(AREA_UNUSABLE_WORDS)).toBeTruthy()
      expect(card(AMLODIPINE).getByRole('button', { name: 'Open the file' })).toBeTruthy()
      unmount()
    }
    expect(pictures.made).toBe(0)
    expect(drawn).toEqual([])
  })

  it('draws nothing when the browser shows a JPEG at another size than it is stored', async () => {
    api.documentDownload.mockResolvedValue(signed('image/jpeg'))
    stored.bytes = jpegPage({ width: 1400, height: 1000 })
    await openReading()
    expect(await card(AMLODIPINE).findByText(AREA_UNUSABLE_WORDS)).toBeTruthy()
    expect(drawn).toEqual([])
  })

  it('offers the file for a JPEG too large to draw from, without reading the rest of it', async () => {
    api.documentDownload.mockResolvedValue(signed('image/jpeg'))
    stored.bytes = jpegPage({ width: 12_000, height: 9_000 })
    expect(12_000 * 9_000).toBeGreaterThan(JPEG_MAX_PIXELS)
    await openReading()
    expect(await card(AMLODIPINE).findByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(document.querySelector('form canvas')).toBeNull()
    expect(pictures.made).toBe(0)
  })

  it('shows no item until a JPEG’s size has come, however far into the file it is, then moves nothing', async () => {
    const large = segment(0xe2, Array<number>(65_000).fill(0x20))
    const page = jpegPage({ before: [...turnedBy(1), ...large, ...large] })
    let send: (from: number, to: number) => void = () => {}, close: () => void = () => {}
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(controller) {
      send = (from, to) => controller.enqueue(page.slice(from, to)); close = () => controller.close()
    } }))))
    api.documentDownload.mockResolvedValue(signed('image/jpeg'))
    const form = await openReading()
    for (const [from, to] of [[0, 1_000], [1_000, 70_000], [70_000, 130_000]] as const) {
      await act(async () => { send(from, to); await new Promise(resolve => setTimeout(resolve, 0)) })
      expect(form.getByRole('status').textContent).toBe(PAGE_LOADING_WORDS)
      expect(form.queryByRole('button', { name: 'Keep' })).toBeNull()
    }
    await act(async () => { send(130_000, page.length - 4); await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(form.getAllByRole('button', { name: 'Keep' }).length).toBeGreaterThan(0)
    const canvas = document.querySelector<HTMLCanvasElement>(`[data-item-id="${AMLODIPINE}"] canvas`)!
    expect([canvas.width, canvas.height]).toEqual([570, 154])
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
    await act(async () => { send(page.length - 4, page.length); close() })
    expect(await card(AMLODIPINE).findByRole('img')).toBe(canvas)
    expect([canvas.width, canvas.height]).toEqual([570, 154])
  })

  it('offers the file beside each item when a picture’s size takes too long to come', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    api.documentDownload.mockResolvedValue(signed('image/jpeg'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(jpegPage().slice(0, 40)) } }))))
    const form = await openReading()
    expect(form.queryByRole('button', { name: 'Keep' })).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(PAGE_WAIT_MS + 1_000) })
    expect(card(AMLODIPINE).getByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(form.queryByText(PAGE_FAILED_WORDS, { exact: false })).toBeNull()
  })

  it('when the page can’t be fetched, says so once and can try again', async () => {
    api.documentDownload.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(signed('image/png'))
    const form = await openReading()
    expect(await form.findByText(PAGE_FAILED_WORDS, { exact: false })).toBeTruthy()
    await press(form.getByRole('button', { name: 'Try again' }))
    expect(await card(AMLODIPINE).findByRole('img')).toBeTruthy()
    expect(form.queryByText(PAGE_FAILED_WORDS, { exact: false })).toBeNull()
  })

  it('asks for nothing when the account can’t read documents', async () => {
    session.permissions = OCR
    const form = await openReading()
    expect(form.getAllByRole('button', { name: 'Keep' }).length).toBeGreaterThan(0)
    expect(api.documentDownload).not.toHaveBeenCalled()
    expect(form.queryByRole('img')).toBeNull()
  })

  it('drops a page that arrives after the staff session changed', async () => {
    let answer: (value: unknown) => void = () => {}
    api.documentDownload.mockReturnValue(new Promise(resolve => { answer = resolve }))
    const form = await openReading()
    staffSession.generation = 2
    await act(async () => { answer(signed('image/png')) })
    expect(pictures.made).toBe(0)
    expect(form.queryByRole('img')).toBeNull()
  })

  it('marks an item read from handwriting', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    await openReading(handwrittenPage())
    expect(await card('it-00000000000000a3').findByText('Handwritten')).toBeTruthy()
    // Its picture comes after the word: waited for, so it is not counted in the next test.
    await waitFor(() => expect(drawn.length).toBeGreaterThan(0))
  })

  it.each([['its eXIf', { before: chunk('eXIf', exif(6)) }], ['an eXIf after the picture data', { after: chunk('eXIf', exif(3)) }]])(
    'draws nothing on a PNG its camera setting turns (%s): the outline would land on another line', async (_where, chunks) => {
      api.documentDownload.mockResolvedValue(signed('image/png'))
      stored.bytes = pngPage(1000, 1400, chunks)
      await openReading()
      expect(await card(AMLODIPINE).findByText(AREA_UNUSABLE_WORDS)).toBeTruthy()
      expect(card(AMLODIPINE).getByRole('button', { name: 'Open the file' })).toBeTruthy()
      expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
      expect(pictures.made).toBe(0)
      expect(drawn).toEqual([])
    })

  it('draws nothing when the browser shows the picture at another size than it is stored', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    Object.assign(pictures, { width: 1400, height: 1000 })
    await openReading()
    expect(await card(AMLODIPINE).findByText(AREA_UNUSABLE_WORDS)).toBeTruthy()
    expect(drawn).toEqual([])
  })

  it('draws nothing when the storage doesn’t let the page read the picture: it isn’t known to be upright', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    stored.readable = false
    await openReading()
    expect(await card(AMLODIPINE).findByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
    expect(card(AMLODIPINE).queryByText(AREA_HINT, { exact: false })).toBeNull()
    expect(pictures.made).toBe(0)
  })

  it('shows no item until what goes beside it is known, then keeps each area its size while the picture loads', async () => {
    let link: (value: unknown) => void = () => {}, rest: () => void = () => {}
    api.documentDownload.mockReturnValue(new Promise(resolve => { link = resolve }))
    const page = pngPage()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(page.slice(0, 40)); rest = () => { controller.enqueue(page.slice(40)); controller.close() }
    } }))))
    const form = await openReading()
    expect(form.getByRole('status').textContent).toBe(PAGE_LOADING_WORDS)
    expect(form.queryByRole('button', { name: 'Keep' })).toBeNull()
    await act(async () => { link(signed('image/png')) })
    expect(form.getAllByRole('button', { name: 'Keep' }).length).toBeGreaterThan(0)
    const canvas = document.querySelector<HTMLCanvasElement>(`[data-item-id="${AMLODIPINE}"] canvas`)!
    const size = [canvas.width, canvas.height, canvas.style.maxWidth]
    expect(size).toEqual([570, 154, ''])
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
    await act(async () => { rest() })
    expect(await card(AMLODIPINE).findByRole('img')).toBe(canvas)
    expect([canvas.width, canvas.height, canvas.style.maxWidth]).toEqual(size)
  })

  it('shows the items without the page when it takes too long, and what comes later changes nothing', async () => {
    let link: (value: unknown) => void = () => {}
    api.documentDownload.mockReturnValue(new Promise(resolve => { link = resolve }))
    const form = await openReading()
    const wait = PAGE_WAIT_MS + 1_000
    expect(await form.findByText(PAGE_FAILED_WORDS, { exact: false }, { timeout: wait })).toBeTruthy()
    expect(form.getAllByRole('button', { name: 'Keep' }).length).toBeGreaterThan(0)
    await act(async () => { link(signed('image/png')) })
    expect(form.queryByRole('img')).toBeNull()
    expect(stored.reads).toBe(0)
  }, 15_000)

  it('stops waiting for a picture that never finishes: its space says so, nothing else moves, and the file can be opened', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    api.documentDownload.mockResolvedValue(signed('image/png'))
    let stopped: AbortSignal | null | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      stopped = init.signal
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(pngPage().slice(0, 40)) } }))
    }))
    await openReading()
    const canvas = await waitFor(() => document.querySelector<HTMLCanvasElement>(`[data-item-id="${AMLODIPINE}"] canvas`)!)
    await act(async () => { await vi.advanceTimersByTimeAsync(PAGE_WAIT_MS + 1_000) })
    expect(card(AMLODIPINE).getByText(PAGE_LOADING_WORDS)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(PICTURE_WAIT_MS) })
    expect(card(AMLODIPINE).getByText(AREA_UNUSABLE_WORDS)).toBeTruthy()
    expect(card(AMLODIPINE).queryByText(PAGE_LOADING_WORDS)).toBeNull()
    expect(document.querySelector(`[data-item-id="${AMLODIPINE}"] canvas`)).toBe(canvas)
    expect(card(AMLODIPINE).getByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(stopped!.aborted).toBe(true)
  })

  it('says an item with no position on the page has none, and offers the file', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    const payload = paperReading()
    payload.items = payload.items.map(item => item.id === AMLODIPINE ? { ...item, box: { left: 0, top: 0, width: 1, height: 1 } } : item) as typeof payload.items
    await openReading(payload)
    expect(await card(AMLODIPINE).findByText(NO_POSITION_WORDS, { exact: false })).toBeTruthy()
    expect(card(AMLODIPINE).getByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
  })

  it('with no item placed on the page, offers the file and downloads nothing until it is pressed', async () => {
    const payload = paperReading()
    payload.items = payload.items.map(item => ({ ...item, box: { left: 0, top: 0, width: 1, height: 1 } })) as typeof payload.items
    await openReading(payload)
    expect(card(AMLODIPINE).getByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(api.documentDownload).not.toHaveBeenCalled()
  })

  it('draws each area once: typing in the form, or choosing, draws nothing again', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    await openReading()
    await card(AMLODIPINE).findByRole('img')
    const before = drawn.length
    await press(card(AMLODIPINE).getByRole('button', { name: 'Change' }))
    const box = card(AMLODIPINE).getByLabelText('What the paper says')
    for (const typed of ['A', 'Am', 'Aml', 'Amlo', 'Amlod']) fireEvent.change(box, { target: { value: typed } })
    expect(drawn.length).toBe(before)
  })

  it.each([['image/png', pngPage()], ['image/jpeg', jpegPage()]])('draws no area for a page (%s) whose picture the reading found turned by its camera setting', async (type, bytes) => {
    api.documentDownload.mockResolvedValue(signed(type))
    stored.bytes = bytes
    const payload = paperReading()
    await openReading({ ...payload, reading: { ...payload.reading, imageRereadSkipped: [{ page: 1, reason: 'image_orientation_unsupported' }] } })
    expect(await card(AMLODIPINE).findByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
  })
})

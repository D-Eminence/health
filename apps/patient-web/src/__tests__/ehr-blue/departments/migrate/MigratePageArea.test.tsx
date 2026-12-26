import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Migrate } from '../../../../ehr-blue/departments/migrate/Migrate'
import { PAGE_DELETED_WORDS, PAGE_FAILED_WORDS } from '../../../../ehr-blue/departments/migrate/pageArea'
import { forgetReviewLearningServed } from '../../../../readingLearningServed'
import { SOURCE_DELETED } from '../../../../documentSource'
import { renderDept } from '../harness'
import { handwrittenPage, paperReading } from './paperReadingPayload'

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
vi.mock('../../../../staff/session', () => ({ staffSessionGeneration: () => staffSession.generation, untilStaffSessionReady: async () => {} }))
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

/** A picture the test loads at once, of a size it chooses, or fails to load (a TIFF the browser can't show). */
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

beforeEach(() => {
  vi.clearAllMocks()
  forgetReviewLearningServed()
  Object.assign(pictures, { made: 0, width: 1000, height: 1400, fails: false })
  staffSession.generation = 1
  drawn.length = 0
  session.permissions = [...OCR, 'ehr.document.read']
  api.ocrValidations.mockResolvedValue({ items: [] })
  api.ocrPublications.mockResolvedValue({ items: [] })
  vi.stubGlobal('Image', FakeImage)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    clearRect: () => {}, strokeRect: () => {}, lineWidth: 0, strokeStyle: '',
    drawImage: (...args: unknown[]) => { drawn.push(args) },
  }) as unknown as CanvasRenderingContext2D)
})
afterEach(() => { vi.unstubAllGlobals() })

async function press(button: HTMLElement) {
  button.focus()
  await act(async () => { fireEvent.click(button) })
}

async function openReading(payload: unknown = paperReading()) {
  api.ocrExtractions.mockResolvedValue({ items: [{ id: 'extraction-1', jobId: awaiting.id, version: 1, provider: 'textract', confidence: 0.92,
    rawText: 'Amlodipine 5mg od', structuredPayload: payload, createdAt: '2026-10-12T09:00:00.000Z' }] })
  api.findOcrJob.mockResolvedValue({ job: awaiting })
  renderDept(<Migrate />)
  fireEvent.change(screen.getByLabelText(/^Document ID/), { target: { value: DOCUMENT } })
  await press(screen.getByRole('button', { name: 'Find job' }))
  await screen.findByRole('heading', { name: 'Progress' })
  return within(await screen.findByRole('form', { name: 'Check and save' }))
}

const card = (itemId: string) => within(document.querySelector(`[data-item-id="${itemId}"] > [role="group"]`) as HTMLElement)

describe('the page area beside each item', () => {
  it('draws a picture’s area beside each item on its one page, and offers the file for an item on another page', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    await openReading()
    const area = await card(AMLODIPINE).findByRole('img', { name: 'Page 1: the part of the page this item was read from, outlined' })
    expect(area.tagName).toBe('CANVAS')
    expect(api.documentDownload).toHaveBeenCalledTimes(1)
    expect(api.documentDownload).toHaveBeenCalledWith('98d00002-0000-4000-8000-000000000001', DOCUMENT)
    // One picture for the whole check, drawn for each item on page 1 (the fixture's area: 10% in, 10% down, half wide).
    expect(pictures.made).toBe(1)
    await waitFor(() => expect(drawn.length).toBeGreaterThanOrEqual(2))
    expect(drawn[0]!.slice(1, 5)).toEqual([65, 98, 570, 154])
    // The allergy is on page 2, past the picture's one page: it is opened, not drawn.
    expect(card(ALLERGY).queryByRole('img')).toBeNull()
    expect(card(ALLERGY).getByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(card(AMLODIPINE).queryByText('Handwritten')).toBeNull()
  })

  it('offers "Open page N" for a PDF, without loading it, and opens a fresh link at that page', async () => {
    api.documentDownload.mockResolvedValue(signed('application/pdf'))
    const opened = vi.fn()
    vi.stubGlobal('open', opened)
    await openReading()
    const open = await card(ALLERGY).findByRole('button', { name: 'Open page 2' })
    expect(card(AMLODIPINE).getByRole('button', { name: 'Open page 1' })).toBeTruthy()
    expect(pictures.made).toBe(0)
    // The button is described by its item's line, so "Open page 2" is heard with what it is for.
    expect(document.getElementById(open.getAttribute('aria-describedby')!)!.textContent).toMatch(/penicillin/i)
    await press(open)
    await waitFor(() => expect(opened).toHaveBeenCalled())
    expect(api.documentDownload).toHaveBeenCalledTimes(2)
    expect(opened).toHaveBeenCalledWith(`${signed('application/pdf').url}#page=2`, '_blank', 'noopener,noreferrer')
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
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
  })

  it.each(['image/jpeg', 'image/tiff'])('draws no area from a %s (it may be turned by its camera setting) and offers the file', async (type) => {
    api.documentDownload.mockResolvedValue(signed(type))
    await openReading()
    expect(await card(AMLODIPINE).findByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
    expect(pictures.made).toBe(0)
    expect(drawn).toEqual([])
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
  })

  it('draws no area for a page whose picture was found turned by its camera setting', async () => {
    api.documentDownload.mockResolvedValue(signed('image/png'))
    const payload = paperReading()
    await openReading({ ...payload, reading: { ...payload.reading, imageRereadSkipped: [{ page: 1, reason: 'image_orientation_unsupported' }] } })
    expect(await card(AMLODIPINE).findByRole('button', { name: 'Open the file' })).toBeTruthy()
    expect(card(AMLODIPINE).queryByRole('img')).toBeNull()
  })
})

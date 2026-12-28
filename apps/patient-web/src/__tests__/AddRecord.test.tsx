import { createHash } from 'node:crypto'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ToastProvider } from '../kasuwa/toast'
import { AddRecordDrawer } from '../routes/AddRecord'
import {
  PATIENT_DOCUMENT_DAILY_LIMIT_CODE, PATIENT_DOCUMENT_DAILY_LIMIT_FILES, PATIENT_ENTRY_MAX_FILE_BYTES, PATIENT_ENTRY_MAX_FILES, PATIENT_ENTRY_MEDIA_TYPES,
} from '../api'
import { forgetPatientEntriesServed, learnPatientEntryFilesServed, patientEntriesServed } from '../patientEntriesServed'
import { described, json, press, problem, renderPortal, shownText, type Handler, type Sent } from './portalHarness'
import { NEVER_LEFT, PLAIN_JPEG, contains, gpsTaggedJpeg, metadataPng } from './photoFixtures'

vi.mock('../env', () => ({ getEnvironment: () => ({ name: 'staging' }) }))

/**
 * "Add a record" (BACKEND-NEEDS.md §1, hid-system 0181): the entry is saved with no file bytes in it. hid-system 0181 is
 * text only, so with it alone the drawer has no photo step (the last describe here, and AddRecordFiles.test.tsx); the
 * other tests are of the drawer once a records answer has said photos and files are taken (patientEntryFilesServed):
 * each goes up under the saved entry as staff uploads do (an upload link, a PUT of the very File to it, a confirm). A
 * backend that does not serve the entries (404 NOT_FOUND on the Save) keeps its own words, and nothing of a file leaves
 * the device.
 */

const ENTRY_ID = '7b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d'
const ENTRIES = '/ehr/me/patient-entries'
const STORAGE = 'https://storage.example.test'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const bytesOf = (text: string) => new TextEncoder().encode(text)
// A photo is walked and kept only without its metadata (photoMetadata.ts), so it has to be a JPEG: this one has none to
// take out, so what goes up is its every byte (photoMetadata.test.ts and the tests at the end take metadata out).
const photo = (name = 'result-slip.jpg', content: Uint8Array = PLAIN_JPEG) =>
  new File([new Uint8Array(content)], name, { type: 'image/jpeg', lastModified: 1 })
const pdf = (name = 'discharge.pdf', content = '%PDF-1.7 fictional discharge summary') =>
  new File([bytesOf(content)], name, { type: 'application/pdf', lastModified: 2 })

interface Options {
  save?: (body: unknown) => Response | Promise<Response>
  intent?: (body: { fileName: string }) => Response | undefined
  complete?: (documentId: string) => Response | undefined
}

/** One log of what reached the gateway and the storage, in the order it did. */
let log: string[]

/** The gateway: the facility list the place field offers, and the patient-entry routes as `options` answer them. */
function gateway(options: Options = {}): Handler {
  return (path, method, body) => {
    if (path === '/identity/patient-enrollments/participating-facilities') {
      return json({ facilities: [{ name: 'Lagos General Hospital', town: 'Ikeja', lga: 'Ikeja', state: 'Lagos' }], whatToBring: [] })
    }
    log.push(`${method} ${path}`)
    if (path === ENTRIES && method === 'POST') return options.save?.(body) ?? json({ entry: { id: ENTRY_ID } }, 201)
    if (path === `${ENTRIES}/${ENTRY_ID}/documents/upload-intents` && method === 'POST') {
      const file = body as { fileName: string; mediaType: string }
      const id = `doc-${file.fileName}`
      return options.intent?.(file) ?? json({
        document: { id, status: 'initiated', scanStatus: 'pending' },
        upload: { method: 'PUT', url: `${STORAGE}/bucket/clinical/objects/${id}?X-Amz-Signature=fictional`, expiresInSeconds: 300,
          requiredHeaders: { 'content-type': file.mediaType, 'x-amz-meta-declared-sha256': 'from-the-intent' } },
      }, 201)
    }
    const complete = path.match(/^\/ehr\/me\/patient-entries\/[^/]+\/documents\/([^/]+)\/complete$/)
    if (complete && method === 'POST') return options.complete?.(complete[1]!) ?? json({ document: { id: complete[1]!, status: 'uploaded', scanStatus: 'pending' } })
    return problem(404, 'NOT_FOUND', `Cannot ${method} ${path}`)
  }
}

interface Put { url: string; body: unknown; headers: Headers; credentials: RequestCredentials | undefined; signal: AbortSignal | null | undefined }

/**
 * The signed storage link, on its own host: each PUT is recorded and answered by `answer` (its number, from 1), or held
 * when it says 'hold' until the test lets it go. Like a browser's fetch, a PUT whose signal is aborted rejects at once.
 */
function storage(answer: (put: number) => Response | 'hold' = () => new Response(null, { status: 200 })) {
  const puts: Put[] = []
  const held: Array<(response: Response) => void> = []
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    expect(new URL(String(url)).origin).toBe(STORAGE)
    log.push(`PUT ${new URL(String(url)).pathname}`)
    puts.push({ url: String(url), body: init.body, headers: new Headers(init.headers), credentials: init.credentials, signal: init.signal })
    const aborted = () => new DOMException('The operation was aborted.', 'AbortError')
    if (init.signal?.aborted) throw aborted()
    const reply = answer(puts.length)
    return new Promise<Response>((resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(aborted()), { once: true })
      if (reply === 'hold') held.push(resolve)
      else resolve(reply)
    })
  }))
  return { puts, held }
}

/** The Records page's use of the drawer: open, closed by its own controls, and opened again with "Add a record". */
function Host({ onSaved }: { onSaved: () => void }) {
  const [open, setOpen] = useState(true)
  return <ToastProvider>
    <button type="button" onClick={() => setOpen(true)}>Add a record</button>
    <AddRecordDrawer open={open} onClose={() => setOpen(false)} onSaved={onSaved} />
  </ToastProvider>
}

function renderDrawer(options: Options = {}) {
  const onSaved = vi.fn()
  const view = renderPortal(<Host onSaved={onSaved} />, gateway(options))
  return { ...view, onSaved }
}

/** The portal around the Records page: its toasts outlive the page, which the patient can leave (Back) while the drawer is open. */
function Portal() {
  const [onPage, setOnPage] = useState(true)
  return <ToastProvider>
    <button type="button" onClick={() => setOnPage(false)}>Leave the page</button>
    {onPage && <AddRecordDrawer open onClose={() => setOnPage(false)} />}
  </ToastProvider>
}

/** Chromium moves focus to the page as the focused Save is disabled for the run (jsdom keeps it there): done by hand. */
function loseFocus() {
  document.body.tabIndex = -1
  document.body.focus()
  document.body.removeAttribute('tabindex')
  expect(document.activeElement).toBe(document.body)
}

const dialog = () => screen.getByRole('dialog', { name: 'Add a record' })
const cameraInput = () => dialog().querySelector<HTMLInputElement>('input[type=file][capture]')!
const uploadInput = () => dialog().querySelector<HTMLInputElement>('input[type=file][multiple]')!

async function pick(input: HTMLInputElement, ...files: File[]) {
  await act(async () => { fireEvent.change(input, { target: { files } }) })
}

/** Fills the entry as a patient does: the kind, a name, the place, the date and a note. */
function fill() {
  fireEvent.click(screen.getByRole('radio', { name: 'Test result' }))
  fireEvent.change(screen.getByLabelText('Name it'), { target: { value: '  Malaria test ' } })
  fireEvent.change(screen.getByLabelText(/Where were you treated/), { target: { value: 'Lagos General Hospital' } })
  fireEvent.change(screen.getByLabelText('When'), { target: { value: '2026-10-20' } })
  fireEvent.change(screen.getByLabelText(/Anything else to note/), { target: { value: 'Positive, given ACT' } })
}

const SAVED_BODY = { kind: 'test', title: 'Malaria test', facilityName: 'Lagos General Hospital', occurredOn: '2026-10-20', notes: 'Positive, given ACT' }
/** The drawer's own words for a refused Save. */
const NOT_SAVED = 'Your record couldn’t be saved. Please try again.'
const TOO_LONG = 'It’s too long to send. Shorten the notes, then save again. What you entered is still here.'
/** Its words for a Save the backend had already taken (a retry whose first answer was lost). */
const ALREADY_SAVED = 'This record was already saved. Your list shows what is in your records now.'
/** Its words for a file whose bytes aren't its type's. */
const NOT_ITS_TYPE = 'This file isn’t a JPEG, PNG or PDF.'

const entryRequests = (sent: Sent[]) => sent.filter(request => request.path.startsWith(ENTRIES))
const headerOf = (headers: ReturnType<typeof renderPortal>['headers'], path: string, at = 0) =>
  headers.filter(request => request.path === path && request.method === 'POST')[at]?.headers.get('Idempotency-Key')
const intentPath = `${ENTRIES}/${ENTRY_ID}/documents/upload-intents`

// Photos and files are on their own switch (patientEntryFilesServed): these tests are of the drawer with them taken.
beforeEach(() => { forgetPatientEntriesServed(); learnPatientEntryFilesServed(); log = []; vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:https://portal.test/${Math.random()}`); vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {}) })
afterEach(() => { vi.unstubAllGlobals() })

describe('Add a record, before a backend serves it', () => {
  it('saves the entry alone, says it isn’t set up on the 404 NOT_FOUND, and sends no file at all', async () => {
    const { puts } = storage()
    const { sent, headers, onSaved } = renderDrawer({ save: () => problem(404, 'NOT_FOUND', 'Cannot POST /api/v1/ehr/me/patient-entries') })
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))

    const alert = await screen.findByText('Adding your own records isn’t available yet. What you entered is still here.')
    expect(shownText(alert.closest('[role]') as HTMLElement)).toContain('Couldn’t add your record')
    // Not a fault, so the patient isn't sent to support for it.
    expect(shownText(alert.closest('[role]') as HTMLElement)).not.toMatch(/support/i)
    // The Save is the entry alone: no attachments, no file name, no byte of either file.
    expect(entryRequests(sent)).toEqual([{ path: ENTRIES, method: 'POST', body: SAVED_BODY }])
    expect(headerOf(headers, ENTRIES)).toMatch(UUID)
    for (const request of sent) expect(JSON.stringify(request.body ?? null)).not.toMatch(/result-slip|discharge|exact bytes|PDF-1\.7|contentBase64/)
    // No upload link was asked for and nothing went to storage.
    expect(log).toEqual([`POST ${ENTRIES}`])
    expect(puts).toEqual([])
    expect(patientEntriesServed()).toBe(false)
    // What was entered is still there, and nothing was said to be saved.
    expect(screen.getByLabelText('Name it')).toHaveProperty('value', '  Malaria test ')
    expect(screen.getByText('result-slip.jpg')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save record' })).toHaveProperty('disabled', false)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('sends the same Save with the same key when it is pressed again unchanged, and a new key once it changes', async () => {
    const { sent, headers } = renderDrawer({ save: () => problem(404, 'NOT_FOUND', 'Cannot POST') })
    fill()
    await press(screen.getByRole('button', { name: 'Save record' }))
    await screen.findByText(/Adding your own records isn’t available yet/)
    await press(screen.getByRole('button', { name: 'Save record' }))
    await waitFor(() => expect(entryRequests(sent)).toHaveLength(2))
    expect(headerOf(headers, ENTRIES, 1)).toBe(headerOf(headers, ENTRIES, 0))
    fireEvent.change(screen.getByLabelText(/Anything else to note/), { target: { value: 'Negative after treatment' } })
    await press(screen.getByRole('button', { name: 'Save record' }))
    await waitFor(() => expect(entryRequests(sent)).toHaveLength(3))
    expect(headerOf(headers, ENTRIES, 2)).not.toBe(headerOf(headers, ENTRIES, 0))
  })

  it('reads only the Save’s 404 NOT_FOUND as not set up: a 404 with its own code says the drawer’s own words, never the server’s', async () => {
    renderDrawer({ save: () => problem(404, 'PATIENT_NOT_FOUND', 'Your record could not be found.') })
    fill()
    await press(screen.getByRole('button', { name: 'Save record' }))
    const alert = (await screen.findByText(NOT_SAVED)).closest('[role]') as HTMLElement
    expect(shownText(alert)).toBe(`Couldn’t add your record${NOT_SAVED}`)
    expect(screen.queryByText(/could not be found/)).toBeNull()
    expect(document.body.textContent).not.toContain('Your record could not be found.')
    expect(screen.queryByText(/isn’t set up/)).toBeNull()
    expect(patientEntriesServed()).toBeNull()
  })

  it('shows only its own words for a 404 PATIENT_ENTRIES_DISABLED with a long server message: uploads off reads as nothing the server says', async () => {
    const detail = 'Patient document uploads are disabled for this environment pending NDPA sign-off (flag ehr.patient_uploads, '
      + 'migration 0110_patient_entries not applied); contact platform-ops@example.test with request id 7f3c-fictional.'
    const { sent } = renderDrawer({ save: () => json({ type: 'about:blank', title: 'Patient entries disabled', status: 404,
      code: 'PATIENT_ENTRIES_DISABLED', detail, message: detail }, 404) })
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    const alert = (await screen.findByText(NOT_SAVED)).closest('[role]') as HTMLElement
    expect(shownText(alert)).toBe(`Couldn’t add your record${NOT_SAVED}`)
    for (const part of ['disabled', 'NDPA', 'ehr.patient_uploads', '0110', 'platform-ops', '7f3c', 'Patient entries disabled']) {
      expect(document.body.textContent, part).not.toContain(part)
    }
    // Not the "not set up" words either, which belong to 404 NOT_FOUND alone; nothing learned; no file sent.
    expect(screen.queryByText(/isn’t set up/)).toBeNull()
    expect(patientEntriesServed()).toBeNull()
    expect(entryRequests(sent)).toEqual([{ path: ENTRIES, method: 'POST', body: SAVED_BODY }])
    expect(log).toEqual([`POST ${ENTRIES}`])
  })

  it('says the record is too long for a 413, and one fixed sentence for any other refusal', async () => {
    let answer = () => problem(413, 'PAYLOAD_TOO_LARGE', 'Request entity too large (nginx, edge-7).')
    const { sent } = renderDrawer({ save: () => answer() })
    fill()
    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(await screen.findByText(TOO_LONG)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/nginx|edge-7|entity/)

    answer = () => problem(500, 'INTERNAL_ERROR', 'relation "ehr.patient_entries" does not exist')
    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(await screen.findByText(NOT_SAVED)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/relation|patient_entries|too long/)

    answer = () => problem(422, 'VALIDATION_FAILED', 'occurredOn must not be after 2026-11-02 in Africa/Lagos')
    fireEvent.change(screen.getByLabelText(/Anything else to note/), { target: { value: 'Seen again' } })
    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(await screen.findByText(NOT_SAVED)).toBeTruthy()
    expect(entryRequests(sent)).toHaveLength(3)
    expect(document.body.textContent).not.toMatch(/occurredOn|Africa\/Lagos/)
    // What was entered is kept, and Save offered again.
    expect(screen.getByLabelText(/Anything else to note/)).toHaveProperty('value', 'Seen again')
    expect(screen.getByRole('button', { name: 'Save record' })).toHaveProperty('disabled', false)
  })

  it('sends a pasted control character as a space, as the backend reads it, so the Save is not refused for it', async () => {
    const { sent } = renderDrawer()
    fill()
    fireEvent.change(screen.getByLabelText(/Anything else to note/), { target: { value: `Copied\tfrom the slip\u0002 ` } })
    await press(screen.getByRole('button', { name: 'Save record' }))
    await screen.findByText('Record added')
    expect(entryRequests(sent)).toEqual([{ path: ENTRIES, method: 'POST', body: { ...SAVED_BODY, notes: 'Copied from the slip' } }])
  })
})

describe('Add a record, once a backend serves it', () => {
  it('saves the entry, then sends each file in turn: its exact bytes hashed, the upload link, the very File, the confirm', async () => {
    const { puts } = storage()
    const { sent, headers, onSaved } = renderDrawer()
    fill()
    const first = photo(), second = pdf()
    await pick(cameraInput(), first)
    await pick(uploadInput(), second)
    await press(screen.getByRole('button', { name: 'Save record' }))

    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(screen.getByText('Malaria test is in your records, marked “added by you”.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(patientEntriesServed()).toBe(true)

    // In this order: the entry, then for each file its link, its PUT and its confirm.
    expect(log).toEqual([
      `POST ${ENTRIES}`,
      `POST ${intentPath}`, '/bucket/clinical/objects/doc-result-slip.jpg', `POST ${ENTRIES}/${ENTRY_ID}/documents/doc-result-slip.jpg/complete`,
      `POST ${intentPath}`, '/bucket/clinical/objects/doc-discharge.pdf', `POST ${ENTRIES}/${ENTRY_ID}/documents/doc-discharge.pdf/complete`,
    ].map(line => line.startsWith('/') ? `PUT ${line}` : line))
    expect(entryRequests(sent)[0]).toEqual({ path: ENTRIES, method: 'POST', body: SAVED_BODY })
    const saveKey = headerOf(headers, ENTRIES)
    expect(saveKey).toMatch(UUID)

    // Each upload link is asked for with the file's name, type, size and the SHA-256 of its exact bytes, and a key of its own.
    const intents = entryRequests(sent).filter(request => request.path === intentPath)
    expect(intents.map(request => request.body)).toEqual([
      { fileName: 'result-slip.jpg', mediaType: 'image/jpeg', sizeBytes: first.size, sha256Hex: sha256(PLAIN_JPEG) },
      { fileName: 'discharge.pdf', mediaType: 'application/pdf', sizeBytes: second.size, sha256Hex: sha256(bytesOf('%PDF-1.7 fictional discharge summary')) },
    ])
    const fileKeys = [headerOf(headers, intentPath, 0), headerOf(headers, intentPath, 1)]
    for (const key of fileKeys) expect(key).toMatch(UUID)
    expect(new Set([saveKey, ...fileKeys]).size).toBe(3)

    // The PUT carries the photo as walked, a new File of its name and type (this one had no metadata to take out, so
    // every byte of it), and the PDF's very File, with the signed headers and no cookies; the confirm has no body.
    const sentPhoto = puts[0]?.body as File
    expect([sentPhoto.name, sentPhoto.type]).toEqual(['result-slip.jpg', 'image/jpeg'])
    expect([...new Uint8Array(await sentPhoto.arrayBuffer())]).toEqual([...PLAIN_JPEG])
    expect(puts[1]?.body).toBe(second)
    expect(puts[0]?.headers.get('content-type')).toBe('image/jpeg')
    expect(puts[0]?.headers.get('x-amz-meta-declared-sha256')).toBe('from-the-intent')
    expect(puts.every(put => put.credentials === 'omit')).toBe(true)
    for (const request of entryRequests(sent).filter(request => request.path.endsWith('/complete'))) expect(request.body).toBeNull()
  })

  it('saves an entry with no photos with the Save alone', async () => {
    const { puts } = storage()
    const { onSaved } = renderDrawer()
    fill()
    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(log).toEqual([`POST ${ENTRIES}`])
    expect(puts).toEqual([])
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('keeps the drawer open when a file fails after the entry is saved, and Try again sends only that file under the same entry and key', async () => {
    let failing = true
    const { puts } = storage(put => put === 2 && failing ? new Response(null, { status: 500 }) : new Response(null, { status: 200 }))
    const { sent, headers, onSaved } = renderDrawer()
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))

    const alert = (await screen.findByText(/Your record was saved\./)).closest('[role]') as HTMLElement
    expect(shownText(alert)).toContain('Your record was saved. 1 of your photos or files didn’t upload.')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(within(dialog()).getByText(/discharge\.pdf/).parentElement?.textContent).toContain('Didn’t upload')
    expect(within(dialog()).getByText(/result-slip\.jpg/).parentElement?.textContent).toContain('Uploaded')
    // The saved fields are kept from changing, and no photo can be added or removed under the saved entry.
    expect(screen.getByLabelText('Name it')).toHaveProperty('readOnly', true)
    expect(screen.getByLabelText('Name it')).toHaveProperty('value', 'Malaria test')
    expect(screen.getByLabelText(/Anything else to note/)).toHaveProperty('readOnly', true)
    expect(screen.getByLabelText('When')).toHaveProperty('readOnly', true)
    expect(screen.getByRole('radio', { name: 'Visit' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: /Take a photo/ })).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
    expect(onSaved).not.toHaveBeenCalled()

    failing = false
    await press(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onSaved).toHaveBeenCalledTimes(1)

    // One Save only; the failed file's link asked for again under the same entry with the same key; the good one not again.
    expect(entryRequests(sent).filter(request => request.path === ENTRIES)).toHaveLength(1)
    const intents = entryRequests(sent).filter(request => request.path === intentPath).map(request => (request.body as { fileName: string }).fileName)
    expect(intents).toEqual(['result-slip.jpg', 'discharge.pdf', 'discharge.pdf'])
    expect(headerOf(headers, intentPath, 2)).toBe(headerOf(headers, intentPath, 1))
    expect(headerOf(headers, intentPath, 1)).not.toBe(headerOf(headers, intentPath, 0))
    expect(puts).toHaveLength(3)
    expect(log.filter(line => line.endsWith('/complete'))).toEqual([
      `POST ${ENTRIES}/${ENTRY_ID}/documents/doc-result-slip.jpg/complete`, `POST ${ENTRIES}/${ENTRY_ID}/documents/doc-discharge.pdf/complete`,
    ])
  })

  it('counts a file as uploaded when Try again’s replayed link says its earlier try was confirmed: no PUT, no confirm', async () => {
    const { puts } = storage()
    let links = 0
    const { sent, headers, onSaved } = renderDrawer({
      // Each confirm reaches the server, which confirms it, but its answer is lost on the way back.
      complete: () => problem(503, 'EHR_UNAVAILABLE', 'The service is unavailable.'),
      // The link asked for again with the same key, once its file is confirmed (BACKEND-NEEDS.md §1).
      intent: file => ++links <= 2 ? undefined : json({ type: 'about:blank', title: 'PATIENT_DOCUMENT_ALREADY_UPLOADED', status: 409,
        code: 'PATIENT_DOCUMENT_ALREADY_UPLOADED', detail: 'This file is already uploaded.',
        document: { id: `doc-${file.fileName}`, status: 'uploaded', scanStatus: 'pending' } }, 409),
    })
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))
    const alert = (await screen.findByText(/Your record was saved\./)).closest('[role]') as HTMLElement
    expect(shownText(alert)).toContain('2 of your photos or files didn’t upload.')
    expect(onSaved).not.toHaveBeenCalled()

    await press(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(screen.getByText('Malaria test is in your records, marked “added by you”.')).toBeTruthy()
    expect(screen.queryByText(/didn’t upload/)).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onSaved).toHaveBeenCalledTimes(1)

    // Try again asked each link again with that file's own key, and sent nothing after its 409: no PUT, no confirm.
    expect(log).toEqual([
      `POST ${ENTRIES}`,
      `POST ${intentPath}`, 'PUT /bucket/clinical/objects/doc-result-slip.jpg', `POST ${ENTRIES}/${ENTRY_ID}/documents/doc-result-slip.jpg/complete`,
      `POST ${intentPath}`, 'PUT /bucket/clinical/objects/doc-discharge.pdf', `POST ${ENTRIES}/${ENTRY_ID}/documents/doc-discharge.pdf/complete`,
      `POST ${intentPath}`, `POST ${intentPath}`,
    ])
    expect(puts).toHaveLength(2)
    expect(headerOf(headers, intentPath, 2)).toBe(headerOf(headers, intentPath, 0))
    expect(headerOf(headers, intentPath, 3)).toBe(headerOf(headers, intentPath, 1))
    expect(entryRequests(sent).filter(request => request.path === ENTRIES)).toHaveLength(1)
  })

  it('says Waiting, not “Didn’t upload”, for a file still to go up again during Try again', async () => {
    // First run: the first photo goes up, the other two don't. Try again: the second is held on its way.
    const { puts, held } = storage(put => put === 2 || put === 3 ? new Response(null, { status: 500 }) : put === 4 ? 'hold' : new Response(null, { status: 200 }))
    renderDrawer()
    fill()
    await pick(uploadInput(), photo('first.jpg'), photo('second.jpg'), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))
    await screen.findByText(/Your record was saved\./)
    const row = (name: string) => within(dialog()).getByText(name).parentElement?.textContent ?? ''
    expect([row('first.jpg'), row('second.jpg'), row('discharge.pdf')].map(text => text.split(' · ').at(-1)))
      .toEqual(['Uploaded', 'Didn’t upload', 'Didn’t upload'])

    await press(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(puts).toHaveLength(4))
    expect([row('first.jpg'), row('second.jpg'), row('discharge.pdf')].map(text => text.split(' · ').at(-1)))
      .toEqual(['Uploaded', 'Uploading…', 'Waiting'])
    expect(within(dialog()).queryByText(/Didn’t upload/)).toBeNull()
    expect(screen.queryByText(/Your record was saved\./)).toBeNull()

    await act(async () => { held[0]!(new Response(null, { status: 200 })) })
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(puts).toHaveLength(5)
  })

  it('counts a refused upload link as a file that didn’t upload, never as “not set up”', async () => {
    storage()
    renderDrawer({ intent: () => problem(404, 'NOT_FOUND', 'Cannot POST') })
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    const alert = (await screen.findByText(/Your record was saved\./)).closest('[role]') as HTMLElement
    expect(shownText(alert)).toContain('1 of your photos or files didn’t upload.')
    expect(screen.queryByText(/isn’t set up/)).toBeNull()
    // No PUT without an upload link.
    expect(log).toEqual([`POST ${ENTRIES}`, `POST ${intentPath}`])
  })

  it('closing after a failure says the record was saved, keeps it, and starts afresh', async () => {
    storage(() => new Response(null, { status: 503 }))
    const { onSaved } = renderDrawer()
    fill()
    await pick(cameraInput(), photo())
    await screen.findByText('result-slip.jpg')
    await press(screen.getByRole('button', { name: 'Save record' }))
    await screen.findByText(/Your record was saved\./)
    await press(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByText('Your record was saved')).toBeTruthy()
    expect(screen.getByText('1 of your photos or files didn’t upload.')).toBeTruthy()
    expect(onSaved).toHaveBeenCalledTimes(1)
    await press(screen.getByRole('button', { name: 'Add a record' }))
    expect(screen.getByLabelText('Name it')).toHaveProperty('value', '')
    expect(screen.getByLabelText('Name it')).toHaveProperty('readOnly', false)
    expect(screen.queryByText('result-slip.jpg')).toBeNull()
  })
})

describe('closing or leaving while it saves', () => {
  it('closing mid-upload stops the PUT on its way and sends nothing more, and says the record was saved', async () => {
    const { puts } = storage(() => 'hold')
    const { onSaved } = renderDrawer()
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(screen.getByRole('button', { name: 'Save record' })).toHaveProperty('disabled', true)

    await press(within(dialog()).getAllByRole('button', { name: 'Close' })[0]!)
    expect(puts[0]?.signal?.aborted).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByText('Your record was saved')).toBeTruthy()
    expect(screen.getByText('2 of your photos or files didn’t upload.')).toBeTruthy()
    expect(onSaved).toHaveBeenCalledTimes(1)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    // Neither the first file's confirm nor the second file's link was ever asked for.
    expect(log).toEqual([`POST ${ENTRIES}`, `POST ${intentPath}`, 'PUT /bucket/clinical/objects/doc-result-slip.jpg'])
  })

  it('closing before the Save is answered stops it, sends no file, and keeps what was entered', async () => {
    const { puts } = storage()
    let answer: (response: Response) => void = () => {}
    const { sent } = renderDrawer({ save: () => new Promise<Response>(resolve => { answer = resolve }) })
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    await waitFor(() => expect(entryRequests(sent)).toHaveLength(1))
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByText('Saving stopped')).toBeTruthy()
    // A late 201 for the stopped Save sends nothing after it.
    await act(async () => { answer(json({ entry: { id: ENTRY_ID } }, 201)); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(log).toEqual([`POST ${ENTRIES}`])
    expect(puts).toEqual([])
    await press(screen.getByRole('button', { name: 'Add a record' }))
    expect(screen.getByLabelText('Name it')).toHaveProperty('value', '  Malaria test ')
    expect(screen.getByText('result-slip.jpg')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save record' })).toHaveProperty('disabled', false)
  })

  it('leaving the page mid-upload stops the PUT and sends nothing more', async () => {
    const { puts } = storage(() => 'hold')
    const { view } = renderDrawer()
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    await waitFor(() => expect(puts).toHaveLength(1))
    view.unmount()
    expect(puts[0]?.signal?.aborted).toBe(true)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(log.filter(line => line.endsWith('/complete'))).toEqual([])
  })
})

describe('what stays in the browser, and where focus goes', () => {
  it('keeps each photo only as an object URL in memory, lets each go with its file, and stores nothing', async () => {
    storage()
    const stored = [vi.spyOn(Storage.prototype, 'setItem'), vi.spyOn(window.indexedDB ?? { open: () => null }, 'open')]
    const created = vi.mocked(URL.createObjectURL), revoked = vi.mocked(URL.revokeObjectURL)
    renderDrawer()
    fill()
    await pick(cameraInput(), photo('first.jpg'))
    await pick(uploadInput(), photo('second.jpg'), pdf())
    // A preview for each photo, none for the PDF, and never the bytes themselves.
    expect(created).toHaveBeenCalledTimes(2)
    const [first, second] = created.mock.results.map(result => result.value as string)
    expect([...dialog().querySelectorAll('img')].map(image => image.getAttribute('src'))).toEqual([first, second])
    expect(dialog().innerHTML).not.toMatch(/data:|base64/)
    await press(screen.getByRole('button', { name: 'Remove first.jpg' }))
    expect(revoked.mock.calls.map(([url]) => url)).toEqual([first])
    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(revoked.mock.calls.map(([url]) => url)).toContain(second)
    for (const spy of stored) expect(spy).not.toHaveBeenCalled()
  })

  it('lets a preview go when the drawer is closed after a failure, and when the page is left', async () => {
    storage(() => new Response(null, { status: 500 }))
    const revoked = () => vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url)
    const { view } = renderDrawer()
    fill()
    await pick(cameraInput(), photo('kept-until-closed.jpg'))
    const shown = vi.mocked(URL.createObjectURL).mock.results[0]?.value as string
    await press(screen.getByRole('button', { name: 'Save record' }))
    await screen.findByText(/Your record was saved\./)
    expect(revoked()).not.toContain(shown)
    await press(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(revoked()).toContain(shown)

    await press(screen.getByRole('button', { name: 'Add a record' }))
    await pick(cameraInput(), photo('left-with-the-page.jpg'))
    const left = vi.mocked(URL.createObjectURL).mock.results[1]?.value as string
    view.unmount()
    expect(revoked()).toContain(left)
  })

  it('gives focus back to Save when the Save is refused and focus was lost while it saved', async () => {
    renderDrawer({ save: () => { loseFocus(); return problem(404, 'NOT_FOUND', 'Cannot POST /api/v1/ehr/me/patient-entries') } })
    fill()
    await press(screen.getByRole('button', { name: 'Save record' }))
    await screen.findByText(/Adding your own records isn’t available yet/)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save record' })))
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
  })

  it('gives focus back to Try again when a file didn’t upload and focus was lost while it saved', async () => {
    // Focus is lost before the PUT answers.
    storage(() => { loseFocus(); return new Response(null, { status: 500 }) })
    renderDrawer()
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    await screen.findByText(/Your record was saved\./)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Try again' })))
  })

  it('says the record was saved, and what didn’t upload, when the page is left mid-upload', async () => {
    const { puts } = storage(() => 'hold')
    renderPortal(<Portal />, gateway())
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))
    await waitFor(() => expect(puts).toHaveLength(1))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Leave the page', hidden: true })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(puts[0]?.signal?.aborted).toBe(true)
    expect(await screen.findByText('Your record was saved')).toBeTruthy()
    expect(screen.getByText('2 of your photos or files didn’t upload.')).toBeTruthy()
  })

  it('says nothing when the page is left before the Save is answered', async () => {
    renderPortal(<Portal />, gateway({ save: () => new Promise<Response>(() => {}) }))
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    await waitFor(() => expect(log).toEqual([`POST ${ENTRIES}`]))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Leave the page', hidden: true })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/Your record was saved|Saving stopped|Record added/)).toBeNull()
  })
})

describe('what the drawer takes', () => {
  it('offers only JPEG and PNG photos and PDFs, and refuses anything else in plain words', async () => {
    renderDrawer()
    expect(cameraInput().getAttribute('accept')).toBe('image/jpeg,image/png')
    expect(uploadInput().getAttribute('accept')).toBe('image/jpeg,image/png,application/pdf')
    // The drawer's own limits (it imports only types from api.ts) are the ones the upload enforces again.
    expect(uploadInput().getAttribute('accept')).toBe(PATIENT_ENTRY_MEDIA_TYPES.join(','))
    expect([PATIENT_ENTRY_MAX_FILES, PATIENT_ENTRY_MAX_FILE_BYTES]).toEqual([5, 10 * 1024 * 1024])
    for (const [name, type] of [['IMG_0001.heic', 'image/heic'], ['scan.webp', 'image/webp'], ['funny.gif', 'image/gif'], ['scan.tiff', 'image/tiff'], ['notes.docx', '']]) {
      await pick(uploadInput(), new File([bytesOf('x')], name!, { type }))
      expect(screen.getByRole('alert').textContent).toBe(`${name} can’t be added. Choose a photo (JPEG or PNG) or a PDF.`)
      expect(screen.queryByText(name!, { selector: 'span' })).toBeNull()
    }
    await pick(uploadInput(), new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.pdf', { type: 'application/pdf' }))
    expect(screen.getByRole('alert').textContent).toBe('huge.pdf is over 10 MB.')
    await pick(uploadInput(), new File([], 'empty.png', { type: 'image/png' }))
    expect(screen.getByRole('alert').textContent).toBe('empty.png is empty.')
    // A PDF of exactly 10 MB, which starts as a PDF does.
    const justFits = new Uint8Array(10 * 1024 * 1024)
    justFits.set(bytesOf('%PDF-1.7'))
    await pick(uploadInput(), new File([justFits], 'just-fits.pdf', { type: 'application/pdf' }))
    expect(screen.getByText('just-fits.pdf')).toBeTruthy()
  })

  it('reads each file’s first bytes and refuses one that isn’t its type, in plain words, listing and sending nothing', async () => {
    const { puts } = storage()
    const { sent } = renderDrawer()
    fill()
    // A Windows program ("MZ") renamed scan.png: the browser says image/png, from its name.
    const program = new Uint8Array(4096)
    program.set([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00])
    program.set(bytesOf('This program cannot be run in DOS mode.'), 0x4e)
    const refused: Array<[File, string]> = [
      [new File([program], 'scan.png', { type: 'image/png' }), 'scan.png'],
      // A .pdf of zeros, and one whose "%PDF-" isn't at its start.
      [new File([new Uint8Array(2048)], 'zeros.pdf', { type: 'application/pdf' }), 'zeros.pdf'],
      [new File([new Uint8Array([0x0a, ...bytesOf('%PDF-1.4 fictional')])], 'late.pdf', { type: 'application/pdf' }), 'late.pdf'],
      // The program under the other names, and a picture under another picture’s type.
      [new File([program], 'scan.jpg', { type: 'image/jpeg' }), 'scan.jpg'],
      [new File([program], 'scan.pdf', { type: 'application/pdf' }), 'scan.pdf'],
      [new File([PLAIN_JPEG], 'renamed.png', { type: 'image/png' }), 'renamed.png'],
      // Fewer bytes than its type’s signature.
      [new File([new Uint8Array([0xff, 0xd8])], 'stub.jpg', { type: 'image/jpeg' }), 'stub.jpg'],
    ]
    for (const [file, name] of refused) {
      await pick(uploadInput(), file)
      expect(screen.getByRole('alert').textContent, name).toBe(`${name}: ${NOT_ITS_TYPE}`)
      expect(screen.queryByText(name, { selector: 'span' }), name).toBeNull()
    }
    expect(dialog().querySelectorAll('li')).toHaveLength(0)
    expect(vi.mocked(URL.createObjectURL)).not.toHaveBeenCalled()

    // A real PDF is taken, the very File, unchanged; picked with the program, only the PDF is listed.
    const real = pdf()
    await pick(uploadInput(), refused[0]![0], real)
    expect(screen.getByRole('alert').textContent).toBe(`scan.png: ${NOT_ITS_TYPE}`)
    expect(screen.getByText('discharge.pdf')).toBeTruthy()
    expect(dialog().querySelectorAll('li')).toHaveLength(1)
    expect(log).toEqual([])

    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(entryRequests(sent).filter(request => request.path === intentPath).map(request => request.body))
      .toEqual([{ fileName: 'discharge.pdf', mediaType: 'application/pdf', sizeBytes: real.size, sha256Hex: sha256(bytesOf('%PDF-1.7 fictional discharge summary')) }])
    expect(puts).toHaveLength(1)
    expect(puts[0]?.body).toBe(real)
    for (const request of sent) expect(JSON.stringify(request.body ?? null)).not.toMatch(/scan\.|zeros|late\.pdf|renamed|stub/)
  })

  it('takes up to 5', async () => {
    renderDrawer()
    await pick(uploadInput(), ...[1, 2, 3, 4, 5, 6].map(n => photo(`page-${n}.jpg`)))
    expect(screen.getByRole('alert').textContent).toBe('You can add up to 5 photos or files.')
    expect(screen.getByText('page-5.jpg')).toBeTruthy()
    expect(screen.queryByText('page-6.jpg')).toBeNull()
    expect(screen.getByRole('button', { name: /Take a photo/ })).toHaveProperty('disabled', true)
  })
})

describe('a photo’s metadata, taken out before it leaves the device (NDPA data minimisation)', () => {
  const blobBytes = async (blob: unknown) => new Uint8Array(await (blob as Blob).arrayBuffer())

  it('sends a GPS-tagged photo without its metadata: its preview, PUT, SHA-256 and size are of the stripped bytes; a PDF goes as it is', async () => {
    const { puts } = storage()
    const { sent, onSaved } = renderDrawer()
    fill()
    const jpeg = gpsTaggedJpeg(), png = metadataPng()
    const taken = new File([jpeg.file], 'IMG_20261020_093012.jpg', { type: 'image/jpeg', lastModified: 3 })
    const scanned = new File([png.file], 'scan.png', { type: 'image/png', lastModified: 4 })
    const document = pdf()
    await pick(cameraInput(), taken)
    await pick(uploadInput(), scanned, document)
    expect(screen.queryByRole('alert')).toBeNull()

    // What is previewed is what will be sent: the stripped bytes, never the picked file.
    const previewed = vi.mocked(URL.createObjectURL).mock.calls.map(([blob]) => blob)
    expect(previewed).toHaveLength(2)
    expect(previewed).not.toContain(taken)
    expect([...await blobBytes(previewed[0])]).toEqual([...jpeg.stripped])
    expect([...await blobBytes(previewed[1])]).toEqual([...png.stripped])

    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(onSaved).toHaveBeenCalledTimes(1)

    // The upload links are asked for with the stripped bytes' size and SHA-256.
    expect(jpeg.stripped.length).toBeLessThan(jpeg.file.length)
    expect(entryRequests(sent).filter(request => request.path === intentPath).map(request => request.body)).toEqual([
      { fileName: 'IMG_20261020_093012.jpg', mediaType: 'image/jpeg', sizeBytes: jpeg.stripped.length, sha256Hex: sha256(jpeg.stripped) },
      { fileName: 'scan.png', mediaType: 'image/png', sizeBytes: png.stripped.length, sha256Hex: sha256(png.stripped) },
      { fileName: 'discharge.pdf', mediaType: 'application/pdf', sizeBytes: document.size, sha256Hex: sha256(bytesOf('%PDF-1.7 fictional discharge summary')) },
    ])
    // Each photo's PUT is a new File of its name and type with exactly those bytes; the PDF's is the very File.
    expect(puts).toHaveLength(3)
    const [jpegPut, pngPut] = [puts[0]?.body as File, puts[1]?.body as File]
    expect([jpegPut.name, jpegPut.type, pngPut.name, pngPut.type]).toEqual(['IMG_20261020_093012.jpg', 'image/jpeg', 'scan.png', 'image/png'])
    expect(jpegPut).not.toBe(taken)
    expect([...await blobBytes(jpegPut)]).toEqual([...jpeg.stripped])
    expect([...await blobBytes(pngPut)]).toEqual([...png.stripped])
    expect(puts[2]?.body).toBe(document)

    // Nothing of where it was taken, the phone, the comments or the picture appended after it reached the wire.
    const wire = [...await Promise.all(puts.map(put => blobBytes(put.body))), ...sent.map(request => bytesOf(JSON.stringify(request.body ?? null)))]
    for (const sentBytes of wire) for (const needle of NEVER_LEFT) expect(contains(sentBytes, needle), String(needle)).toBe(false)
  })

  it('refuses a photo that can’t be prepared safely, or isn’t the type it says, in plain words, and never sends it', async () => {
    const { puts } = storage()
    const { sent } = renderDrawer()
    fill()
    const { file } = gpsTaggedJpeg()
    const refused: Array<[string, File, string]> = [
      // Cut short inside its EXIF: its metadata can't be walked past, so it can't be taken out with certainty.
      ['cut-short.jpg', new File([file.subarray(0, 60)], 'cut-short.jpg', { type: 'image/jpeg' }), 'couldn’t be prepared safely. Try another photo.'],
      // Bytes that are not the type the file says.
      ['renamed.jpg', new File([metadataPng().file], 'renamed.jpg', { type: 'image/jpeg' }), `${NOT_ITS_TYPE}`],
      // A photo under a PDF's name would go up with its metadata: it doesn't start "%PDF-".
      ['photo.pdf', new File([file], 'photo.pdf', { type: 'application/pdf' }), `${NOT_ITS_TYPE}`],
    ]
    for (const [name, refusedFile, words] of refused) {
      await pick(uploadInput(), refusedFile)
      expect(screen.getByRole('alert').textContent).toBe(words === NOT_ITS_TYPE ? `${name}: ${words}` : `${name} ${words}`)
      expect(screen.queryByText(name, { selector: 'span' })).toBeNull()
    }
    // Picked with a good one, only the good one is taken.
    await pick(uploadInput(), photo('good.jpg'), refused[0]![1])
    expect(screen.getByRole('alert').textContent).toBe('cut-short.jpg couldn’t be prepared safely. Try another photo.')
    expect(screen.getByText('good.jpg')).toBeTruthy()
    expect(vi.mocked(URL.createObjectURL)).toHaveBeenCalledTimes(1)
    // Picking sent nothing at all.
    expect(log).toEqual([])
    expect(puts).toEqual([])

    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(entryRequests(sent).filter(request => request.path === intentPath).map(request => (request.body as { fileName: string }).fileName)).toEqual(['good.jpg'])
    expect(puts).toHaveLength(1)
    for (const request of sent) expect(JSON.stringify(request.body ?? null)).not.toMatch(/cut-short|renamed|photo\.pdf/)
  })

  it('waits for a photo being prepared: it isn’t listed, and nothing can be picked or saved, until it is ready', async () => {
    const { puts } = storage()
    const { sent, view } = renderDrawer()
    fill()
    let ready: (buffer: ArrayBuffer) => void = () => {}
    const slow = photo('slow.jpg')
    Object.defineProperty(slow, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { ready = resolve }) })
    await pick(cameraInput(), slow)
    expect(dialog().querySelector('#own-record-photos')?.getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByText('slow.jpg')).toBeNull()
    expect(screen.getByRole('button', { name: 'Save record' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: /Take a photo/ })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: /Upload a file/ })).toHaveProperty('disabled', true)
    // The form sent (Enter in a field) saves nothing meanwhile.
    await act(async () => { fireEvent.submit(dialog().querySelector('form')!) })
    expect(entryRequests(sent)).toEqual([])

    await act(async () => { ready(PLAIN_JPEG.slice().buffer) })
    await waitFor(() => expect(screen.getByText('slow.jpg')).toBeTruthy())
    expect(dialog().querySelector('#own-record-photos')?.hasAttribute('aria-busy')).toBe(false)
    expect(screen.getByRole('button', { name: 'Save record' })).toHaveProperty('disabled', false)

    // A page left while a photo is prepared keeps nothing of it, and makes no preview.
    const created = vi.mocked(URL.createObjectURL).mock.calls.length
    const another = photo('left-behind.jpg')
    Object.defineProperty(another, 'arrayBuffer', { value: () => new Promise<ArrayBuffer>(resolve => { ready = resolve }) })
    await pick(uploadInput(), another)
    view.unmount()
    await act(async () => { ready(PLAIN_JPEG.slice().buffer) })
    expect(vi.mocked(URL.createObjectURL).mock.calls.length).toBe(created)
    expect(puts).toEqual([])
  })
})

describe('the day’s limit of 10 files, which the backend enforces', () => {
  const DAILY_WORDS = 'You can add up to 10 photos or files a day. Your record is saved. You can add the rest tomorrow in a new record.'
  const dailyLimit = () => json({ type: 'about:blank', title: 'Daily limit', status: 429, code: PATIENT_DOCUMENT_DAILY_LIMIT_CODE,
    detail: 'Patient 3f2a has opened 10 of 10 documents since 2026-11-02T00:00:00+01:00.' }, 429)
  const row = (name: string) => within(dialog()).getByText(name).parentElement?.textContent ?? ''
  const notEverything = async () => (await screen.findByText('Not everything uploaded')).closest('[role]') as HTMLElement

  it('says so plainly when an upload link answers 429 PATIENT_DOCUMENT_DAILY_LIMIT, offers no Try again, and closing keeps the record', async () => {
    expect([PATIENT_DOCUMENT_DAILY_LIMIT_FILES, PATIENT_DOCUMENT_DAILY_LIMIT_CODE]).toEqual([10, 'PATIENT_DOCUMENT_DAILY_LIMIT'])
    const { puts } = storage()
    const { sent, onSaved } = renderDrawer({ intent: file => { if (file.fileName === 'discharge.pdf') { loseFocus(); return dailyLimit() } return undefined } })
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))

    // The limit's words say the record is saved, so the alert doesn't say it twice; the server's words are never shown.
    const alert = await notEverything()
    expect(shownText(alert)).toBe(`Not everything uploaded1 of your photos or files didn’t upload. ${DAILY_WORDS} Close to keep your record without them.`)
    expect(document.body.textContent).not.toMatch(/3f2a|10 of 10|opened/)
    expect(row('discharge.pdf').split(' · ').at(-1)).toBe('Over today’s limit')
    expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Uploaded')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    // Focus, lost while it ran, comes back to Close: there is nothing to try again.
    const closeButton = within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1)!
    await waitFor(() => expect(document.activeElement).toBe(closeButton))
    // Nothing more for the refused file: no PUT, no confirm, and the form sent again sends nothing.
    const sentSoFar = [`POST ${ENTRIES}`, `POST ${intentPath}`, 'PUT /bucket/clinical/objects/doc-result-slip.jpg',
      `POST ${ENTRIES}/${ENTRY_ID}/documents/doc-result-slip.jpg/complete`, `POST ${intentPath}`]
    expect(log).toEqual(sentSoFar)
    await act(async () => { fireEvent.submit(dialog().querySelector('form')!) })
    expect(log).toEqual(sentSoFar)
    expect(puts).toHaveLength(1)
    expect(onSaved).not.toHaveBeenCalled()

    // Closing keeps the record, and says why the file isn't in it.
    await press(closeButton)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByText('Your record was saved')).toBeTruthy()
    expect(screen.getByText(`1 of your photos or files didn’t upload. ${DAILY_WORDS}`)).toBeTruthy()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(entryRequests(sent).some(request => request.path.endsWith('/withdraw'))).toBe(false)
  })

  it('offers Try again only for a file that failed otherwise, never for one the limit refused', async () => {
    let failing = true
    const { puts } = storage(() => failing ? new Response(null, { status: 500 }) : new Response(null, { status: 200 }))
    const { sent, onSaved } = renderDrawer({ intent: file => file.fileName === 'discharge.pdf' ? dailyLimit() : undefined })
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))
    const alert = await notEverything()
    expect(shownText(alert)).toBe(`Not everything uploaded2 of your photos or files didn’t upload. ${DAILY_WORDS} Try again, or close to keep your record without them.`)
    expect([row('result-slip.jpg'), row('discharge.pdf')].map(text => text.split(' · ').at(-1))).toEqual(['Didn’t upload', 'Over today’s limit'])

    failing = false
    await press(screen.getByRole('button', { name: 'Try again' }))
    // Only the photo was sent again; the record isn't complete without the PDF, so the drawer stays, with no Try again.
    await waitFor(() => expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Uploaded'))
    const again = await notEverything()
    expect(shownText(again)).toBe(`Not everything uploaded1 of your photos or files didn’t upload. ${DAILY_WORDS} Close to keep your record without them.`)
    expect([row('result-slip.jpg'), row('discharge.pdf')].map(text => text.split(' · ').at(-1))).toEqual(['Uploaded', 'Over today’s limit'])
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByText('Record added')).toBeNull()
    expect(entryRequests(sent).filter(request => request.path === intentPath).map(request => (request.body as { fileName: string }).fileName))
      .toEqual(['result-slip.jpg', 'discharge.pdf', 'result-slip.jpg'])
    expect(puts).toHaveLength(2)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('takes any other 429 (a rate limit on the way), or that code with another status, as a file that didn’t upload, with Try again', async () => {
    // The code is read whole: one that only starts as it is another code.
    for (const refusal of [problem(429, 'RATE_LIMITED', 'Too many requests.'), problem(403, PATIENT_DOCUMENT_DAILY_LIMIT_CODE, 'Refused.'),
      problem(429, `${PATIENT_DOCUMENT_DAILY_LIMIT_CODE}_EXCEEDED`, 'A code that only starts as this page’s.')]) {
      storage()
      const { view } = renderDrawer({ intent: () => refusal.clone() })
      fill()
      await pick(cameraInput(), photo())
      await press(screen.getByRole('button', { name: 'Save record' }))
      const alert = await notEverything()
      expect(shownText(alert)).toBe('Not everything uploadedYour record was saved. 1 of your photos or files didn’t upload. Try again, or close to keep your record without them.')
      expect(shownText(alert)).not.toMatch(/a day|tomorrow/)
      expect(document.body.textContent).not.toMatch(/Too many|Refused|only starts/)
      expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Didn’t upload')
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
      view.unmount()
      vi.unstubAllGlobals()
    }
  })
})

describe('a file the server won’t take however often it is sent', () => {
  const row = (name: string) => within(dialog()).getByText(name).parentElement?.textContent ?? ''
  const notEverything = async () => (await screen.findByText('Not everything uploaded')).closest('[role]') as HTMLElement

  it.each([
    ['the upload link', 400, 'VALIDATION_FAILED'], ['the upload link', 400, 'PATIENT_DOCUMENT_INVALID'],
    ['the upload link', 409, 'PATIENT_DOCUMENT_ENTRY_LIMIT'], ['the upload link', 404, 'NOT_FOUND'],
    ['the upload link', 404, 'PATIENT_ENTRY_NOT_FOUND'], ['the confirm', 404, 'PATIENT_DOCUMENT_NOT_FOUND'],
  ])('offers no Try again when %s answers %s %s', async (step, status, code) => {
    storage()
    const refusal = () => problem(status, code, 'Server words that are never shown.')
    const { onSaved } = renderDrawer(step === 'the confirm' ? { complete: refusal } : { intent: refusal })
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(shownText(await notEverything())).toBe('Not everything uploadedYour record was saved. 1 of your photos or files didn’t upload. Close to keep your record without them.')
    expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Can’t be added')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/Server words/)
    // The form sent again sends nothing.
    const sentSoFar = [...log]
    await act(async () => { fireEvent.submit(dialog().querySelector('form')!) })
    expect(log).toEqual(sentSoFar)
    await press(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(await screen.findByText('Your record was saved')).toBeTruthy()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('decides by the code: the storage’s own 400 is a file that didn’t upload, with Try again', async () => {
    storage(() => new Response('<Error><Code>RequestTimeout</Code></Error>', { status: 400 }))
    renderDrawer()
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    await notEverything()
    expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Didn’t upload')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('says a replayed Save was already saved when its files can’t go up under it, in the drawer and as it closes', async () => {
    storage()
    const { onSaved } = renderDrawer({ save: () => json({ entry: { id: ENTRY_ID }, replayed: true }), intent: () => problem(404, 'PATIENT_ENTRY_NOT_FOUND', 'Server words.') })
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    expect(shownText(await notEverything())).toBe(`Not everything uploaded${ALREADY_SAVED} 1 of your photos or files didn’t upload. Close to keep your record without them.`)
    await press(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(await screen.findByText(`${ALREADY_SAVED} 1 of your photos or files didn’t upload.`)).toBeTruthy()
    expect(screen.queryByText('Your record was saved')).toBeNull()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})

describe('a file the server refuses at its confirm', () => {
  const row = (name: string) => within(dialog()).getByText(name).parentElement?.textContent ?? ''

  it('says a file whose stored bytes aren’t its type isn’t a JPEG, PNG or PDF (409 PATIENT_DOCUMENT_TYPE_MISMATCH), with no Try again for it', async () => {
    const { puts } = storage()
    const { sent, onSaved } = renderDrawer({ complete: documentId => documentId === 'doc-discharge.pdf'
      ? problem(409, 'PATIENT_DOCUMENT_TYPE_MISMATCH', 'Stored object 0f2b starts 4D 5A, expected 25 50 44 46 2D for application/pdf.') : undefined })
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))

    const alert = (await screen.findByText('Not everything uploaded')).closest('[role]') as HTMLElement
    expect(shownText(alert)).toBe('Not everything uploadedYour record was saved. 1 of your photos or files didn’t upload. Close to keep your record without them.')
    expect(row('discharge.pdf').split(' · ').at(-1)).toBe(NOT_ITS_TYPE)
    expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Uploaded')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/Stored object|4D 5A|expected/)
    // The form sent again sends nothing more; closing keeps the record without it.
    const sentSoFar = log.length
    await act(async () => { fireEvent.submit(dialog().querySelector('form')!) })
    expect(log).toHaveLength(sentSoFar)
    expect(puts).toHaveLength(2)
    await press(within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(await screen.findByText('Your record was saved')).toBeTruthy()
    expect(screen.getByText('1 of your photos or files didn’t upload.')).toBeTruthy()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(entryRequests(sent).filter(request => request.path === ENTRIES)).toHaveLength(1)
  })

  it('keeps a file refused as not its type out of Try again, and the record incomplete without it, once the rest go up', async () => {
    let failing = true
    const { puts } = storage()
    const { onSaved } = renderDrawer({ complete: documentId => {
      if (documentId === 'doc-discharge.pdf') return problem(409, 'PATIENT_DOCUMENT_TYPE_MISMATCH', 'Stored object starts 4D 5A.')
      return failing ? problem(500, 'INTERNAL_ERROR', 'confirm worker crashed') : undefined
    } })
    fill()
    await pick(cameraInput(), photo())
    await pick(uploadInput(), pdf())
    await press(screen.getByRole('button', { name: 'Save record' }))
    const alert = (await screen.findByText('Not everything uploaded')).closest('[role]') as HTMLElement
    expect(shownText(alert)).toBe('Not everything uploadedYour record was saved. 2 of your photos or files didn’t upload. Try again, or close to keep your record without them.')
    expect([row('result-slip.jpg'), row('discharge.pdf')].map(text => text.split(' · ').at(-1))).toEqual(['Didn’t upload', NOT_ITS_TYPE])

    failing = false
    await press(screen.getByRole('button', { name: 'Try again' }))
    // Only the photo went again; without the PDF the record isn't complete, so the drawer stays, with no Try again.
    await waitFor(() => expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Uploaded'))
    const again = (await screen.findByText('Not everything uploaded')).closest('[role]') as HTMLElement
    expect(shownText(again)).toBe('Not everything uploadedYour record was saved. 1 of your photos or files didn’t upload. Close to keep your record without them.')
    expect(row('discharge.pdf').split(' · ').at(-1)).toBe(NOT_ITS_TYPE)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByText('Record added')).toBeNull()
    expect(onSaved).not.toHaveBeenCalled()
    expect(puts).toHaveLength(3)
    expect(document.body.textContent).not.toMatch(/4D 5A|worker crashed/)
  })

  it('reads that code only with its 409: with another status it is a file that didn’t upload, with Try again', async () => {
    storage()
    renderDrawer({ complete: () => problem(422, 'PATIENT_DOCUMENT_TYPE_MISMATCH', 'Unprocessable.') })
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    const alert = (await screen.findByText('Not everything uploaded')).closest('[role]') as HTMLElement
    expect(shownText(alert)).toBe('Not everything uploadedYour record was saved. 1 of your photos or files didn’t upload. Try again, or close to keep your record without them.')
    expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Didn’t upload')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Unprocessable|isn’t a JPEG/)
  })

  it('takes 409 PATIENT_DOCUMENT_UPLOAD_INCOMPLETE as a file that didn’t upload, which Try again sends again', async () => {
    let incomplete = true
    const { puts } = storage()
    const { onSaved, headers } = renderDrawer({ complete: () => incomplete
      ? problem(409, 'PATIENT_DOCUMENT_UPLOAD_INCOMPLETE', 'Object clinical/objects/doc-result-slip.jpg has 0 of 1234 bytes.') : undefined })
    fill()
    await pick(cameraInput(), photo())
    await press(screen.getByRole('button', { name: 'Save record' }))
    const alert = (await screen.findByText('Not everything uploaded')).closest('[role]') as HTMLElement
    expect(shownText(alert)).toBe('Not everything uploadedYour record was saved. 1 of your photos or files didn’t upload. Try again, or close to keep your record without them.')
    expect(row('result-slip.jpg').split(' · ').at(-1)).toBe('Didn’t upload')
    expect(document.body.textContent).not.toMatch(/clinical\/objects|1234 bytes/)

    incomplete = false
    await press(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(puts).toHaveLength(2)
    expect(headerOf(headers, intentPath, 1)).toBe(headerOf(headers, intentPath, 0))
  })
})

/** hid-system 0181, switched on: text only, its limits counted as the backend counts them, and its refusals in plain words. */
describe('Add a record as hid-system 0181 serves it (text only)', () => {
  // Its records answer carries no `patientEntryFiles`: photos and files are not taken.
  beforeEach(() => { forgetPatientEntriesServed() })
  const textOnly = (options: Options = {}) => renderDrawer(options)
  const notesField = () => screen.getByLabelText(/Anything else to note/) as HTMLTextAreaElement
  const saveButton = () => screen.getByRole('button', { name: 'Save record' })

  it('shows no photo step while photos and files are not served, and saves the text alone', async () => {
    const { sent, onSaved } = textOnly()
    expect(screen.queryByRole('button', { name: 'Take a photo' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Upload a file' })).toBeNull()
    expect(dialog().querySelector('input[type=file]')).toBeNull()
    expect(shownText(dialog())).not.toMatch(/photo|PDF|10 MB/i)
    expect(screen.getByRole('heading', { name: /Notes/ })).toBeTruthy()
    fill()
    await press(saveButton())
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(entryRequests(sent)).toEqual([{ path: ENTRIES, method: 'POST', body: SAVED_BODY }])
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('says a replayed Save (200, replayed) was already saved, never that it was added, and has the list read again', async () => {
    const { onSaved } = textOnly({ save: () => json({ entry: { id: ENTRY_ID, source: 'patient' }, replayed: true }) })
    fill()
    await press(saveButton())
    expect(await screen.findByText(ALREADY_SAVED)).toBeTruthy()
    expect(screen.queryByText('Record added')).toBeNull()
    expect(screen.queryByText(/is in your records, marked/)).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('says who can see the record: health workers who can open the records, not only when they are shared', () => {
    textOnly()
    expect(shownText(dialog())).toContain('Marked “added by you”, so a clinician knows it came from you. Health workers who can open your records can see it.')
    expect(shownText(dialog())).not.toContain('Shared only')
  })

  it('caps the notes at 1000 characters, counted as the backend counts them, and says how many are left near the end', async () => {
    const { sent } = textOnly()
    fill()
    expect(notesField().maxLength).toBe(1000)
    expect(described(notesField())).toContain('Up to 1,000 characters')
    // A Windows line break counts once, as the backend reads it; spaces at the ends are not counted.
    fireEvent.change(notesField(), { target: { value: `  ${'x'.repeat(997)}\r\ny ` } })
    expect(described(notesField())).toContain('1 character left')
    await press(saveButton())
    await screen.findByText('Record added')
    expect((entryRequests(sent)[0]?.body as { notes: string }).notes).toBe(`${'x'.repeat(997)}\ny`)
  })

  it('does not send notes over 1000 characters, says so under the field, and moves focus there', async () => {
    const { sent } = textOnly()
    fill()
    fireEvent.change(notesField(), { target: { value: 'x'.repeat(1001) } })
    await press(saveButton())
    expect(described(notesField())).toContain('Use at most 1,000 characters. Shorten the notes, then save again.')
    expect(notesField().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(notesField())
    expect(entryRequests(sent)).toEqual([])
  })

  it('counts the name’s two characters as the backend does: one emoji is not enough', async () => {
    const { sent } = textOnly()
    fill()
    fireEvent.change(screen.getByLabelText('Name it'), { target: { value: ' 💊 ' } })
    await press(saveButton())
    expect(described(screen.getByLabelText('Name it'))).toContain('Give it a name of at least 2 letters.')
    expect(document.activeElement).toBe(screen.getByLabelText('Name it'))
    expect(entryRequests(sent)).toEqual([])
  })

  it('leaves characters that don’t show out of the name’s two, as the backend does', async () => {
    const { sent } = textOnly()
    fill()
    // A zero-width space, a word joiner, a soft hyphen and a direction mark show nothing.
    for (const name of ['A\u200b', '\u2060A\u00ad', '\u202aA\u202c']) {
      fireEvent.change(screen.getByLabelText('Name it'), { target: { value: name } })
      await press(saveButton())
      expect(described(screen.getByLabelText('Name it')), JSON.stringify(name)).toContain('Give it a name of at least 2 letters.')
      expect(document.activeElement).toBe(screen.getByLabelText('Name it'))
    }
    expect(entryRequests(sent)).toEqual([])
  })

  it('sends a line or paragraph separator in the name or the place as a space', async () => {
    const { sent } = textOnly()
    fill()
    fireEvent.change(screen.getByLabelText('Name it'), { target: { value: 'Malaria\u2028test' } })
    fireEvent.change(screen.getByLabelText(/Where were you treated/), { target: { value: 'Lagos\u2029General Hospital' } })
    await press(saveButton())
    await screen.findByText('Record added')
    expect(entryRequests(sent)[0]?.body).toEqual(SAVED_BODY)
  })

  it('takes a day from 1 January 1900 to today only, and says so under the field', async () => {
    const { sent } = textOnly()
    fill()
    const when = screen.getByLabelText('When') as HTMLInputElement
    expect(when.min).toBe('1900-01-01')
    for (const day of ['1899-12-31', '2999-01-01', '']) {
      fireEvent.change(when, { target: { value: day } })
      await press(saveButton())
      expect(described(when), day).toContain('Use a real date from 1 January 1900 to today.')
      expect(document.activeElement).toBe(when)
    }
    expect(entryRequests(sent)).toEqual([])
  })

  it.each([
    [429, 'PATIENT_ENTRY_LIMITED', 'You’ve added a lot of records in the last 24 hours. Try again later. What you entered is still here.'],
    [422, 'PATIENT_ENTRY_FILES_NOT_READY', 'Photos can’t be added yet. Save the record without them. What you entered is still here.'],
    [409, 'IDEMPOTENCY_KEY_REUSED', 'Your record wasn’t saved. Please save it again. What you entered is still here.'],
    [400, 'PATIENT_ENTRY_INVALID', 'Check the record’s details and try again. What you entered is still here.'],
  ])('says a %s %s in its own words, never the server’s, and keeps what was entered', async (status, code, words) => {
    textOnly({ save: () => problem(status, code, 'Server words that are never shown (request 7f3c-fictional).') })
    fill()
    await press(saveButton())
    expect(await screen.findByText(words)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Server words|7f3c/)
    expect(notesField().value).toBe('Positive, given ACT')
    expect(saveButton()).toHaveProperty('disabled', false)
  })

  it('makes a new key after 409 IDEMPOTENCY_KEY_REUSED, and keeps it for a retry of the same values', async () => {
    let answer = () => problem(409, 'IDEMPOTENCY_KEY_REUSED', 'This request was already used for a different record.')
    const { sent, headers } = textOnly({ save: () => answer() })
    fill()
    await press(saveButton())
    await screen.findByText(/Your record wasn’t saved/)
    answer = () => problem(503, 'EHR_UNAVAILABLE', 'Down.')
    await press(saveButton())
    await screen.findByText(NOT_SAVED)
    await press(saveButton())
    await waitFor(() => expect(entryRequests(sent)).toHaveLength(3))
    const keys = [0, 1, 2].map(at => headerOf(headers, ENTRIES, at))
    expect(keys[1]).not.toBe(keys[0])
    expect(keys[2]).toBe(keys[1])
  })

  it('says which field the backend refused (400 VALIDATION_FAILED) in its own words, under that field', async () => {
    textOnly({ save: () => json({ type: 'about:blank', title: 'VALIDATION_FAILED', status: 400, code: 'VALIDATION_FAILED',
      detail: 'One or more request fields are invalid.', errors: [
        { field: 'facilityName', messages: ['Server words for the place.'] }, { field: 'notes', messages: ['Server words for the notes.'] },
        { field: 'secret', messages: ['Server words for another field.'] }] }, 400) })
    fill()
    await press(saveButton())
    expect(await screen.findByText('Check the details marked below, then save again. What you entered is still here.')).toBeTruthy()
    expect(described(screen.getByLabelText(/Where were you treated/))).toContain('Use at most 160 characters, on one line.')
    expect(described(notesField())).toContain('Use at most 1,000 characters. Shorten the notes, then save again.')
    expect(document.body.textContent).not.toMatch(/Server words/)
    // Changing a field clears what was said of it.
    fireEvent.change(notesField(), { target: { value: 'Shorter' } })
    expect(described(notesField())).not.toContain('Use at most 1,000')
  })

  it('sends one Save however often it is pressed while it goes', async () => {
    let release: (response: Response) => void = () => {}
    const { sent } = textOnly({ save: () => new Promise<Response>(resolve => { release = resolve }) })
    fill()
    const button = saveButton()
    await press(button)
    fireEvent.click(button)
    fireEvent.submit(dialog().querySelector('form')!)
    expect(entryRequests(sent)).toHaveLength(1)
    expect(button.getAttribute('aria-busy') === 'true' || (button as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { release(json({ entry: { id: ENTRY_ID }, replayed: false }, 201)) })
    expect(await screen.findByText('Record added')).toBeTruthy()
    expect(entryRequests(sent)).toHaveLength(1)
  })
})

import { lagosDay } from '@hid/ui/display'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Camera, FileText, FlaskConical, HeartPulse, ImagePlus, Lock, NotebookPen, Pill, ScanLine, Stethoscope, Syringe, Trash2, Upload } from 'lucide-react'
import { isHidApiError } from '@hid/http'
import { Drawer } from '../kasuwa/interactive'
import { useToast } from '../kasuwa/toast'
import { Alert, Field, IconChip, cx, type Icon } from '../kasuwa/ui'
import { Step } from '../kasuwa/parts'
import { ButtonR, InputR, TextareaR } from './profileParts'
import { useActionFocus } from './actionFocus'
import { FIRST_DAY, NOTES_MAX, PLACE_MAX, TITLE_MAX, cleanOwnRecord, ownRecordLength, titleLongEnough, type OwnRecordInput } from '../patientEntries'
import { EDGE_BODY_MAX_BYTES, jsonBodyBytes } from '../profileParity'
import { saysPatientEntriesNotServed, usePatientEntryFilesServed } from '../patientEntriesServed'
import { fileStartsAsItsType } from '../fileSignature'
import { withoutPhotoMetadata } from '../photoMetadata'
import { useSession } from '../session'

/**
 * "Add a record": a patient keeps their own history: a visit, a test result, a medicine, from any hospital, clinic or
 * pharmacy, and (once photos and files are served) a photo of the paper or the file they were given.
 *
 * hid-system 0181 serves the record as text only, on by default (the owner's decision of 4 Nov 2026), and 0183 its
 * photos and files. The photo step is shown only once photos and files are served (patientEntryFilesServed, below), which
 * 0181 alone never says, so with it the drawer is the kind, the name, the place, the day and the notes. What is sent is
 * what the backend reads (patientEntries.ts cleanOwnRecord): a pasted tab or other control character as a space, CRLF and
 * CR as a newline, each field trimmed. Its limits are checked as the backend counts them before anything is sent: a name
 * of 2 to 160 characters (an emoji is one, and the two must show), a place of at most 160, a day from 1 January 1900 to today in Lagos, notes of
 * at most 1000 (UTF-16 units, as maxLength counts; the count of what is left is said from 100 left). One that is not met
 * is said under its field, which takes focus; nothing is sent. The backend's own refusals, by status and code alone:
 * 400 VALIDATION_FAILED is said under each field it names, in these words; 400 PATIENT_ENTRY_INVALID that the details need
 * checking; 409 IDEMPOTENCY_KEY_REUSED that it wasn't saved (the next Save makes a new key); 422
 * PATIENT_ENTRY_FILES_NOT_READY that photos can't be added yet; 429 PATIENT_ENTRY_LIMITED that a lot were added in
 * the last 24 hours, to try later. A Save answered 200 with replayed: true was saved before (and may have been removed since),
 * so it is said to be saved already, not added. One drawer, top to bottom in the order a person
 * recalls it (what, where, when), the camera within thumb reach on a phone. Photos and files stay in this page's
 * memory until sent and are never kept in the browser; previews are object URLs, let go with their files. Saved as
 * "added by you", so a clinician can tell it apart.
 *
 * Each file's first 8 bytes are read as it is picked, and must be its type's (fileSignature.ts: a JPEG FF D8 FF, a PNG
 * its signature, a PDF "%PDF-"); one whose bytes aren't (a program renamed scan.png, say) is refused ("This file isn't a
 * JPEG, PNG or PDF.") and never listed, so never sent. A photo is then read and kept only without its metadata
 * (photoMetadata.ts: the GPS position where it was taken, the camera's details, any thumbnail, text or further picture;
 * only which way up it goes is kept; never re-encoded, so the picture is unchanged): what is previewed, hashed and sent are those stripped bytes, a new File
 * of the same name and type. A photo that can't be walked cleanly is refused there in plain words and never listed, so
 * never sent. A PDF goes as it is.
 *
 * Save sends the entry alone (POST ehr/me/patient-entries, no file bytes, its body kept under the edge limit), then each
 * photo or file in turn under the saved entry, as staff uploads go: its exact bytes to a signed link, then a confirm
 * (api.uploadOwnRecordDocument). Nothing of a file leaves the device until the Save and that file's upload link have
 * both been answered. hid-system 0181 serves the Save (BACKEND-NEEDS.md §1); where it is not served (hid-system main, or
 * 0181 switched off) the Save's 404 NOT_FOUND is said plainly ("Adding your own records isn't available yet") and what was
 * entered stays in the drawer.
 *
 * Photos and files have their own switch (patientEntryFilesServed): until a records answer has carried
 * `patientEntryFiles: true`, the drawer is for text entries only. It shows no "Take a photo" or "Upload a file", takes
 * no file, and its Save sends the entry alone, with no upload link asked for and nothing sent to storage.
 *
 * A refusal is said in this drawer's own fixed words, chosen by its status and code alone; the server's own words (its
 * message or detail) are never shown. The Save: 404 NOT_FOUND as above; 413, or PATIENT_ENTRY_TOO_LARGE (api.addOwnRecord's
 * own, before sending), that it's too long; anything else "Your record couldn't be saved. Please try again." A file's
 * upload link, PUT and confirm: as below.
 *
 * If a file doesn't go up after the entry is saved, the drawer stays open, says so, and offers Try again: only those
 * files, under the same entry and with their same keys, and no second Save; the saved fields are kept from changing. A
 * file whose earlier try was confirmed though its answer was lost is told so by its replayed upload link (409
 * PATIENT_DOCUMENT_ALREADY_UPLOADED, api.uploadOwnRecordDocument): it counts as uploaded, with no PUT and no confirm.
 * Closing stops what is still on its way and says what was saved; leaving the page stops it too, and says the same once
 * the entry is saved. When a run ends short (the Save refused, or a file not uploaded), focus comes back to Save or Try
 * again if it was lost while the run went; during Try again, a file not yet sent again says Waiting.
 *
 * The backend allows 10 files a day (BACKEND-NEEDS.md §1). A file whose upload link is refused for that (429
 * PATIENT_DOCUMENT_DAILY_LIMIT) says so plainly ("You can add up to 10 photos or files a day. Your record is saved. You
 * can add the rest tomorrow in a new record.") and is not offered Try again; closing keeps the record without it. A file
 * the server finds isn't its type (409 PATIENT_DOCUMENT_TYPE_MISMATCH, at the confirm) says "This file isn't a JPEG, PNG
 * or PDF." and is not offered Try again either: the same bytes would be refused the same way. Nor is one the server won't
 * take for its details or its record (DECLINED_CODES, below), which says "Can't be added". Any other refusal (409
 * PATIENT_DOCUMENT_UPLOAD_INCOMPLETE among them) is a file that didn't upload, which Try again sends again.
 */
const KINDS: ReadonlyArray<{ value: OwnRecordInput['kind']; label: string; icon: Icon; example: string }> = [
  { value: 'visit', label: 'Visit', icon: Stethoscope, example: 'Check-up at Lagos General' },
  { value: 'test', label: 'Test result', icon: FlaskConical, example: 'Malaria test' },
  { value: 'imaging', label: 'Scan or X-ray', icon: ScanLine, example: 'Chest X-ray' },
  { value: 'medicine', label: 'Medicine', icon: Pill, example: 'Amoxicillin 500 mg' },
  { value: 'diagnosis', label: 'Diagnosis', icon: HeartPulse, example: 'Hypertension' },
  { value: 'vaccination', label: 'Vaccine', icon: Syringe, example: 'Hepatitis B, dose 2' },
  { value: 'other', label: 'Other', icon: NotebookPen, example: 'What it was' },
]
// The entry's limits (api.ts PATIENT_ENTRY_*, which the upload enforces again): at most 5, each 1 byte to 10 MB, and these
// types only; and the backend's 10 files a day in all (api.ts PATIENT_DOCUMENT_DAILY_LIMIT_*). Kept here as plain values:
// this page imports only types from api.ts.
const MAX_FILES = 5
const MAX_BYTES = 10 * 1024 * 1024
const MEDIA_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'application/pdf']
const DAILY_FILES = 10
const DAILY_LIMIT_CODE = 'PATIENT_DOCUMENT_DAILY_LIMIT'
const TYPE_MISMATCH_CODE = 'PATIENT_DOCUMENT_TYPE_MISMATCH'
// What each picker offers: the camera a photo, the upload a photo or a PDF. Anything else picked is refused in words.
const CAMERA_TYPES = 'image/jpeg,image/png'
const UPLOAD_TYPES = MEDIA_TYPES.join(',')
const NOT_ADDED = 'Couldn’t add your record'
// The Save's refusals, in this drawer's own words.
// Today's backend doesn't keep a patient's own records yet: not a fault, so nobody is sent to support for it.
const NOT_SET_UP = 'Adding your own records isn’t available yet. What you entered is still here.'
const TOO_LONG = 'It’s too long to send. Shorten the notes, then save again. What you entered is still here.'
const NOT_SAVED = 'Your record couldn’t be saved. Please try again.'
const STILL_HERE = ' What you entered is still here.'
// 30 in the last 24 hours, not in a day: so no day is named.
const LIMITED = `You’ve added a lot of records in the last 24 hours. Try again later.${STILL_HERE}`
const FILES_NOT_READY = `Photos can’t be added yet. Save the record without them.${STILL_HERE}`
const KEY_REUSED = `Your record wasn’t saved. Please save it again.${STILL_HERE}`
const CHECK_DETAILS = `Check the record’s details and try again.${STILL_HERE}`
const CHECK_BELOW = `Check the details marked below, then save again.${STILL_HERE}`
/** What is said under a field the drawer, or the backend, found does not fit; in this drawer's words only. */
type FieldName = 'title' | 'facilityName' | 'occurredOn' | 'notes'
const FIELD_WORDS: Readonly<Record<FieldName, string>> = {
  title: 'Give it a name of at least 2 letters.',
  facilityName: `Use at most ${PLACE_MAX} characters, on one line.`,
  occurredOn: 'Use a real date from 1 January 1900 to today.',
  notes: 'Use at most 1,000 characters. Shorten the notes, then save again.',
}
/** The backend's own words for a refused name are about its length too, so a refused name says both. */
const SERVER_TITLE_WORDS = `Use 2 to ${TITLE_MAX} characters, on one line.`
/** From how many characters left the notes say how many are left. */
const NOTES_NEAR = 100
/**
 * A Save the backend had already taken (200, `replayed: true`: a retry whose first answer was lost). Its record may have been
 * removed since, so it isn't said to be in the list.
 */
const ALREADY_SAVED = 'This record was already saved. Your list shows what is in your records now.'
/** A file whose bytes aren't its type's: refused as it is picked, and said of one the server refuses for it. */
const NOT_ITS_TYPE = 'This file isn’t a JPEG, PNG or PDF.'

/** A photo or file as picked: a photo already without its metadata (the bytes previewed and sent), a PDF as it is. */
interface Picked { id: string; file: File; preview: string | null }
/**
 * Where a photo or file is once its entry is saved. Neither `limited` (refused as today's 10 are added) nor `refused`
 * (the server found it isn't its type) nor `declined` (the server won't take it, or its record) is sent again by Try again.
 */
type Sending = 'sending' | 'sent' | 'failed' | 'limited' | 'refused' | 'declined'
/** What Try again sends again: what isn't uploaded, but for what the server would refuse the same way. */
const sentAgain = (state: Sending | undefined) => state === undefined || state === 'sending' || state === 'failed'
/** The entry this drawer saved: its photos and files go up under it, and Try again uses it. */
interface Saved { id: string; title: string; replayed: boolean }

const today = () => lagosDay()
const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
const notUploadedWords = (count: number) => `${count} of your photos or files didn’t upload.`
// Nothing on the page adds a file to a saved record, so the rest go in a new one.
const DAILY_LIMIT_WORDS = `You can add up to ${DAILY_FILES} photos or files a day. Your record is saved. You can add the rest tomorrow in a new record.`
const SENDING_WORDS: Record<Sending, string> = {
  sending: 'Uploading…', sent: 'Uploaded', failed: 'Didn’t upload', limited: 'Over today’s limit', refused: NOT_ITS_TYPE,
  declined: 'Can’t be added',
}
/** What didn't upload, said plainly: how many, and, when today's limit refused any, that the rest can be added tomorrow. */
const shortWords = (missing: number, overLimit: number) => overLimit > 0 ? `${notUploadedWords(missing)} ${DAILY_LIMIT_WORDS}` : notUploadedWords(missing)

/**
 * The refusals of the upload link and the confirm that the same file would get again: details the server doesn't take, a
 * record with its 5 files, a record or file it doesn't have, or routes it doesn't serve. Told by the code, as the storage
 * the file is PUT to has 400s and 404s of its own, which Try again may get past.
 */
const DECLINED_CODES: ReadonlySet<string> = new Set(['VALIDATION_FAILED', 'PATIENT_DOCUMENT_INVALID', 'PATIENT_DOCUMENT_ENTRY_LIMIT',
  'NOT_FOUND', 'PATIENT_ENTRY_NOT_FOUND', 'PATIENT_DOCUMENT_NOT_FOUND'])

/**
 * What a file's refused upload comes to, by its status and code alone (BACKEND-NEEDS.md §1), never by the server's words:
 * today's 10 files already added (429 PATIENT_DOCUMENT_DAILY_LIMIT, from the upload link), a file the confirm found
 * isn't its type (409 PATIENT_DOCUMENT_TYPE_MISMATCH), or one the server won't take (DECLINED_CODES), none of them sent
 * again; anything else (409 PATIENT_DOCUMENT_UPLOAD_INCOMPLETE, a rate limit on the way, a PUT that failed) didn't upload,
 * and Try again sends it.
 */
function uploadRefused(error: unknown): Exclude<Sending, 'sending' | 'sent'> {
  if (!isHidApiError(error)) return 'failed'
  if (error.status === 429 && error.code === DAILY_LIMIT_CODE) return 'limited'
  if (error.status === 409 && error.code === TYPE_MISMATCH_CODE) return 'refused'
  if (DECLINED_CODES.has(error.code)) return 'declined'
  return 'failed'
}

/**
 * The fields a 400 VALIDATION_FAILED names (its `errors[].field`), in this drawer's words; the server's messages are never
 * read. Empty when it names none the drawer has.
 */
function refusedFields(error: unknown): Partial<Record<FieldName, string>> {
  const named: Partial<Record<FieldName, string>> = {}
  const errors = isHidApiError(error) && Array.isArray(error.details) ? error.details as unknown[] : []
  for (const item of errors) {
    const field = typeof item === 'object' && item !== null ? (item as { field?: unknown }).field : undefined
    if (field === 'title') named.title = SERVER_TITLE_WORDS
    else if (field === 'facilityName' || field === 'occurredOn' || field === 'notes') named[field] = FIELD_WORDS[field]
  }
  return named
}

/** Why the Save was refused, in this drawer's words, by its status and code alone: never the server's own words. */
function notSavedWords(error: unknown, fields: Partial<Record<FieldName, string>>): string {
  // Only the Save's own 404 NOT_FOUND (no backend serves it) reads as "not available yet".
  if (saysPatientEntriesNotServed(error)) return NOT_SET_UP
  if (!isHidApiError(error)) return NOT_SAVED
  if (error.status === 413 || error.code === 'PATIENT_ENTRY_TOO_LARGE') return TOO_LONG
  if (error.status === 429 && error.code === 'PATIENT_ENTRY_LIMITED') return LIMITED
  if (error.status === 422 && error.code === 'PATIENT_ENTRY_FILES_NOT_READY') return FILES_NOT_READY
  if (error.status === 409 && error.code === 'IDEMPOTENCY_KEY_REUSED') return KEY_REUSED
  if (error.status === 400 && error.code === 'VALIDATION_FAILED') return Object.keys(fields).length > 0 ? CHECK_BELOW : CHECK_DETAILS
  if (error.status === 400 && error.code === 'PATIENT_ENTRY_INVALID') return CHECK_DETAILS
  return NOT_SAVED
}

export function AddRecordDrawer({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved?: () => void }) {
  const { api } = useSession()
  const toast = useToast()
  // Whether photos and files are taken (patientEntryFilesServed): without it, no picker and no upload request.
  const filesOffered = usePatientEntryFilesServed()
  const [kind, setKind] = useState<OwnRecordInput['kind']>('visit')
  const [title, setTitle] = useState('')
  const [facility, setFacility] = useState('')
  const [when, setWhen] = useState(today)
  const [notes, setNotes] = useState('')
  const [files, setFiles] = useState<Picked[]>([])
  // While picked photos are read and their metadata taken out: picking again and Save wait for it.
  const [preparing, setPreparing] = useState(false)
  const preparingNow = useRef(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // Why the record wasn't saved, said in the drawer (it stays open, with what was entered).
  const [notSaved, setNotSaved] = useState<{ title: string; message: string } | null>(null)
  // What is said under each field that does not fit, as the drawer checks it or the backend refused it.
  const [fieldProblems, setFieldProblems] = useState<Partial<Record<FieldName, string>>>({})
  const titleProblem = fieldProblems.title
  const titleField = useRef<HTMLInputElement>(null)
  const placeField = useRef<HTMLInputElement>(null)
  const whenField = useRef<HTMLInputElement>(null)
  const notesField = useRef<HTMLTextAreaElement>(null)
  const clearProblem = (field: FieldName) => setFieldProblems(current => {
    if (!(field in current)) return current
    const next = { ...current }
    delete next[field]
    return next
  })
  const [places, setPlaces] = useState<string[]>([])
  const camera = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const example = KINDS.find(k => k.value === kind)?.example ?? 'What it was'
  // Once the Save is answered: the entry, and how far each photo or file has gone under it.
  const [saved, setSaved] = useState<Saved | null>(null)
  const [sending, setSending] = useState<Readonly<Record<string, Sending>>>({})
  const [retrying, setRetrying] = useState(false)
  // In memory only: the Save's key, kept while what it sends is the same (so a retried Save is answered with the same
  // entry), each file's key, kept for Try again, and the one AbortController of what is on its way.
  const entryKey = useRef<{ body: string; key: string } | null>(null)
  const fileKeys = useRef(new Map<string, string>())
  const run = useRef<AbortController | null>(null)
  // Save, which becomes Try again: disabled while a run is on its way, so focus comes back to it when one ends short. With
  // nothing left to try again (only files over today's limit), focus comes back to Close.
  const primary = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const focusAfter = useActionFocus()
  const locked = saved !== null
  const notUploaded = saved ? files.filter(item => sending[item.id] !== 'sent').length : 0
  const overLimit = saved ? files.filter(item => sending[item.id] === 'limited').length : 0
  // What Try again sends: what didn't upload, apart from what the server would refuse the same way.
  const retryable = files.filter(item => sentAgain(sending[item.id]))
  const offersTryAgain = !locked || busy || retryable.length > 0

  // Facilities on Health ID, offered as the patient types; any other place can be typed in full.
  useEffect(() => {
    if (!open || places.length) return
    let live = true
    api.participatingFacilities().then(list => { if (live) setPlaces(list.facilities.map(f => f.name)) }).catch(() => {})
    return () => { live = false }
  }, [open, api, places.length])
  // Previews are object URLs in memory; each is let go when its file is.
  const urls = useRef(new Set<string>())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; urls.current.forEach(URL.revokeObjectURL) }
  }, [])

  /**
   * Takes what was picked, in turn: refused in words when it is not a JPEG, PNG or PDF of 1 byte to 10 MB, or past the
   * entry's 5, or when its first 8 bytes are not its type's; a photo is read and kept only without its metadata, and
   * refused when that can't be done with certainty. Nothing is listed, or previewed, until all of it is ready, and
   * nothing is sent.
   */
  const add = async (list: FileList | null) => {
    if (!list || !filesOffered || busy || locked || preparingNow.current) return
    // Taken now: the picker is emptied as soon as this returns.
    const chosen = Array.from(list)
    preparingNow.current = true
    setPreparing(true)
    setProblem(null)
    let said: string | null = null
    const next: Array<{ id: string; file: File }> = []
    try {
      for (const file of chosen) {
        if (files.length + next.length >= MAX_FILES) { said = `You can add up to ${MAX_FILES} photos or files.`; break }
        if (!MEDIA_TYPES.includes(file.type)) { said = `${file.name} can’t be added. Choose a photo (JPEG or PNG) or a PDF.`; continue }
        if (file.size > MAX_BYTES) { said = `${file.name} is over 10 MB.`; continue }
        if (file.size === 0) { said = `${file.name} is empty.`; continue }
        try {
          if (!await fileStartsAsItsType(file)) { said = `${file.name}: ${NOT_ITS_TYPE}`; continue }
          next.push({ id: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`, file: await withoutPhotoMetadata(file) })
        } catch {
          said = `${file.name} couldn’t be prepared safely. Try another photo.`
        }
      }
    } finally {
      preparingNow.current = false
    }
    // A page left meanwhile keeps nothing, and makes no preview.
    if (!mounted.current) return
    const ready = next.map(({ id, file }): Picked => {
      const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : null
      if (preview) urls.current.add(preview)
      return { id, file, preview }
    })
    setFiles(current => [...current, ...ready])
    setProblem(said)
    setPreparing(false)
  }
  const remove = (id: string) => setFiles(current => current.filter(item => {
    if (item.id === id && item.preview) { URL.revokeObjectURL(item.preview); urls.current.delete(item.preview) }
    return item.id !== id
  }))
  const reset = () => {
    files.forEach(item => { if (item.preview) { URL.revokeObjectURL(item.preview); urls.current.delete(item.preview) } })
    setKind('visit'); setTitle(''); setFacility(''); setWhen(today()); setNotes(''); setFiles([]); setProblem(null); setNotSaved(null); setFieldProblems({})
    setSaved(null); setSending({}); setRetrying(false)
    entryKey.current = null; fileKeys.current = new Map()
  }
  /** Says the record is saved, or, on a replayed Save, that it already was: never that it was added, or is still there. */
  const saySaved = (entry: Saved) => {
    if (entry.replayed) toast.info(ALREADY_SAVED)
    else toast.success({ title: 'Record added', message: `${entry.title} is in your records, marked “added by you”.` })
  }
  /** The same as the drawer closes with files that didn't upload. */
  const sayWithoutFiles = (entry: Saved, missing: number) => {
    const short = shortWords(missing, overLimit)
    toast.warning(entry.replayed ? `${ALREADY_SAVED} ${short}` : { title: 'Your record was saved', message: short })
  }
  const added = (entry: Saved) => {
    saySaved(entry)
    reset(); onSaved?.(); onClose()
  }

  /**
   * Sends `items` in turn under the saved entry; each failure is kept, and nothing more is sent once `controller` is
   * aborted. A file refused for today's limit, or as not its type, is kept as such; the backend decides for each file,
   * so the rest still go. `heldBack` counts the files refused so before, which Try again doesn't send: the record is
   * complete only when there are none.
   */
  const send = async (entry: Saved, items: readonly Picked[], controller: AbortController, heldBack = 0) => {
    let short = 0
    for (const item of items) {
      if (controller.signal.aborted) return
      setSending(current => ({ ...current, [item.id]: 'sending' }))
      let key = fileKeys.current.get(item.id)
      if (!key) { key = crypto.randomUUID(); fileKeys.current.set(item.id, key) }
      try {
        await api.uploadOwnRecordDocument(entry.id, item.file, key, controller.signal)
        setSending(current => ({ ...current, [item.id]: 'sent' }))
      } catch (cause) {
        if (controller.signal.aborted) return
        short += 1
        const state = uploadRefused(cause)
        setSending(current => ({ ...current, [item.id]: state }))
      }
    }
    if (controller.signal.aborted || run.current !== controller) return
    run.current = null
    if (short === 0 && heldBack === 0) { setBusy(false); added(entry); return }
    setBusy(false); setRetrying(false)
    focusAfter(() => primary.current ?? closeButton.current)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    // One run at a time, also before the render that shows it busy; and none while picked photos are being prepared.
    if (busy || run.current || preparingNow.current) return
    // After the entry is saved, the same button is Try again: only what didn't upload, under the same entry, and never
    // what today's limit refused or the server found isn't its type.
    if (saved) {
      const again = retryable
      if (again.length === 0) return
      const controller = new AbortController()
      run.current = controller
      // Each goes up again in its turn: until then it says Waiting, not that it didn't upload.
      setSending(current => {
        const next = { ...current }
        for (const item of again) delete next[item.id]
        return next
      })
      setBusy(true); setRetrying(true)
      await send(saved, again, controller, notUploaded - again.length)
      return
    }
    // Save is never silently off: what does not fit is said under its field, and focus goes to the first of them. Counted
    // as the backend counts it, on what would be sent.
    const entry: OwnRecordInput = cleanOwnRecord({ kind, title, facilityName: facility, occurredOn: when, notes })
    const problems: Partial<Record<FieldName, string>> = {}
    if (!titleLongEnough(title) || entry.title.length > TITLE_MAX) problems.title = FIELD_WORDS.title
    if ((entry.facilityName ?? '').length > PLACE_MAX) problems.facilityName = FIELD_WORDS.facilityName
    if (!/^\d{4}-\d{2}-\d{2}$/.test(when) || when < FIRST_DAY || when > today()) problems.occurredOn = FIELD_WORDS.occurredOn
    if (ownRecordLength(notes) > NOTES_MAX) problems.notes = FIELD_WORDS.notes
    setFieldProblems(problems)
    const first = problems.title ? titleField : problems.facilityName ? placeField : problems.occurredOn ? whenField : problems.notes ? notesField : null
    if (first) { setNotSaved(null); first.current?.focus(); return }
    setProblem(null)
    // Production's edge refuses a body over 8000 bytes: one that would be is not sent at all (api.addOwnRecord checks again).
    if (jsonBodyBytes(entry) > EDGE_BODY_MAX_BYTES) {
      setNotSaved({ title: NOT_ADDED, message: TOO_LONG })
      return
    }
    const body = JSON.stringify(entry)
    // One key per Save, sent again while what it sends is the same, so a retry is answered with the same entry.
    const held = entryKey.current?.body === body ? entryKey.current : { body, key: crypto.randomUUID() }
    entryKey.current = held
    const controller = new AbortController()
    run.current = controller
    // What goes up is what is picked now: picking and removing wait while it saves. Nothing, while uploads aren't taken.
    const items = filesOffered ? files : []
    setBusy(true); setNotSaved(null)
    let answer: { id: string; replayed: boolean }
    try {
      answer = await api.addOwnRecord(entry, held.key, controller.signal)
    } catch (cause) {
      if (controller.signal.aborted || run.current !== controller) return
      run.current = null
      setBusy(false)
      // The key was used for other values: the next Save makes a new one.
      if (isHidApiError(cause) && cause.status === 409 && cause.code === 'IDEMPOTENCY_KEY_REUSED') entryKey.current = null
      // In this drawer's own words, never the server's; a field the backend refused is said under it.
      const fields = isHidApiError(cause) && cause.status === 400 && cause.code === 'VALIDATION_FAILED' ? refusedFields(cause) : {}
      setFieldProblems(fields)
      setNotSaved({ title: NOT_ADDED, message: notSavedWords(cause, fields) })
      // Save was disabled while it went: focus comes back to it, in the drawer, if it was lost meanwhile.
      focusAfter(() => primary.current)
      return
    }
    if (controller.signal.aborted || run.current !== controller) return
    entryKey.current = null
    // The fields show what was saved, and are kept from changing: the photos and files go up under it.
    setKind(entry.kind); setTitle(entry.title); setFacility(entry.facilityName ?? ''); setWhen(entry.occurredOn); setNotes(entry.notes ?? '')
    const entrySaved = { id: answer.id, title: entry.title, replayed: answer.replayed }
    setSaved(entrySaved)
    await send(entrySaved, items, controller)
  }

  /**
   * Closing (or the page closing the drawer) stops whatever is on its way. Once the entry is saved, it is said that it
   * was, and how many photos or files didn't upload, and the drawer starts afresh; a Save still waiting for its answer
   * is stopped, and what was entered stays for when the drawer opens again.
   */
  const stop = () => {
    const controller = run.current
    run.current = null
    controller?.abort()
    if (saved) {
      const missing = files.filter(item => sending[item.id] !== 'sent').length
      if (missing === 0) saySaved(saved)
      else sayWithoutFiles(saved, missing)
      setBusy(false); reset(); onSaved?.()
      return
    }
    if (controller) {
      setBusy(false)
      toast.info({ title: 'Saving stopped', message: 'What you entered is still in Add a record. Save it again to finish.' })
    }
  }
  const close = () => { stop(); onClose() }
  /**
   * Leaving the page (Back on a phone, signing out) stops what is on its way too. Once the entry is saved, it is said that
   * it was and what didn't upload, as closing says it, so nothing is lost without a word; a Save not yet answered is
   * stopped quietly, as what was entered goes with the page.
   */
  const leave = () => {
    const controller = run.current
    run.current = null
    controller?.abort()
    const missing = saved ? files.filter(item => sending[item.id] !== 'sent').length : 0
    if (saved && missing > 0) sayWithoutFiles(saved, missing)
  }
  const stopRef = useRef(stop)
  const leaveRef = useRef(leave)
  useEffect(() => { stopRef.current = stop; leaveRef.current = leave })
  useEffect(() => { if (!open) stopRef.current() }, [open])
  useEffect(() => () => { leaveRef.current() }, [])

  // Said beside each photo or file once its entry is saved: uploaded, uploading, waiting its turn, or didn't upload.
  const progress = (id: string): string | null => {
    const state = sending[id]
    if (state) return SENDING_WORDS[state]
    return busy && locked ? 'Waiting' : null
  }
  const listId = useMemo(() => `own-record-places-${Math.random().toString(36).slice(2)}`, [])
  // The notes' limit, and from 100 left, how many are left: counted as the backend counts them.
  const notesLeft = NOTES_MAX - ownRecordLength(notes)
  const notesHint = notesLeft > NOTES_NEAR ? 'Up to 1,000 characters.'
    : notesLeft >= 0 ? `${notesLeft} ${notesLeft === 1 ? 'character' : 'characters'} left.` : `${-notesLeft} too many.`
  const lockedLook = 'read-only:bg-subtle read-only:text-ink-2'
  return <Drawer open={open} onClose={close} title="Add a record" icon={<IconChip icon={FileText} tone="brand" />}
    description={filesOffered ? 'A visit, result or medicine from anywhere, with a photo of the paper.' : 'A visit, result or medicine from anywhere.'}
    footer={<><ButtonR ref={closeButton} onClick={close} disabled={busy}>{locked ? 'Close' : 'Cancel'}</ButtonR>
      {offersTryAgain && <ButtonR ref={primary} variant="primary" type="submit" form="own-record-form" loading={busy} disabled={busy || preparing}>{(locked && !busy) || retrying ? 'Try again' : 'Save record'}</ButtonR>}</>}>
    <form id="own-record-form" noValidate onSubmit={event => void submit(event)} className="flex flex-col gap-4">
      <Step n={1} title="What is it?">
        <fieldset className="m-0 border-0 p-0">
          <legend className="sr-only">Kind of record</legend>
          <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-tray p-1.5">
            {KINDS.map(k => <label key={k.value} className={cx('flex min-h-16 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl px-2 py-3 text-center text-[12px] font-medium ring-1 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand',
              kind === k.value ? 'bg-surface text-brand-ink ring-brand shadow-[var(--shadow-xs)]' : 'bg-surface/60 text-ink-2 ring-transparent hover:bg-surface',
              locked && 'cursor-not-allowed', locked && kind !== k.value && 'opacity-60')}>
              <input type="radio" name="own-record-kind" value={k.value} checked={kind === k.value} disabled={locked} onChange={() => setKind(k.value)} className="sr-only" />
              <k.icon className="size-5" aria-hidden />{k.label}</label>)}
          </div>
        </fieldset>
        <Field label="Name it" htmlFor="own-record-title" errorId="own-record-title-problem" error={titleProblem}>
          <InputR id="own-record-title" ref={titleField} required minLength={2} maxLength={TITLE_MAX} value={title} placeholder={`e.g. ${example}`} readOnly={locked} className={lockedLook}
            onChange={e => { setTitle(e.target.value); if (titleLongEnough(e.target.value)) clearProblem('title') }}
            aria-invalid={titleProblem ? true : undefined} aria-describedby={titleProblem ? 'own-record-title-problem' : undefined} />
        </Field>
      </Step>
      <Step n={2} title="Where and when">
        <Field label="Where were you treated?" hint="Hospital, clinic, lab or pharmacy" hintId="own-record-place-hint" htmlFor="own-record-place" optional
          errorId="own-record-place-problem" error={fieldProblems.facilityName}>
          <InputR id="own-record-place" ref={placeField} list={listId} maxLength={PLACE_MAX} value={facility} readOnly={locked} className={lockedLook}
            onChange={e => { setFacility(e.target.value); clearProblem('facilityName') }} placeholder="Start typing a name"
            aria-invalid={fieldProblems.facilityName ? true : undefined}
            aria-describedby={fieldProblems.facilityName ? 'own-record-place-problem' : 'own-record-place-hint'} />
          <datalist id={listId}>{places.map(name => <option key={name} value={name} />)}</datalist>
        </Field>
        <Field label="When" htmlFor="own-record-when" errorId="own-record-when-problem" error={fieldProblems.occurredOn}>
          <InputR id="own-record-when" ref={whenField} type="date" required min={FIRST_DAY} max={today()} value={when} readOnly={locked} className={lockedLook}
            onChange={e => { setWhen(e.target.value); clearProblem('occurredOn') }}
            aria-invalid={fieldProblems.occurredOn ? true : undefined} aria-describedby={fieldProblems.occurredOn ? 'own-record-when-problem' : undefined} />
        </Field>
      </Step>
      <Step n={3} title={filesOffered ? 'Photos and notes' : 'Notes'} hint="Optional">
        {filesOffered && <div id="own-record-photos" aria-busy={preparing || undefined}>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => camera.current?.click()} disabled={files.length >= MAX_FILES || busy || locked || preparing}
              className="flex h-20 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-line-strong bg-surface text-[13px] font-medium text-ink hover:border-brand hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50">
              <Camera className="size-5 text-brand" aria-hidden />Take a photo</button>
            <button type="button" onClick={() => upload.current?.click()} disabled={files.length >= MAX_FILES || busy || locked || preparing}
              className="flex h-20 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-line-strong bg-surface text-[13px] font-medium text-ink hover:border-brand hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50">
              <Upload className="size-5 text-brand" aria-hidden />Upload a file</button>
          </div>
          <input ref={camera} type="file" accept={CAMERA_TYPES} capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={e => { void add(e.target.files); e.target.value = '' }} />
          <input ref={upload} type="file" accept={UPLOAD_TYPES} multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={e => { void add(e.target.files); e.target.value = '' }} />
          <p className="m-0 mt-1.5 text-[12px] text-ink-3">Up to {MAX_FILES} photos (JPEG or PNG) or PDFs, 10 MB each, and {DAILY_FILES} a day. A photo of a result slip or prescription works well. Where a photo was taken and the camera’s details are removed before it’s sent.</p>
          {problem && <p role="alert" className="m-0 mt-2 text-[13px] font-medium text-danger-ink">{problem}</p>}
          {files.length > 0 && <ul className="m-0 mt-3 grid list-none grid-cols-1 gap-2 p-0">
            {files.map(item => <li key={item.id} className="flex items-center gap-3 rounded-xl bg-surface p-2 ring-1 ring-line">
              {item.preview ? <img src={item.preview} alt="" className="size-12 shrink-0 rounded-lg object-cover" />
                : <span className="inline-flex size-12 shrink-0 items-center justify-center rounded-lg bg-danger-soft text-danger-ink"><FileText className="size-5" aria-hidden /></span>}
              <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium text-ink">{item.file.name}</span>
                <span className={cx('block text-[12px]', ['failed', 'limited', 'refused', 'declined'].includes(sending[item.id] ?? '') ? 'font-medium text-danger-ink' : 'text-ink-3')}>
                  {[size(item.file.size), progress(item.id)].filter(Boolean).join(' · ')}</span></span>
              {!busy && !locked && !preparing && <button type="button" onClick={() => remove(item.id)} aria-label={`Remove ${item.file.name}`} className="inline-flex size-11 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-ink-3 hover:bg-danger-soft hover:text-danger-ink sm:size-9"><Trash2 className="size-4" aria-hidden /></button>}
            </li>)}
          </ul>}
          {files.length === 0 && <div aria-hidden="true" className="mt-3 flex items-center gap-2 text-[12px] text-ink-3"><ImagePlus className="size-4" />No photos yet</div>}
        </div>}
        <Field label="Anything else to note?" htmlFor="own-record-notes" optional hintId="own-record-notes-hint" hint={notesHint}
          errorId="own-record-notes-problem" error={fieldProblems.notes}>
          <TextareaR id="own-record-notes" ref={notesField} rows={3} maxLength={NOTES_MAX} value={notes} readOnly={locked} className={lockedLook}
            onChange={e => { setNotes(e.target.value); clearProblem('notes') }} placeholder="Dose, results, what the doctor said"
            aria-invalid={fieldProblems.notes ? true : undefined}
            aria-describedby={fieldProblems.notes ? 'own-record-notes-problem' : 'own-record-notes-hint'} />
        </Field>
      </Step>
      <p className="m-0 flex gap-2 text-[12px] text-ink-3"><Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />Marked “added by you”, so a clinician knows it came from you. Health workers who can open your records can see it.</p>
      {notSaved && <Alert intent="warning" size="sm" title={notSaved.title}>{notSaved.message}</Alert>}
      {/* Today's limit says itself that the record is saved, so it isn't said twice. */}
      {locked && !busy && notUploaded > 0 && <Alert intent="warning" size="sm" title="Not everything uploaded">
        {saved?.replayed ? `${ALREADY_SAVED} ` : overLimit > 0 ? '' : 'Your record was saved. '}{shortWords(notUploaded, overLimit)} {retryable.length > 0 ? 'Try again, or close' : 'Close'} to keep your record without them.</Alert>}
    </form>
  </Drawer>
}

import { isHidApiError, plainErrorText, retryAfterSeconds } from '@hid/http'
import { parsePatientEntries, type PatientEntry, type PatientRecords } from './api'
import type { CardShareScope } from './cardShares'
import { IMPORTED_HEALTH_FIELDS, parseImportedHealthProfile, parseImportedRecords, type ImportedHealthProfile, type ImportedMedicalRecord } from './importedRecords'
import { HEALTH_FIELDS, type HealthFields } from './profileParity'

/**
 * What the page a card link opens reads (BACKEND-NEEDS.md §2; docs/INTERFACE_CONTRACT.md §59 of hid-system): the link's two
 * secrets, the open view, its records, and the words for each refusal. No request is made here (cardReceiverApi.ts).
 */

const text = (value: unknown, limit = 320): string | null =>
  typeof value === 'string' && value.trim() !== '' && value.length <= limit ? value.trim() : null
const time = (value: unknown): string | null => {
  const found = text(value, 64)
  return found && !Number.isNaN(Date.parse(found)) ? found : null
}
const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (values as readonly string[]).includes(value) ? value as T : null

/** The link's secret: 32 random bytes, base64url, 43 characters. Anything else is a link that isn't complete. */
export const isCardToken = (value: string) => /^[A-Za-z0-9_-]{43}$/.test(value)

/**
 * The "Stop these emails" token in both card emails (/card/stop#<stopToken>): the link's id, a dot, and 43 base64url characters
 * (hid-system's card-links.service.ts STOP_TOKEN). It is not the card's token and cannot open the card.
 */
export const isStopToken = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/.test(value)

/**
 * What verify (and every later view read) answers: who the card is, what the link allows and until when. No photo: the
 * backend shares none.
 */
export interface CardView {
  viewId: string
  card: { fullName: string; healthId: string; ninVerified: boolean | null }
  scope: CardShareScope
  sharedBy: string
  recipientHint: string
  reference: string
  expiresAt: string
  viewExpiresAt: string
}

export function parseCardView(value: unknown): CardView {
  const answer = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const card = (typeof answer.card === 'object' && answer.card !== null ? answer.card : {}) as Record<string, unknown>
  const viewId = text(answer.viewId, 100), fullName = text(card.fullName, 200), healthId = text(card.healthId, 40)
  const scope = oneOf(['card', 'card_and_records'] as const, answer.scope)
  const expiresAt = time(answer.expiresAt), viewExpiresAt = time(answer.viewExpiresAt)
  if (!viewId || !fullName || !healthId || !scope || !expiresAt || !viewExpiresAt) throw new Error('The card could not be read.')
  return {
    viewId, scope, expiresAt, viewExpiresAt,
    card: { fullName, healthId, ninVerified: typeof card.ninVerified === 'boolean' ? card.ninVerified : null },
    // The backend's name is sharedByFirstName (null when it has none); then the first word of the card's name.
    sharedBy: text(answer.sharedByFirstName, 100) ?? fullName.split(' ')[0] ?? fullName,
    recipientHint: text(answer.recipientHint, 320) ?? 'the address it was sent to',
    reference: text(answer.reference, 20) ?? '',
  }
}

/** How many of each list the backend sends, newest first. */
const LIST_LIMIT = 50

/** What a card-and-records link's answer lists. One that is missing, or can't be read, is said, never shown as empty. */
export type CardRecordList = 'encounters' | 'notes' | 'importedRecords' | 'importedHealthProfile' | 'patientEntries'
/** The records a card-and-records link shows. */
export interface CardRecords {
  encounters: PatientRecords['encounters']
  encountersMore: boolean
  notes: PatientRecords['notes']
  notesMore: boolean
  importedRecords: ImportedMedicalRecord[]
  importedRecordsMore: boolean
  /** The parts that couldn't be read, so nothing of them is shown. */
  unread: ReadonlyArray<CardRecordList>
  importedHealthProfile: ImportedHealthProfile | null
  healthProfile: HealthFields | null
  /** The patient has never saved health information here: until they do, their own Home card shows their old account's too. */
  healthNeverSaved: boolean
  /** The health fields the answer left out (not sent at all, as opposed to sent empty): shown as "Not available". */
  healthProfileAbsent: ReadonlyArray<keyof HealthFields>
  patientEntries: PatientEntry[]
  patientEntriesMore: boolean
  limit: number
}

/**
 * ehr-api's names for the health fields in a card link's records answer (hid-system's card-share-records.service.ts):
 * `medications` and `notes` where the patient's own profile says `currentMedications` and `medicalNotes`.
 * Either name is read, the answer's own first.
 */
const CARD_HEALTH_NAMES: Readonly<Record<keyof HealthFields, readonly string[]>> = {
  bloodGroup: ['bloodGroup'], genotype: ['genotype'], allergies: ['allergies'], chronicConditions: ['chronicConditions'],
  currentMedications: ['medications', 'currentMedications'], medicalNotes: ['notes', 'medicalNotes'],
}

function readHealthProfile(value: unknown): { fields: HealthFields | null; absent: Array<keyof HealthFields> } {
  // Null says nothing was entered; no answer about it at all says nothing.
  if (value === null) return { fields: null, absent: [] }
  const row = (typeof value === 'object' ? value : {}) as Record<string, unknown>
  // Null is a field the patient left empty; anything but words or null is no answer.
  const sent = (field: keyof HealthFields) => CARD_HEALTH_NAMES[field].find(name => Object.prototype.hasOwnProperty.call(row, name)
    && (row[name] === null || typeof row[name] === 'string'))
  const absent = HEALTH_FIELDS.filter(field => !sent(field))
  const fields = Object.fromEntries(HEALTH_FIELDS.map(field => {
    const words = row[sent(field) ?? '']
    return [field, typeof words === 'string' ? words.trim() || null : null]
  })) as unknown as HealthFields
  return { fields: HEALTH_FIELDS.every(field => fields[field] === null) ? null : fields, absent }
}

const listed = <T>(value: unknown): T[] | null => Array.isArray(value) ? value as T[] : null

const currentVersions = (records: readonly ImportedMedicalRecord[]): ImportedMedicalRecord[] =>
  records.map(record => ({ ...record, versions: record.versions.filter(version => version.id === record.currentVersionId) }))
/** The photos and files of a record the patient added are not shared: the backend sends none, and the page says so. */
const withoutFiles = (entries: readonly PatientEntry[]): PatientEntry[] => entries.map(entry => ({ ...entry, documents: [] }))

/**
 * The older records of a card link's answer, or null when they can't be read. Each file carries its id, name and type
 * only, as nothing opens from this page; the reader they share with the patient's own page wants to know whether a file
 * can be opened, so each is given as `available` (the page then says it can't be opened here, and not that a check is
 * still to come). Only the version the record stands at now is shown, as the backend sends no other.
 */
function readImportedRecords(value: unknown): ImportedMedicalRecord[] | null {
  if (!Array.isArray(value)) return null
  const object = (item: unknown): item is Record<string, unknown> => typeof item === 'object' && item !== null
  try {
    return currentVersions(parseImportedRecords(value.map((record: unknown) => object(record) && Array.isArray(record.files)
      ? { ...record, files: record.files.map((file: unknown) => object(file) ? { ...file, accessStatus: 'available' } : file) } : record)))
  } catch { return null }
}

/** Null, or a profile with nothing in any field, says there is nothing from an older account; any other that shows nothing couldn't be read. */
function saysNoOlderProfile(value: unknown): boolean {
  if (value === null) return true
  const content = typeof value === 'object' ? (value as { content?: unknown }).content : undefined
  return typeof content === 'object' && content !== null && !Array.isArray(content)
    && Object.entries(content).every(([field, held]) => held === null || held === ''
      || ((IMPORTED_HEALTH_FIELDS as readonly string[]).includes(field) && parseImportedHealthProfile({ content: { [field]: held } }) === null))
}

export function parseCardRecords(value: unknown): CardRecords {
  const answer = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const imported = readImportedRecords(answer.importedRecords)
  let importedHealth: ImportedHealthProfile | null = null
  try { importedHealth = answer.importedHealthProfile ? parseImportedHealthProfile(answer.importedHealthProfile) : null } catch { importedHealth = null }
  const health = readHealthProfile(answer.healthProfile)
  const encounters = listed<PatientRecords['encounters'][number]>(answer.encounters), notes = listed<PatientRecords['notes'][number]>(answer.notes)
  const entries = parsePatientEntries(answer.patientEntries)
  const read: Record<CardRecordList, boolean> = { encounters: encounters !== null, notes: notes !== null, importedRecords: imported !== null,
    importedHealthProfile: importedHealth !== null || saysNoOlderProfile(answer.importedHealthProfile), patientEntries: entries !== null }
  return {
    encounters: encounters ?? [], encountersMore: answer.encountersMore === true,
    notes: notes ?? [], notesMore: answer.notesMore === true,
    importedRecords: imported ?? [], importedRecordsMore: answer.importedRecordsMore === true,
    unread: (Object.keys(read) as CardRecordList[]).filter(part => !read[part]),
    importedHealthProfile: importedHealth,
    healthProfile: health.fields, healthNeverSaved: answer.healthProfile === null, healthProfileAbsent: health.absent, patientEntries: withoutFiles(entries ?? []),
    patientEntriesMore: answer.patientEntriesMore === true, limit: typeof answer.limit === 'number' ? answer.limit : LIST_LIMIT,
  }
}

/**
 * The patient's own records and health information as a card link shows them, for their preview of it (CardLinkPreview.tsx):
 * the backend's rules (docs/INTERFACE_CONTRACT.md §59 of hid-system) put to what the patient's own pages read. `saved` is
 * the health information they saved here; null where it isn't served, and `healthFailed` where it couldn't be read.
 */
export function cardRecordsOf(own: Partial<PatientRecords>, saved: (HealthFields & { rowVersion: number }) | null, healthFailed: boolean): CardRecords {
  const entries = own.patientEntries, never = saved?.rowVersion === 0
  const fields = saved && !never ? Object.fromEntries(HEALTH_FIELDS.map(field => [field, saved[field]?.trim() || null])) as unknown as HealthFields : null
  return {
    encounters: (own.encounters ?? []).filter(visit => visit.status === 'completed').slice(0, LIST_LIMIT),
    encountersMore: own.truncated?.encounters === true || (own.encounters ?? []).filter(visit => visit.status === 'completed').length > LIST_LIMIT,
    notes: (own.notes ?? []).filter(note => note.status === 'signed' || note.status === 'amended').slice(0, LIST_LIMIT),
    notesMore: own.truncated?.notes === true || (own.notes ?? []).filter(note => note.status === 'signed' || note.status === 'amended').length > LIST_LIMIT,
    importedRecords: currentVersions(own.importedRecords ?? []).slice(0, LIST_LIMIT), importedRecordsMore: (own.importedRecords ?? []).length > LIST_LIMIT,
    // Records they added that aren't served are not none: the card says that it couldn't show them, and so does this.
    unread: entries ? [] : ['patientEntries'],
    importedHealthProfile: own.importedHealthProfile ?? null,
    healthProfile: fields && HEALTH_FIELDS.some(field => fields[field] !== null) ? fields : null, healthNeverSaved: never,
    // No answer about it at all (it isn't served) is not "Not stated".
    healthProfileAbsent: saved || healthFailed ? [] : HEALTH_FIELDS,
    patientEntries: withoutFiles((entries ?? []).slice(0, LIST_LIMIT)), patientEntriesMore: own.patientEntriesMore === true || (entries ?? []).length > LIST_LIMIT,
    limit: LIST_LIMIT,
  }
}

/** How long the backend keeps a view open: what the page goes by where this device's clock can't be right. */
const VIEW_MS = 30 * 60_000
/** How long a view just opened lasts: 30 minutes, or until its link ends where that comes first. */
export const viewLasts = (view: CardView) => Math.max(0, VIEW_MS - Math.max(0, Date.parse(view.viewExpiresAt) - Date.parse(view.expiresAt)))
/** When the page closes, as the backend's times have it: with the view, or with the link where that ends first. */
export const viewCloses = (view: CardView) => Date.parse(view.expiresAt) < Date.parse(view.viewExpiresAt) ? view.expiresAt : view.viewExpiresAt

/**
 * Whether a refusal of a code request or a code says that the link opens nothing now: it ended or ran out, it is paused after
 * too many wrong codes, or there never was such a link. The page says the same for each of them, and names no patient.
 */
export const saysLinkShut = (error: unknown) => isHidApiError(error)
  && (error.code === 'CARD_SHARE_ENDED' || error.code === 'CARD_SHARE_LOCKED' || (error.status === 410 && error.code !== 'CARD_SHARE_CODE_EXPIRED'))

/**
 * Whether a refusal of a view's reads says the view is over. The backend answers one 410 for every cause (its link
 * ended, its time ran out, it was closed or opened again elsewhere), so the page can't say which.
 */
export const saysViewEnded = (error: unknown) => isHidApiError(error) && error.status === 410
/** The same for the check every 30 seconds, where a 404 (card links switched off meanwhile) ends the view too. */
export const saysViewGone = (error: unknown) => saysViewEnded(error) || (isHidApiError(error) && error.status === 404)

const minutesOf = (seconds: number | null) => seconds && seconds > 0 ? Math.max(1, Math.ceil(seconds / 60)) : null
/** The longest wait for a new code said in minutes. A longer one is the day's limit, which starts again at midnight. */
const LONGEST_WAIT_MINUTES = 90

const CODE_STOPPED = 'That code has stopped working. Ask for a new one.'
/** Whether a refusal of a code says it works no more (it ran out, was used, or that was its last try). A new one can be asked for once the wait since the last is over. */
export const saysCodeStopped = (error: unknown) => isHidApiError(error)
  && (error.code === 'CARD_SHARE_CODE_EXPIRED' || (error.code === 'CARD_SHARE_CODE_WRONG' && error.attemptsLeft === 0))

/** The words for a refused code request, code or stop, for the person who received the link, where trying again can help (saysLinkShut: it can't). Never the server's. */
export function receiverProblem(error: unknown, step: 'code' | 'verify' | 'stop'): string {
  if (isHidApiError(error)) {
    switch (error.code) {
      case 'CARD_SHARE_LINK_INVALID': return 'This link isn’t complete. Open it again from your email.'
      case 'CARD_SHARE_CODE_LIMITED': {
        const minutes = minutesOf(retryAfterSeconds(error))
        if (minutes && minutes > LONGEST_WAIT_MINUTES) return 'Too many codes asked for today. Try again tomorrow.'
        return minutes ? `Too many codes asked for. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.` : 'Too many codes asked for. Try again later.'
      }
      case 'CARD_SHARE_CODE_EXPIRED': return CODE_STOPPED
      case 'CARD_SHARE_CODE_WRONG': {
        const left = error.attemptsLeft
        // The last try: the backend takes this code no more.
        if (left === 0) return CODE_STOPPED
        // A right code entered in a browser other than the one that asked for it counts as wrong (the backend's rule).
        return `That code isn’t right. Check the newest email, and enter the code in the browser where you asked for it.${left !== null ? ` ${left} ${left === 1 ? 'try' : 'tries'} left.` : ''}`
      }
      default: break
    }
    if (error.code.startsWith('TURNSTILE_')) return 'We couldn’t check this browser. Try again.'
    if (error.status === 429) return 'Too many tries from this connection. Wait a minute and try again.'
  }
  return plainErrorText(error, step === 'stop' ? 'We couldn’t stop the emails. Try again.' : 'Something went wrong. Try again.',
    { statuses: { 400: 'Something went wrong. Try again.', 404: 'Something went wrong. Try again.', 410: 'Something went wrong. Try again.' } })
}

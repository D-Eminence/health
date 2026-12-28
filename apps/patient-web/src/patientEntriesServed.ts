import { useSyncExternalStore } from 'react'
import { isHidApiError } from '@hid/http'

/**
 * Whether the backend serves the records a patient adds themselves ("Add a record", hid-system 0181, BACKEND-NEEDS.md §1:
 * the entry, the list in the records answer and its pages, and the removal), as this page has learned it from the
 * backend's own answers. 0181 serves them on by default (the owner's decision of 4 Nov 2026, after legal approval); there
 * is no website switch. hid-system main, and 0181 switched off (PATIENT_ENTRIES_ENABLED=false), answer as if not built.
 *
 * What says so: the records answer (GET ehr/me/records, the Records page's own read, which lists the first page)
 * carrying the key `patientEntries` as a list, or a Save (POST ehr/me/patient-entries) answering 201. What says it is
 * not: a records answer without that key (today's), or the Save answering 404 with code NOT_FOUND (ehr-api's answer for
 * a path it does not route; a 404 with no code reads the same), and only while nothing has said otherwise. A Save's 404
 * with any other code is the served route's own refusal and says nothing here, nor does a `patientEntries` that is not a
 * list. Held in memory for the page's life, as shareServed.ts holds its own.
 *
 * `null` until an answer has said either (treated as not served). Once served, it stays served for the page's life.
 *
 * Photos and files are a second, separate signal (the coordinator's decision of 4 November): being served says only that
 * text entries work. Uploads are offered only once a records answer has carried `patientEntryFiles: true`
 * (patientEntryFilesServed below); a Save's 201 says nothing of them. So with `patientEntries` and no such flag, "Added
 * by you" and the drawer's text entry work, and the drawer offers no photo or file picker and sends no upload request.
 * hid-system 0181 is text only and sends no such flag; 0183 (#381), which serves the files, sends it while files are on.
 */
type Served = boolean | null

let served: Served = null
const listeners = new Set<() => void>()

function changed() { for (const listener of listeners) listener() }

/** Records what an answer said: `true` once and for all, `false` only while nothing has said otherwise. */
export function learnPatientEntriesServed(value: boolean): void {
  if (served === true || served === value) return
  served = value
  changed()
}

export function patientEntriesServed(): Served { return served }

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The same, re-rendering the caller when it is learned. */
export function usePatientEntriesServed(): Served {
  return useSyncExternalStore(subscribe, patientEntriesServed, patientEntriesServed)
}

/**
 * Whether the backend takes the photos and files of a patient's own records (their upload link, the PUT and the
 * confirm), as this page has learned it: only the records answer (GET ehr/me/records) carrying `patientEntryFiles` as
 * exactly `true` says so. Anything else (the key missing, `false`, a string) says nothing, and nothing ever says they are
 * not taken: `false` until the flag is seen, then `true` for the page's life. Held in memory only, like the rest here.
 */
let filesServed = false

/** Records that a records answer carried `patientEntryFiles: true`. Never turned off again. */
export function learnPatientEntryFilesServed(): void {
  if (filesServed) return
  filesServed = true
  changed()
}

export function patientEntryFilesServed(): boolean { return filesServed }

/** The same, re-rendering the caller when it is learned. */
export function usePatientEntryFilesServed(): boolean {
  return useSyncExternalStore(subscribe, patientEntryFilesServed, patientEntryFilesServed)
}

/** For tests: forget what was learned (both signals), as a new page would. */
export function forgetPatientEntriesServed(): void {
  served = null
  filesServed = false
  changed()
}

/**
 * Whether a refusal of the Save says the routes are not served: a 404 whose code is NOT_FOUND. A served route's 404
 * always carries its own code (PATIENT_ENTRY_NOT_FOUND and the like), never NOT_FOUND.
 */
export function saysPatientEntriesNotServed(error: unknown): boolean {
  return isHidApiError(error) && error.status === 404 && error.code === 'NOT_FOUND'
}

import { useEffect, useRef, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import type { ClinicalRecord, Encounter } from '../../../staff/api'
import { ImportedFromPaper, IMPORTS_PERMISSION } from '../../../staff/routes/ImportedFromPaper'
import type { Chart } from '../parts/chart'
import { useWorkspaceHref } from '../parts/Workspace'
import { useLatest, usePatientRecords } from '../triage/records'
import { encounterTitle, field } from './encounters'

/**
 * The owner's decision of 4 Dec (Migrate): on the chart, "Imported from paper" says how many notes made from the
 * patient's paper records are still waiting for signature, with a link to each consultation holding one, instead of
 * "None imported from paper.".
 *
 * EHR serves no field that says a note came from a paper record, and no list of a patient's draft notes: notes are
 * listed per consultation only. So a note counts here when it is a draft and either has one of the two note types a
 * paper record is saved under (this website's Migrate, reviewPayload.ts NOTE_TYPE, and EHR's own for the records
 * processing path), or sits in the consultation EHR keeps for imported paper records (importedPaperRecords). They are
 * found as Nursing observations finds its notes (usePatientRecords): the access re-check, the first page of
 * consultations (50), then each one's first page of notes, each read logged as EHR logs it.
 */

/**
 * The note type this website's Migrate saves a paper record under (departments/migrate/reviewPayload.ts NOTE_TYPE, kept
 * equal by its test; not imported, so the chart does not load Migrate's code).
 */
export const MIGRATE_NOTE_TYPE = 'Paper record'
/** The note type EHR gives a note it saved from a paper record on the records processing path (clinical-notes.service.ts). */
export const EHR_PAPER_NOTE_TYPE = 'From a paper record (Migrate)'
const PAPER_NOTE_TYPES = new Set([MIGRATE_NOTE_TYPE, EHR_PAPER_NOTE_TYPE].map(type => type.toLowerCase()))

/** "1 paper-record note waiting for signature", "2 paper-record notes waiting for signature". */
export function paperNotesWaitingText(count: number): string {
  return `${count} paper-record ${count === 1 ? 'note' : 'notes'} waiting for signature`
}

const isDraft = (note: ClinicalRecord) => note.status === 'draft'

/** A draft note made from a paper record, by its type or by the consultation that holds imported paper records. */
export function isPaperRecordDraft(note: ClinicalRecord, encounter: Pick<Encounter, 'importedPaperRecords'>): boolean {
  return isDraft(note) && (PAPER_NOTE_TYPES.has(field(note, 'noteType').trim().toLowerCase()) || encounter.importedPaperRecords === true)
}

/**
 * The chart's Lab results and medicines imported from paper (each only with its own read permission), the first of
 * them also saying the paper-record notes waiting for signature when the role may read consultations and notes.
 */
export function ChartImportedFromPaper({ chart, facilityId, permissions }: {
  readonly chart: Chart; readonly facilityId: string; readonly permissions: readonly string[]
}) {
  const readsNotes = permissions.includes('ehr.encounter.read') && permissions.includes('ehr.note.read')
  return readsNotes
    ? <WithPaperNotes chart={chart} facilityId={facilityId} permissions={permissions} />
    : <PaperCards patientId={chart.patientId} facilityId={facilityId} permissions={permissions} />
}

function WithPaperNotes({ chart, facilityId, permissions }: {
  readonly chart: Chart; readonly facilityId: string; readonly permissions: readonly string[]
}) {
  const href = useWorkspaceHref()
  const list = usePatientRecords(chart, 'clinical-notes', isDraft)
  const waiting = (list.records ?? []).filter(({ encounter, record }) => isPaperRecordDraft(record, encounter))
  // Each consultation once, newest note first (as listed), named by its day, never by an id.
  const visits = [...new Map(waiting.map(({ encounter }) => [encounter.id, encounter])).values()]

  // Mounted once below the list and a visit: after moving between them, a patient with notes still waiting is read
  // again, so a note signed meanwhile is no longer counted. A patient with none waiting is not read again.
  const { pathname } = useLocation()
  const seen = useRef(pathname)
  const count = useLatest(waiting.length)
  const load = useLatest(list.load)
  useEffect(() => {
    if (seen.current === pathname) return
    seen.current = pathname
    if (count.current > 0) void load.current({ fresh: true })
  }, [pathname, count, load])

  const line = waiting.length > 0 ? (
    <p className="m-0 text-[14px] text-ink-2">
      {paperNotesWaitingText(waiting.length)}:{' '}
      {visits.map((encounter, index) => (
        <span key={encounter.id}>
          {index > 0 ? ', ' : null}
          <Link className="hid-ehr-clinical-link" to={href(encounter.id)}>{encounterTitle(encounter)}</Link>
        </span>
      ))}
    </p>
  ) : null
  return <PaperCards patientId={chart.patientId} facilityId={facilityId} permissions={permissions} waiting={line} />
}

function PaperCards({ patientId, facilityId, permissions, waiting }: {
  readonly patientId: string; readonly facilityId: string; readonly permissions: readonly string[]; readonly waiting?: ReactNode
}) {
  const lab = permissions.includes(IMPORTS_PERMISSION.lab)
  const pharmacy = permissions.includes(IMPORTS_PERMISSION.pharmacy)
  // Said once: in the first card shown.
  return (
    <>
      {lab ? <ImportedFromPaper kind="lab" facilityId={facilityId} patientId={patientId} waiting={waiting} /> : null}
      {pharmacy ? <ImportedFromPaper kind="pharmacy" facilityId={facilityId} patientId={patientId} waiting={lab ? undefined : waiting} /> : null}
    </>
  )
}

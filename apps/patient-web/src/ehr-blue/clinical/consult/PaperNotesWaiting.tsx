import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { ClinicalRecord, Encounter } from '../../../staff/api'
import { ImportedFromPaper, IMPORTS_PERMISSION } from '../../../staff/routes/ImportedFromPaper'
import type { Chart } from '../parts/chart'
import { useWorkspaceHref } from '../parts/Workspace'
import { readRecords } from '../triage/records'
import { useChartConsultations, type ChartConsultations } from './chartConsultations'
import { NOTES_ANCHOR, encounterTitle, field } from './encounters'

/**
 * The owner's decision of 4 Dec (Migrate): on the chart, "Imported from paper" says how many notes made from the
 * patient's paper records are still waiting for signature, with a link to each consultation holding one, instead of
 * "None imported from paper.".
 *
 * EHR keeps one consultation per patient for their imported paper records (importedPaperRecords, hid-system migration
 * 0113), and the records processing path saves its notes there as drafts: every draft in it counts. It is found among
 * the consultations the list or the consultation open has already read (chartConsultations), so the line reads no
 * consultations of its own, and only that consultation's first page of notes is read, once while the chart is open; a
 * consultation page that has read them (as it opens, and again after a note is signed there) is counted from instead,
 * and while that consultation's page is open the line leaves the read to it.
 * A note this website's Migrate saved into an ordinary consultation (type "Paper record") is counted only from the
 * notes of the consultation open now, as its page read them: no other consultation's notes are read for it. Until its
 * page has read them, the line says nothing new (never "None"), and it says they could not be checked if that read fails.
 */

/**
 * The note type this website's Migrate saves a paper record under (departments/migrate/reviewPayload.ts NOTE_TYPE, kept
 * equal by its test; not imported, so the chart does not load Migrate's code).
 */
export const MIGRATE_NOTE_TYPE = 'Paper record'

/** "1 paper-record note waiting for signature", "2 paper-record notes waiting for signature". */
export function paperNotesWaitingText(count: number): string {
  return `${count} paper-record ${count === 1 ? 'note' : 'notes'} waiting for signature`
}
/** When no note was found and the consultations, or the imported paper records' notes, could not be read. */
export const PAPER_NOTES_UNCHECKED = 'Paper-record notes waiting for signature could not be checked.'
/** After the count, when the imported paper records' notes could not be read. */
export const SOME_UNCHECKED = 'Some consultations could not be checked.'
/** When none was found, but only the first page of consultations, or of the imported paper records' notes, was read. */
export const NONE_FOUND = 'No paper-record notes waiting for signature were found.'
export const SOME_NOT_CHECKED = 'Some older consultations or notes were not checked.'

const isDraft = (note: ClinicalRecord) => note.status === 'draft'
/** A draft this website's Migrate saved into an ordinary consultation. */
const isMigrateDraft = (note: ClinicalRecord) => isDraft(note) && field(note, 'noteType').trim().toLowerCase() === MIGRATE_NOTE_TYPE.toLowerCase()

/** A consultation's first page of notes as read for the line, or null when the read failed. */
type NotesRead = { readonly notes: readonly ClinicalRecord[]; readonly more: boolean } | null

/** What the line says, from what the pages shared and the line's own reads. */
interface Waiting {
  /** Each consultation holding a note waiting, with its drafts. */
  readonly visits: ReadonlyArray<{ readonly encounter: Encounter; readonly drafts: readonly ClinicalRecord[] }>
  /** Still reading: nothing is said yet, and "None imported from paper." is held back. */
  readonly checking: boolean
  readonly failed: boolean
  /** Only a first page was read where there are more. */
  readonly partial: boolean
}

export function paperNotesWaiting(shared: ChartConsultations, reads: Readonly<Record<string, NotesRead>>): Waiting {
  const visits: Array<{ encounter: Encounter; drafts: readonly ClinicalRecord[] }> = []
  let checking = shared.listed === null
  let failed = shared.listed?.answered === false
  // Other consultations are never read for the line: a later page of consultations matters only while the imported
  // paper records consultation has not been found (EHR keeps one per patient).
  let partial = shared.listed?.more === true && shared.imported.length === 0
  for (const encounter of shared.imported) {
    // The consultation page's own read, when it has made one, is the newest.
    const seen = shared.notes[encounter.id] ?? reads[encounter.id]
    // Left to its page while it is open: that page could not read it.
    if (seen === undefined && shared.open?.id === encounter.id && shared.open.failed) { failed = true; continue }
    if (seen === undefined) { checking = true; continue }
    if (seen === null) { failed = true; continue }
    if (seen.more) partial = true
    const drafts = seen.notes.filter(isDraft)
    if (drafts.length > 0) visits.push({ encounter, drafts })
  }
  // The consultation open now (an ordinary one): its own notes, as its page read them.
  const open = shared.open
  if (open && !shared.imported.some(encounter => encounter.id === open.id)) {
    const seen = shared.notes[open.id]
    if (seen) {
      // Only its first page of notes is shared: a later page was not checked.
      if (seen.more) partial = true
      const drafts = seen.notes.filter(isMigrateDraft)
      if (drafts.length > 0) visits.push({ encounter: seen.encounter, drafts })
    } else if (open.failed) failed = true
    else checking = true
  }
  // Newest waiting note first.
  const newest = (drafts: readonly ClinicalRecord[]) => drafts.reduce((latest, note) => note.createdAt > latest ? note.createdAt : latest, '')
  visits.sort((a, b) => newest(b.drafts).localeCompare(newest(a.drafts)))
  return { visits, checking, failed, partial }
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
  const shared = useChartConsultations()
  const { patientId } = chart
  const [reads, setReads] = useState<Readonly<Record<string, NotesRead>>>({})
  // Each imported paper records consultation's notes are read at most once while the chart is open (mounted once below
  // the list and a consultation, ConsultWorkspace), and not at all when a consultation page has already read them, or
  // is open on it and reads them itself.
  const asked = useRef(new Set<string>())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const unread = shared.imported
    .filter(encounter => !shared.notes[encounter.id] && shared.open?.id !== encounter.id && !asked.current.has(encounter.id))
    .map(encounter => encounter.id)
  const wanted = unread.join(' ')
  useEffect(() => {
    for (const encounterId of wanted.split(' ').filter(Boolean)) {
      if (asked.current.has(encounterId)) continue
      asked.current.add(encounterId)
      void readRecords({ facilityId, patientId }, encounterId, 'clinical-notes').then(
        page => ({
          notes: page.items.filter(note => note.patientId === patientId && note.encounterId === encounterId),
          more: !!page.nextCursor,
        }),
        () => null,
      ).then(read => { if (mounted.current) setReads(current => ({ ...current, [encounterId]: read })) })
    }
  }, [facilityId, patientId, wanted])

  const now = paperNotesWaiting(shared, reads)
  // While a consultation opened since is still being read, what was last said stays (no flicker from the list to a
  // consultation), unless that was "None": it is held back until the consultation open now is checked too.
  const said = useRef<{ readonly patientId: string; readonly waiting: Waiting } | null>(null)
  const last = said.current?.patientId === patientId ? said.current.waiting : null
  const kept = now.checking && last !== null && (last.visits.length > 0 || last.failed || last.partial) ? last : null
  if (!now.checking) said.current = { patientId, waiting: now }
  const { visits, checking, failed, partial } = kept ?? now
  const count = visits.reduce((total, visit) => total + visit.drafts.length, 0)
  const after = failed ? SOME_UNCHECKED : partial ? SOME_NOT_CHECKED : ''
  // "None imported from paper." is never said while still reading, nor when a read failed or stopped at a first page,
  // since a note may then be waiting unseen.
  const line = checking ? <></> : count > 0 ? (
    <p className="m-0 text-[0.875rem] text-ink-2">
      {paperNotesWaitingText(count)}:{' '}
      {visits.map(({ encounter }, index) => (
        <span key={encounter.id}>
          {index > 0 ? ', ' : null}
          {/* Each consultation named by its day, never by an id. */}
          <Link className="hid-ehr-clinical-link" to={`${href(encounter.id)}#${NOTES_ANCHOR}`}>{encounterTitle(encounter)}</Link>
        </span>
      ))}
      {after ? `. ${after}` : null}
    </p>
  ) : failed ? <p className="m-0 text-[0.875rem] text-ink-2">{PAPER_NOTES_UNCHECKED}</p>
    : partial ? <p className="m-0 text-[0.875rem] text-ink-2">{NONE_FOUND} {SOME_NOT_CHECKED}</p>
      : null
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

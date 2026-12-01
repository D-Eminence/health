import { useCallback, useEffect, useRef, useState } from 'react'
import { learnDocumentTypesFrom } from '../../../documentTypes'
import { staffApi, type ClinicalRecord, type DocumentRecord, type NoteRevision, type Page, type RecordKind } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import type { Chart } from '../parts/chart'
import { readRecords } from '../triage/records'
import { FIRST_PAGE, RESTARTED, readPage, useLatest, type Cursors } from './encounters'
import { plainErrorText } from '@hid/http'
import { staffSessionGeneration } from '../../../staff/session'

/** Today's notice beside a list: the restart after a cursor EHR no longer accepts (status), or a failed page move (alert). */
export type ListNotice = { readonly text: string; readonly alert: boolean }

/** EHR lists each record kind 50 to a page; the documents list is paged here the same way. */
export const PAGE_SIZE = 50

/**
 * One encounter's records of a kind, as today's chart reads them: newest first, 50 to a page, with the cursors that
 * led to the page shown (today's "Record pages"). The first read is today's (no page argument, no access re-check);
 * moving between pages reads `{ cursor, fresh: false }` and keeps the page shown if it fails, saying so in `notice`;
 * a cursor EHR no longer accepts starts the list again with today's restart notice.
 */
export interface RecordList<T> {
  /** The page shown. */
  readonly items: readonly T[] | null
  /** The first page, as last read: what a summary of the encounter shows, whichever page the list is on. */
  readonly first: readonly T[] | null
  /** There is a next page. */
  readonly more: boolean
  /** EHR holds more than this list can read (the documents list, whose read takes no cursor). */
  readonly truncated: boolean
  readonly loading: boolean
  readonly error: string
  /** The cursors that led to the page shown, the first page's being none (FIRST_PAGE). */
  readonly cursors: Cursors
  /** The next page's cursor, or null on the last page. */
  readonly next: string | null
  readonly notice: ListNotice | null
  /** Shows the page these cursors lead to (today's Pager). */
  readonly show: (cursors: Cursors) => void
  /**
   * Reads the page shown afresh after a change (`first`: the first page, after a create), and the first page with it
   * when a later one is shown, and answers why it failed, or null. A failure leaves the list as it was: the caller says
   * the change was saved.
   */
  readonly reload: (first?: boolean) => Promise<string | null>
  /**
   * Reads the page shown afresh by itself, as `reload` does, but leaves the notice beside the list as it is (a failed
   * page move still says so); a restart still says it restarted. A failure leaves the list as it was, and is answered.
   */
  readonly poll: () => Promise<string | null>
  /**
   * The page shown as last read, read when called: after `await reload()` it is what that read answered, though the
   * list's `items` are those of the render the caller was made in.
   */
  readonly latest: () => readonly T[] | null
  /** Reads the page shown afresh; a failure is the list's error (a refreshed note's content is hidden then). */
  readonly refresh: () => Promise<string | null>
}

type Read<T> = Page<T> & { readonly truncated?: boolean }

interface Reader<T> {
  /** Today's first read. */
  readonly first: () => Promise<Read<T>>
  /** A page read: its cursor (none for the first page), fresh after a change. */
  readonly page: (cursor: string | undefined, fresh: boolean) => Promise<Read<T>>
}

type Mode = 'initial' | 'page' | 'change' | 'refresh' | 'poll'

interface Shown<T> {
  readonly scope: string
  readonly items: readonly T[] | null
  readonly first: readonly T[] | null
  readonly cursors: Cursors
  readonly next: string | null
  readonly truncated: boolean
  readonly error: string
  readonly notice: ListNotice | null
}

function blank<T>(scope: string): Shown<T> {
  return { scope, items: null, first: null, cursors: FIRST_PAGE, next: null, truncated: false, error: '', notice: null }
}

/** Today's failed page move, beside the list. */
export function pageFailed(caught: unknown): string {
  return `The page could not be loaded. ${plainErrorText(caught, 'Try again.', { audience: 'facility' })}`
}

function usePagedList<T>(scope: string, enabled: boolean, reader: Reader<T>, fallback: string): RecordList<T> {
  const [state, setState] = useState<Shown<T>>(() => blank(scope))
  const [loading, setLoading] = useState(enabled)
  const sequence = useRef(0)
  // The cursors last asked for: a read after a change reads them again, a failed move goes back to those before.
  const requested = useRef<{ scope: string; cursors: Cursors }>({ scope, cursors: FIRST_PAGE })
  const reading = useLatest(reader)
  const lastRead = useRef<{ scope: string; items: readonly T[] } | null>(null)

  const load = useCallback(async (mode: Mode, wanted: Cursors): Promise<string | null> => {
    if (!enabled) return null
    const run = ++sequence.current
    const before = requested.current.scope === scope ? requested.current.cursors : FIRST_PAGE
    requested.current = { scope, cursors: wanted }
    setLoading(true)
    if (mode === 'page') setState(current => current.scope === scope ? { ...current, error: '', notice: null } : current)
    try {
      // A change read again on a later page changes what the first page holds too (a cancel or entered in error closes
      // the visit's records), and a summary shows the first page: it is read again fresh with the page shown.
      const [result, firstPage] = await Promise.all([
        mode === 'initial'
          ? reading.current.first().then(page => ({ page, cursors: FIRST_PAGE, restarted: false }))
          : readPage(reading.current.page, wanted, mode !== 'page'),
        mode !== 'initial' && mode !== 'page' && wanted.length >= 2 ? reading.current.page(undefined, true) : null,
      ])
      if (run !== sequence.current) return null
      requested.current = { scope, cursors: result.cursors }
      const items = result.page.items
      lastRead.current = { scope, items }
      setState(current => ({
        scope,
        items,
        first: result.cursors.length < 2 ? items : firstPage ? firstPage.items : current.scope === scope ? current.first : null,
        cursors: result.cursors,
        next: result.page.nextCursor ?? null,
        truncated: result.page.truncated === true,
        error: '',
        notice: result.restarted ? { text: RESTARTED, alert: false } : mode === 'poll' && current.scope === scope ? current.notice : null,
      }))
      return null
    } catch (caught) {
      if (run !== sequence.current) return null
      requested.current = { scope, cursors: before }
      if (mode === 'initial' || mode === 'refresh') {
        const error = mode === 'initial' ? (plainErrorText(caught, fallback, { audience: 'facility' })) : refusalText(caught, fallback)
        setState(current => ({ ...(current.scope === scope ? current : blank<T>(scope)), error }))
      } else if (mode === 'page') {
        setState(current => current.scope === scope ? { ...current, notice: { text: pageFailed(caught), alert: true } } : current)
      }
      return refusalText(caught, '')
    } finally {
      if (run === sequence.current) setLoading(false)
    }
  }, [enabled, fallback, reading, scope])

  useEffect(() => {
    void load('initial', FIRST_PAGE)
    return () => { sequence.current += 1 }
  }, [load])

  const shown = state.scope === scope ? state : blank<T>(scope)
  const asked = () => requested.current.scope === scope ? requested.current.cursors : FIRST_PAGE
  return {
    items: enabled ? shown.items : null,
    first: enabled ? shown.first : null,
    more: shown.next !== null,
    truncated: shown.truncated,
    loading: enabled && loading,
    error: shown.error,
    cursors: shown.cursors,
    next: shown.next,
    notice: shown.notice,
    show: cursors => { void load('page', cursors) },
    reload: (first = false) => load('change', first ? FIRST_PAGE : asked()),
    poll: () => load('poll', asked()),
    latest: () => enabled && lastRead.current?.scope === scope ? lastRead.current.items : null,
    refresh: () => load('refresh', asked()),
  }
}

/** The shared Pager's props while a list has more than one page (today shows it only then), else null. */
export function pagerProps(list: RecordList<unknown>) {
  const { cursors, next } = list
  if (cursors.length < 2 && !next) return null
  return {
    page: cursors.length,
    busy: list.loading,
    onPrevious: cursors.length >= 2 ? () => list.show(cursors.slice(0, -1)) : undefined,
    onNext: next ? () => list.show([...cursors, next]) : undefined,
  }
}

/**
 * The visit lists a save on another page changed (an order created, or changed on its own page), by session and list,
 * each with the records those saves answered that no read of the list has shown yet. The next first read of each (the
 * visit page's Orders card, or Connected history's) is fresh, so it never joins a read started before the save (the
 * HTTP client merges identical reads in flight), and a saved record that read does not list yet heads the first page
 * all the same, so the list never says it holds none of what was just saved. Once a read lists every one of them, the
 * list is read as today again. Held in memory only, for the session they were saved in.
 */
const changedElsewhere = new Map<string, readonly ClinicalRecord[]>()

function listScope(chart: Pick<Chart, 'facilityId' | 'patientId'>, encounterId: string, kind: RecordKind): string {
  return JSON.stringify([chart.facilityId, chart.patientId, encounterId, kind])
}

function changedKey(scope: string): string {
  return JSON.stringify([staffSessionGeneration(), scope])
}

/** The record a save answered, as a list row of this visit, or null when it names none (or another visit's). */
function savedRow(chart: Pick<Chart, 'patientId'>, encounterId: string, saved: unknown): ClinicalRecord | null {
  if (!saved || typeof saved !== 'object') return null
  const record = saved as Partial<ClinicalRecord>
  if (typeof record.id !== 'string' || !record.id) return null
  if ((record.patientId !== undefined && record.patientId !== chart.patientId) || (record.encounterId !== undefined && record.encounterId !== encounterId)) return null
  return { ...record, id: record.id, patientId: chart.patientId, encounterId, createdAt: typeof record.createdAt === 'string' ? record.createdAt : '' }
}

/**
 * A save on another page changed this visit's list of `kind`: it is read afresh when it is next shown, and `saved` (the
 * record the save answered, when it names one) is shown in it until a read lists it.
 */
export function markListChanged(chart: Pick<Chart, 'facilityId' | 'patientId'>, encounterId: string, kind: RecordKind, saved?: unknown) {
  const key = changedKey(listScope(chart, encounterId, kind))
  const held = changedElsewhere.get(key) ?? []
  const row = savedRow(chart, encounterId, saved)
  changedElsewhere.set(key, row ? [row, ...held.filter(item => item.id !== row.id)] : held)
}

/** An order read on its own page after a change: a saved record still held for the visit's list is shown as read now. */
export function heldRecordRead(chart: Pick<Chart, 'facilityId' | 'patientId'>, encounterId: string, kind: RecordKind, record: ClinicalRecord) {
  const key = changedKey(listScope(chart, encounterId, kind))
  const held = changedElsewhere.get(key)
  if (held?.some(item => item.id === record.id)) changedElsewhere.set(key, held.map(item => item.id === record.id ? record : item))
}

/** Forgets every list marked changed (tests). */
export function forgetListsChanged() {
  changedElsewhere.clear()
}

/**
 * A first page read after a change elsewhere: the saved records it does not list yet head it (newest first, as the list
 * is), and those it lists are no longer held; once none is, the list is no longer marked.
 */
function withHeld<P extends Page<ClinicalRecord>>(key: string, answer: P): P {
  const held = changedElsewhere.get(key)
  if (!held) return answer
  const items = Array.isArray(answer?.items) ? answer.items : []
  const listed = new Set(items.map(item => item.id))
  const missing = held.filter(item => !listed.has(item.id))
  if (missing.length === 0) {
    changedElsewhere.delete(key)
    return answer
  }
  changedElsewhere.set(key, missing)
  return { ...answer, items: [...missing, ...items] }
}

/**
 * The encounter's records of one kind (`records(facility, patient, encounter, kind)` first, then today's pages; the
 * first read is fresh once a save on another page changed the list, and shows what was saved, markListChanged).
 * `learn` is given every answer, as today's page learns from an orders answer what the order pages need.
 */
export function useRecordList(chart: Chart, encounterId: string, kind: RecordKind, enabled: boolean, learn?: (answer: Page<ClinicalRecord>) => void): RecordList<ClinicalRecord> {
  const { facilityId, patientId } = chart
  const scope = listScope(chart, encounterId, kind)
  const told = <P extends Page<ClinicalRecord>>(answer: P) => { learn?.(answer); return answer }
  // Novu's vitals are read with those entered in error (listRead), so each shows with "Entered in error", as EHR answers it.
  const reader: Reader<ClinicalRecord> = {
    first: async () => {
      if (!changedElsewhere.has(changedKey(scope))) return told(await readRecords({ facilityId, patientId }, encounterId, kind))
      // A read that fails keeps the mark (and what was saved) for the next.
      const answer = told(await readRecords({ facilityId, patientId }, encounterId, kind, { cursor: undefined, fresh: true }))
      return withHeld(changedKey(scope), answer)
    },
    page: async (cursor, fresh) => {
      const answer = told(await readRecords({ facilityId, patientId }, encounterId, kind, { cursor, fresh }))
      return cursor === undefined ? withHeld(changedKey(scope), answer) : answer
    },
  }
  return usePagedList(scope, enabled, reader, 'Records could not be loaded.')
}

/**
 * The encounter's documents. Today's read (`documents(facility, patient, encounter)`, `.items`) takes no cursor, so
 * what it answers is paged here, 50 to a page, with the same pager; moving between pages reads nothing. When EHR says
 * it holds more than it answered (`nextCursor`), `truncated` says so. Each answer also teaches the page whether the
 * document types are served, as blue Migrate's and today's Documents reads do.
 */
export function useDocumentList(chart: Chart, encounterId: string, enabled: boolean): RecordList<DocumentRecord> {
  const { facilityId, patientId } = chart
  const scope = JSON.stringify([facilityId, patientId, encounterId, 'documents'])
  const held = useRef<{ scope: string; page: Page<DocumentRecord> } | null>(null)
  const readAll = async () => {
    const page = await staffApi.documents(facilityId, patientId, encounterId)
    // Its answer says whether the backend serves the document types (`documentTypes: true`, documentTypes.ts).
    learnDocumentTypesFrom(page)
    held.current = { scope, page }
    return page
  }
  const slice = (page: Page<DocumentRecord>, cursor: string | undefined): Read<DocumentRecord> => {
    const offset = Number(cursor ?? 0)
    const start = Number.isSafeInteger(offset) && offset > 0 ? offset : 0
    const end = start + PAGE_SIZE
    return { items: page.items.slice(start, end), nextCursor: end < page.items.length ? String(end) : null, truncated: page.nextCursor != null }
  }
  const reader: Reader<DocumentRecord> = {
    first: async () => slice(await readAll(), undefined),
    page: async (cursor, fresh) => slice(!fresh && held.current?.scope === scope ? held.current.page : await readAll(), cursor),
  }
  return usePagedList(scope, enabled, reader, 'Documents could not be loaded.')
}

/** A note's revisions, oldest first (today's NotePanel read), read again whenever the note's version changes. */
export function useRevisions(chart: Chart, encounterId: string, noteId: string | null, version: unknown): RecordList<NoteRevision> {
  const { facilityId, patientId } = chart
  const read = async (): Promise<Read<NoteRevision>> => {
    const items = await staffApi.noteRevisions(facilityId, patientId, encounterId, noteId ?? '')
    return { items: [...items].sort((a, b) => a.revisionNo - b.revisionNo), nextCursor: null }
  }
  const reader: Reader<NoteRevision> = { first: read, page: read }
  return usePagedList(JSON.stringify([facilityId, patientId, encounterId, noteId, String(version)]), noteId !== null, reader, 'Note content could not be loaded.')
}

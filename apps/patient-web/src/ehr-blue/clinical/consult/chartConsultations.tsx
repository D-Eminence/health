import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import type { ClinicalRecord, Encounter } from '../../../staff/api'

/**
 * What the Consultation pages of one chart have already read, shared with the chart's sections below them (the
 * paper-record notes line, PaperNotesWaiting), so the line reads nothing a page has read: the first page of the
 * patient's consultations, read by the list and by a consultation as it opens, and the first page of notes of each
 * consultation opened. Held while the list and a consultation stay mounted (ConsultWorkspace), for one patient at one
 * facility; nothing is kept in the browser's storage.
 */

/** A first page of consultations as a page read it, or null when that read failed. */
export type ConsultationsRead = { readonly items: readonly Encounter[]; readonly more: boolean } | null

/** A consultation's first page of notes, as its page last read it. */
export interface ConsultationNotes {
  readonly encounter: Encounter
  readonly notes: readonly ClinicalRecord[]
  /** The consultation has a later page of notes. */
  readonly more: boolean
}

export interface ChartConsultations {
  /** Null until a page has read the first page of consultations; then whether one answered, and the latest answer's later page. */
  readonly listed: { readonly answered: boolean; readonly more: boolean } | null
  /** Every consultation read that holds the patient's imported paper records (importedPaperRecords), newest version. */
  readonly imported: readonly Encounter[]
  /** Each consultation opened, by its id: its notes as its page last read them. */
  readonly notes: Readonly<Record<string, ConsultationNotes>>
  /** The consultation open now, while its page is shown. */
  readonly current: string | null
}

interface Share {
  /** A page read the first page of consultations (null: the read failed). */
  readonly consultations: (read: ConsultationsRead) => void
  /** A consultation page read its first page of notes. */
  readonly notes: (seen: ConsultationNotes) => void
  /** A consultation page closed. */
  readonly left: (encounterId: string) => void
}

type Held = ChartConsultations & { readonly scope: string }

const EMPTY: ChartConsultations = { listed: null, imported: [], notes: {}, current: null }
const NO_SHARE: Share = { consultations: () => {}, notes: () => {}, left: () => {} }

const DataContext = createContext<ChartConsultations>(EMPTY)
const ShareContext = createContext<Share>(NO_SHARE)

function withImported(imported: readonly Encounter[], found: readonly Encounter[]): readonly Encounter[] {
  const add = found.filter(encounter => encounter.importedPaperRecords === true)
  if (add.length === 0) return imported
  const ids = new Set(add.map(encounter => encounter.id))
  return [...imported.filter(encounter => !ids.has(encounter.id)), ...add]
}

/** Holds what the pages below share, for the chart open now (`scope`: its facility and patient); a new scope starts empty. */
export function ChartConsultationsProvider({ scope, children }: { readonly scope: string; readonly children: ReactNode }) {
  const [held, setHeld] = useState<Held>({ ...EMPTY, scope })
  const update = useCallback((change: (current: ChartConsultations) => ChartConsultations) => {
    setHeld(current => ({ ...change(current.scope === scope ? current : EMPTY), scope }))
  }, [scope])

  const share = useMemo<Share>(() => ({
    consultations: read => update(current => read
      ? { ...current, listed: { answered: true, more: read.more }, imported: withImported(current.imported, read.items) }
      // A failed read leaves an earlier answer as it was.
      : current.listed?.answered ? current : { ...current, listed: { answered: false, more: false } }),
    notes: seen => update(current => ({
      ...current,
      imported: withImported(current.imported, [seen.encounter]),
      notes: { ...current.notes, [seen.encounter.id]: seen },
      current: seen.encounter.id,
    })),
    left: encounterId => update(current => current.current === encounterId ? { ...current, current: null } : current),
  }), [update])

  const data = held.scope === scope ? held : EMPTY
  return (
    <ShareContext.Provider value={share}>
      <DataContext.Provider value={data}>{children}</DataContext.Provider>
    </ShareContext.Provider>
  )
}

/** What the Consultation pages of this chart have read (empty outside ChartConsultationsProvider). */
export function useChartConsultations(): ChartConsultations {
  return useContext(DataContext)
}

/** How a Consultation page shares what it read (does nothing outside ChartConsultationsProvider). */
export function useShareConsultations(): Share {
  return useContext(ShareContext)
}

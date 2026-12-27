import { EhrButton, EhrCard, EhrPageHeading } from '@hid/ui/ehr'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { staffApi, type Encounter, type OrderRouteKind } from '../../../staff/api'
import { refusalText } from '../../../staff/fieldProblem'
import { ChartGate, EMERGENCY_REDIRECT_STATE, useChart, type Chart } from '../parts/chart'
import { formatWhen, statusLabel } from '../parts/format'
import { ErrorBox, ListHeading, Loading } from '../parts/Notices'
import { Pager, RecordTable, SearchField, type RecordRow } from '../parts/RecordTable'
import { useWorkspaceHref } from '../parts/Workspace'
import {
  FIRST_PAGE, NEW_TITLE, NO_COMPLAINT, NO_ENCOUNTERS, RESTARTED, TITLE, encounterTitle, encounterTypeLabel, readPage, useLatest, type Cursors,
} from './encounters'
import { NO_RECORD_ACCESS } from '../triage/records'
import { useShareConsultations } from './chartConsultations'
import { orderPath, type OrderKind } from './orders'

/**
 * The list page: the design's heading and table, or the chart's own state (no patient, access ended, emergency). An
 * order Home links to (today's `location.state.order`) opens that order's page instead. Under emergency access this
 * address is the read-only emergency summary, as today's /provider/clinical is (staff/routes/Clinical.tsx:1376-1378):
 * a role that may open it is taken there, and the summary says in one line that emergency access is read-only; one that
 * may not keeps the chart's emergency notice.
 */
export function EncounterList() {
  const chart = useChart()
  const href = useWorkspaceHref()
  const linked = useLinkedOrder(chart)
  if (linked) return <OpenLinkedOrder to={linked} />
  // The marker lets the summary say, in one line, why the person is there (EMERGENCY_REDIRECTED).
  if (chart && chart.purpose === 'emergency' && chart.can('identity.break-glass.write')) {
    return <Navigate replace to={href.to('emergency', 'summary')} state={EMERGENCY_REDIRECT_STATE} />
  }
  if (chart && chart.purpose === 'direct-care') return <ChartGate>{open => <Encounters chart={open} />}</ChartGate>
  return (
    <>
      {/* Today's eyebrow over the page with no patient open (staff/routes/Clinical.tsx:1375). */}
      <EhrPageHeading eyebrow="Clinical record" title={TITLE} />
      <ChartGate>{open => <Encounters chart={open} />}</ChartGate>
    </>
  )
}

/** Today's order kinds (the link's `kind`, staff/api OrderRouteKind) as this workspace's order pages name them. */
const LINKED_KINDS: Readonly<Record<OrderRouteKind, OrderKind>> = { prescription: 'pharmacy', lab_request: 'laboratory' }

function isRecordId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && !value.includes('/')
}

/**
 * The order Home's "Orders accepted for the wrong person" links to: today's `location.state.order` ({ patientId,
 * encounterId, kind: 'lab_request' | 'prescription', orderId }, staff/routes/Clinical.tsx linkedOrder). Its page's
 * address, only for direct care and the patient open now, as today; any other link is ignored.
 */
export function useLinkedOrder(chart: Chart | null): string | null {
  const state: unknown = useLocation().state
  const href = useWorkspaceHref()
  if (!chart || chart.purpose !== 'direct-care') return null
  const value = state && typeof state === 'object' ? (state as { order?: unknown }).order : null
  if (!value || typeof value !== 'object') return null
  const { patientId, encounterId, kind, orderId } = value as Record<string, unknown>
  if (patientId !== chart.patientId || !isRecordId(encounterId) || !isRecordId(orderId)) return null
  if (kind !== 'lab_request' && kind !== 'prescription') return null
  // Only a role that may read that kind of order is sent to its page.
  if (!chart.can(kind === 'lab_request' ? 'ehr.lab-request.read' : 'ehr.prescription.read')) return null
  return href(orderPath(encounterId, LINKED_KINDS[kind], orderId))
}

/** Opens the linked order in place of the list (replace: the link's state is not kept, and the address holds record ids only). */
function OpenLinkedOrder({ to }: { to: string }) {
  const navigate = useNavigate()
  useEffect(() => { navigate(to, { replace: true }) }, [navigate, to])
  return <ListHeading title={TITLE} />
}

type Notice = { readonly text: string; readonly alert: boolean }

/**
 * The open patient's encounters at this facility, newest first, 50 to a page with no total (today's list), drawn as
 * the design's record table. Every read re-checks access first, as today, and the visit opened from a row is handed
 * that check (Chart.passOn), so it reads at once, as classic's chosen encounter does; a visit reached any other way
 * checks again. A role that can't read visits sees the record pages' sentence in place of the table, and nothing is
 * read (parity 3.3-50: the page opens and says it per card, as Triage & Vitals and Nursing observations do).
 */
function Encounters({ chart }: { chart: Chart }) {
  const href = useWorkspaceHref()
  const navigate = useNavigate()
  const { facilityId, patientId } = chart
  const reads = chart.can('ehr.encounter.read')
  const verify = useLatest(chart.verify)
  const passOn = useLatest(chart.passOn)
  // The pass the visit links carry (router state), once this list's check has passed.
  const [pass, setPass] = useState('')
  const [rows, setRows] = useState<readonly Encounter[] | null>(null)
  const [position, setPosition] = useState<{ cursors: Cursors; next: string | null }>({ cursors: FIRST_PAGE, next: null })
  const [loading, setLoading] = useState(reads)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [search, setSearch] = useState('')
  const sequence = useRef(0)
  // The first page read here is shared with the chart's sections (the paper-record notes line reads none of its own).
  const share = useShareConsultations()

  const load = useCallback(async (request: { cursors: Cursors; fresh?: boolean; paging?: boolean }) => {
    const run = ++sequence.current
    setLoading(true)
    if (request.paging) setNotice(null)
    try {
      await verify.current()
      const result = await readPage((cursor, fresh) => staffApi.encounters(facilityId, patientId, { cursor, fresh }), request.cursors, request.fresh ?? false)
      if (run !== sequence.current) return
      const items = result.page.items.filter(item => item.patientId === patientId && item.facilityId === facilityId)
      setPass(passOn.current())
      setRows(items)
      setPosition({ cursors: result.cursors, next: result.page.nextCursor ?? null })
      setNotice(result.restarted ? { text: RESTARTED, alert: false } : null)
      setError('')
      if (result.cursors.length < 2) share.consultations({ items, more: !!result.page.nextCursor })
    } catch (caught) {
      if (run !== sequence.current) return
      if (request.paging) setNotice({ text: `The page could not be loaded. ${refusalText(caught, '')}`.trim(), alert: true })
      else setError(refusalText(caught, 'Consultations could not be loaded.'))
      if (!request.paging && request.cursors.length < 2) share.consultations(null)
    } finally {
      if (run === sequence.current) setLoading(false)
    }
  }, [facilityId, passOn, patientId, share, verify])

  useEffect(() => {
    if (!reads) return
    void load({ cursors: FIRST_PAGE })
    return () => { sequence.current += 1 }
  }, [load, reads])

  const tableRows = useMemo<RecordRow[]>(() => (rows ?? []).map(encounter => ({
    id: encounter.id,
    name: encounterTitle(encounter),
    // One patient's chart: the row says what the visit was for, not the patient's name again.
    context: encounter.chiefComplaint || NO_COMPLAINT,
    contextSub: encounterTypeLabel(encounter.encounterType),
    status: encounter.status,
    updated: encounter.startedAt,
    details: [
      { label: 'Type of visit', value: encounterTypeLabel(encounter.encounterType) },
      { label: 'Complaint', value: encounter.chiefComplaint || NO_COMPLAINT },
      { label: 'Status', value: statusLabel(encounter.status) },
    ],
  })), [rows])

  const filtered = useMemo(() => {
    const words = search.trim().toLowerCase()
    if (!words) return tableRows
    // The time shown in the Started column is searched too, as it was while the quick view repeated it.
    return tableRows.filter(row => [row.name, row.id, row.context, statusLabel(row.status), formatWhen(row.updated), ...row.details.map(detail => String(detail.value))]
      .join(' ').toLowerCase().includes(words))
  }, [search, tableRows])

  const canCreate = chart.canWrite && chart.can('ehr.encounter.write')
  const { cursors, next } = position
  const paged = cursors.length >= 2 || next !== null

  return (
    <>
      <EhrPageHeading
        // Today's eyebrow over the open patient's record (staff/routes/Clinical.tsx:1767).
        eyebrow={`Clinical record · ${chart.facilityName}`}
        title={TITLE}
        // One primary: "New consultation" (only when changes are allowed; read-only offers no dead end). Refresh is secondary.
        primaryAction={canCreate ? <EhrButton onClick={() => navigate(href('new'))}>{NEW_TITLE}</EhrButton> : undefined}
        secondaryActions={reads ? <EhrButton variant="secondary" busy={loading} onClick={() => { if (!loading) void load({ cursors, fresh: true }) }}>Refresh</EhrButton> : undefined}
      />
      {!reads ? <EhrCard><p>{NO_RECORD_ACCESS}</p></EhrCard> : null}
      {reads ? <EhrCard>
        <SearchField label="Search consultations" value={search} onChange={setSearch} />
        {notice ? (
          notice.alert ? <ErrorBox>{notice.text}</ErrorBox> : <p className="hid-ehr-clinical-note" role="status">{notice.text}</p>
        ) : null}
        {paged ? (
          <Pager
            label="Consultation pages"
            page={cursors.length}
            busy={loading}
            onPrevious={cursors.length >= 2 ? () => void load({ cursors: cursors.slice(0, -1), paging: true }) : undefined}
            onNext={next ? () => void load({ cursors: [...cursors, next], paging: true }) : undefined}
          />
        ) : null}
        {error ? <ErrorBox>{error}</ErrorBox> : null}
        {rows === null ? (loading ? <Loading label="Loading consultations…" /> : null) : (
          <RecordTable
            caption="Consultations"
            contextHeader="Complaint"
            // The time a consultation shows is when it started, not when it was last changed.
            updatedHeader="Started"
            rows={filtered}
            hrefFor={row => href(row.id)}
            stateFor={() => (pass ? { checked: pass } : undefined)}
            // No encounters is said in today's one sentence; "No matching records" is only for a search that found none.
            emptyTitle={rows.length === 0 ? NO_ENCOUNTERS : undefined}
            emptyMessage={rows.length === 0 ? null : 'Change your search.'}
          />
        )}
      </EhrCard> : null}
    </>
  )
}

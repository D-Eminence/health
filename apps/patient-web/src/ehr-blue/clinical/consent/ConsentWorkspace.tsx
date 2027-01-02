import { ChevronRight, Inbox, KeyRound, RotateCcw, Search, SearchX, Send } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Route, Routes } from 'react-router-dom'
import { PageState } from '../../../kasuwa/parts'
import { Alert, Button, Card, Field, Input, ListRow, PageHeader, Select } from '../../../kasuwa/ui'
import { ACCESS_OUTCOME_FILTERS, ACCESS_REQUEST_STATUSES, staffApi, type AccessRequest, type AccessRequestStatus } from '../../../staff/api'
import { outcome } from '../../../staff/routes/AccessRequests'
import { accessLevelLabel } from '../../../plainLabels'
import { formatWhen } from '../parts/format'
import { Workspace, useClinical, useWorkspaceHref } from '../parts/Workspace'
import type { EhrBluePageStatus } from '../types'
import { waitingHere } from '../../../pageFocus'
import { usePausedWords } from '../../../pausedWords'
import { SharedWithYouCard } from '../patients/SharingCards'
import { ACCESS_CLOSED, CLOSE_GRANT, CLOSE_REASON, OPEN_SHARED, actionUnavailable, administratorOf } from './access'
import { PinAccess } from './PinAccess'
import { RequestAccess } from './RequestAccess'
import { OutcomeBadge, RequestDetail } from './RequestDetail'
import { FILTER_LABELS, closable, closeError, patientContext, statusNote, useAccessRequests } from './requests'

/** Every part is on today's Health ID API: access requests, their outcomes, closing a grant and the patient PIN. */
export const consentStatus: EhrBluePageStatus = 'live'

export const TITLE = 'Access requests'

/**
 * Access requests: the requests this clinician sent at this facility, asking a patient ("Request"), the patient's
 * Access PIN ("Patient PIN"), and one request's page. Reached from Patients.
 */
export function ConsentWorkspace() {
  return (
    <Workspace path="consent" title={TITLE}>
      <Routes>
        <Route index element={<RequestList />} />
        <Route path="new" element={<RequestAccess />} />
        <Route path="pin" element={<PinAccess />} />
        <Route path=":recordId" element={<RequestDetail />} />
      </Routes>
    </Workspace>
  )
}

function RequestList() {
  const { facility, can, permissions, activePatient, setActivePatient } = useClinical()
  const href = useWorkspaceHref()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<AccessRequestStatus | ''>('')
  const { requests, loading, error, outcomesReported, load } = useAccessRequests(status)
  const administrator = administratorOf(facility, permissions)
  const closeUnavailable = actionUnavailable(CLOSE_GRANT, permissions, administrator)
  const [closing, setClosing] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  // The request whose close was refused: said in its row, where the button was pressed, while the row is there.
  const [refusedRow, setRefusedRow] = useState<string | null>(null)
  const refusal = useRef<HTMLDivElement>(null)
  /** After each close: whether the person is still where they pressed, or nowhere. */
  const [settled, setSettled] = useState<{ readonly here: () => boolean } | null>(null)
  // A close already on its way is not sent again by a second press.
  const sending = useRef(false)
  const title = useRef<HTMLHeadingElement>(null)

  // Closing, or a refresh after a refused close, can take the row's Close access away: focus goes to the page heading,
  // unless it is somewhere already, as today's does (AccessRequests.tsx:65-66, 101). What happened is announced, and a
  // refusal under its button is brought into view, unless the person went on to something else meanwhile.
  useLayoutEffect(() => {
    if (!settled) return
    const stayed = settled.here()
    const focused = document.activeElement
    if (!focused || focused === document.body || !focused.isConnected) title.current?.focus()
    if (stayed) refusal.current?.scrollIntoView?.({ block: 'nearest' })
  }, [settled])

  /** Today's Close access from the list (AccessRequests.tsx:83-98): the same close as the request's page, at once. */
  async function closeAccess(request: AccessRequest) {
    if (!facility || !request.consentGrantId || closeUnavailable || sending.current) return
    const grantId = request.consentGrantId
    const here = waitingHere()
    sending.current = true
    setClosing(request.accessRequestId)
    setFailure('')
    setNotice('')
    let refused = ''
    try {
      await staffApi.closeGrant(facility.id, grantId, CLOSE_REASON)
      // The open record, if this grant opened it, has ended too.
      if (activePatient?.lookup.authorization.consentGrantId === grantId) setActivePatient(null)
    } catch (caught) {
      refused = closeError(caught)
    }
    // Read again either way, then say what happened.
    try {
      await load()
    } finally {
      sending.current = false
      setClosing(null)
    }
    if (refused) { setFailure(refused); setRefusedRow(request.accessRequestId) }
    else setNotice(ACCESS_CLOSED)
    setSettled({ here })
  }

  /**
   * Today's status filter (AccessRequests.tsx:114-115) only reads the list again: what a close said stays (the success
   * sentence is kept, as today's notice is), and a refused close goes, as today's load() clears it (:79).
   */
  function changeStatus(value: AccessRequestStatus | '') {
    setFailure('')
    setStatus(value)
  }

  /** Today's Refresh (AccessRequests.tsx:120): reads the list again, which clears a refused close (:79). */
  function refresh() {
    if (loading) return
    setFailure('')
    void load()
  }

  const filters: readonly AccessRequestStatus[] = outcomesReported || (ACCESS_OUTCOME_FILTERS as readonly string[]).includes(status)
    ? [...ACCESS_REQUEST_STATUSES, ...ACCESS_OUTCOME_FILTERS] : ACCESS_REQUEST_STATUSES
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase()
    const all = requests ?? []
    if (!words) return all
    // A request is also found by its own status in today's filter words, so "approved" finds every approved request,
    // whatever came of it (today's "Approved (any outcome)").
    return all.filter(request => [request.reason, patientContext(request), accessLevelLabel(request.scope), outcome(request).label, statusNote(request),
      FILTER_LABELS[request.status as AccessRequestStatus]].join(' ').toLowerCase().includes(words))
  }, [requests, search])
  const empty = !requests || shown.length > 0 ? null
    : requests.length === 0
      ? { icon: Inbox, title: status ? `No access requests: ${FILTER_LABELS[status].toLowerCase()}` : 'No access requests', description: 'Requests you send for this facility will appear here.' }
      : { icon: SearchX, title: 'No matching requests', description: 'Try a different word.' }
  const failedInRow = failure !== '' && !error && shown.some(request => request.accessRequestId === refusedRow)
  const found = usePausedWords(!requests ? '' : empty?.title ?? `${shown.length} ${shown.length === 1 ? 'request' : 'requests'}`)

  return (
    <div className="flex flex-col gap-6">
      {/* One primary: ask a patient. The PIN is the quieter second way in. Today's PIN name and lede (Patients.tsx:238,
          AccessRequests.tsx:108); the request button says "Ask for access", as the Start menu asks (owner, 2 Nov). */}
      <PageHeader title={TITLE} titleRef={title} description="Requests are scoped to your active facility and staff account. A pending request never grants record access."
        actions={can('identity.consent.write') || can('identity.patient-access-pin.verify') ? <>
          {can('identity.patient-access-pin.verify') ? <Button to={href('pin')} icon={KeyRound}>Patient PIN</Button> : null}
          {can('identity.consent.write') ? <Button to={href('new')} variant="primary" icon={Send}>Ask for access</Button> : null}
        </> : undefined} />
      <div className="flex flex-col gap-3 @xl:flex-row @xl:items-end">
        <Field label="Search" htmlFor="consent-search" className="min-w-0 flex-1">
          <Input id="consent-search" type="search" icon={Search} autoComplete="off" value={search} onChange={event => setSearch(event.target.value)} />
        </Field>
        <Field label="Status" htmlFor="consent-status" className="@xl:w-60">
          <Select id="consent-status" value={status} onChange={event => changeStatus(event.target.value as AccessRequestStatus | '')}>
            <option value="">Any status</option>
            {filters.map(value => <option key={value} value={value}>{FILTER_LABELS[value]}</option>)}
          </Select>
        </Field>
        {/* Focusable while the list is read, when a second press does nothing. */}
        <Button icon={RotateCcw} aria-busy={loading || undefined} onClick={refresh}>Refresh</Button>
      </div>
      {/* Mounted throughout and only visually hidden while empty, so what a close says is announced. Today's says only
          the sentence (AccessRequests.tsx:122-124): no title, and nothing more when the open record's grant was the one closed. */}
      <div role="status" className="empty:sr-only">
        {notice ? <Alert intent="success" live={false}>{notice}</Alert> : null}
      </div>
      {failure && !failedInRow ? <Alert intent="error">{failure}</Alert> : null}
      <p role="status" className="sr-only">{found}</p>
      {/* A refused close whose re-read failed too says only the refusal, as today's does: its close error replaces the
          list's (AccessRequests.tsx:98-99, one error line). Refresh reads the list again. */}
      {!facility || (failure && error) ? null : <PageState loading={loading} error={error} hasData={requests !== null} onRetry={() => void load()} what="requests" empty={empty}>
        <Card>
          <ul className="m-0 list-none divide-y divide-line p-0" aria-label="Access requests">
            {shown.map(request => <li key={request.accessRequestId} className="flex flex-wrap items-center">
              {/* A request found through a filter is read with it on its page too: the address names the filter, not the patient.
                  The row shows when it was requested, as today's list does (AccessRequests.tsx:123). */}
              <ListRow className="min-w-0 flex-[1_1_18rem]" to={status ? `${href(request.accessRequestId)}?status=${status}` : href(request.accessRequestId)} title={request.reason}
                subtitle={[patientContext(request), accessLevelLabel(request.scope), `requested ${formatWhen(request.requestedAt)}`, statusNote(request)].filter(Boolean).join(' · ')}
                trailing={<><OutcomeBadge request={request} /><ChevronRight className="size-4 text-ink-3" aria-hidden /></>} />
              {/* Today's row action (AccessRequests.tsx:130-132), beside the row's link rather than inside it, named as today's
                  is. Busy, it stays focusable (aria-disabled, not disabled), as the request page's Close access does: focus is
                  not lost while the close is sent, and a second press sends nothing (closeAccess returns meanwhile). */}
              {closable(request) && !closeUnavailable ? <div className="px-5 pb-3 @md:py-3 @md:pl-0">
                <Button size="sm" aria-disabled={closing === request.accessRequestId || undefined} aria-busy={closing === request.accessRequestId || undefined}
                  disabled={closing !== null && closing !== request.accessRequestId} onClick={() => void closeAccess(request)}>
                  {closing === request.accessRequestId ? 'Closing…' : 'Close access'}</Button>
              </div> : null}
              {failedInRow && refusedRow === request.accessRequestId ? <div ref={refusal} className="basis-full px-5 pb-3"><Alert intent="error" size="sm">{failure}</Alert></div> : null}
            </li>)}
          </ul>
          {requests && requests.length === 100 ? <p className="m-0 border-t border-line px-5 py-3 text-[0.8125rem] text-ink-3">Showing the 100 most recent requests.</p> : null}
        </Card>
      </PageState>}
      {/* Patient sharing lives on Patients; a role that cannot open Patients (identity.patient.read) has it here, so
          nobody sees it twice. Each card keeps its own permission checks; opening a shared record needs a patient
          lookup, which such a role cannot make, so Open says why and does nothing. */}
      {facility && !can('identity.patient.read') ? <div className="flex flex-col gap-6 empty:hidden">
        <SharedWithYouCard facilityId={facility.id} permissions={permissions} busy={false}
          openUnavailable={actionUnavailable(OPEN_SHARED, permissions, administrator)} onOpen={() => {}} />
      </div> : null}
    </div>
  )
}

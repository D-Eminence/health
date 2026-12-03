import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Plus, Undo2 } from 'lucide-react'
import { isHidApiError } from '@hid/http'
import { lagosDay } from '@hid/ui/display'
import { parseNaira } from '../../ehr-blue/departments/commerce/money'
import { Alert, Button, Card, DescriptionList, Field, Input, Select, Textarea } from '../../kasuwa/ui'
import { Modal, Segmented } from '../../kasuwa/interactive'
import { methodWords, PAYMENT_STATUS_WORDS, rateWords } from '../../partner/words'
import type { AdminActor } from '../api'
import { Page, Pager, Refresh, Table, pageNumber, useUrlFilters } from '../ui'
import { partnerAdminApi, PARTNER_PAGE_SIZE } from './api'
import type { AdminCommissionRow, AdminLeadDetail, AdminLeadRow, AdminPaymentRow, CommissionPreview } from './types'
import {
  canLedger, day, FormCheck, FormDialog, HubView, money, moment, Problem, ReasonField, reasonRefused, reasonTooShort,
  TestAccountsFilter, useHubResource, useWriteKey,
} from './ui'
import { ADJUSTMENT_REASON_MIN, hubFieldProblems, hubProblem, REVERSAL_REASON_MIN } from './words'

/**
 * The hub's money (contract section 10, functions 49 to 57): sales Health ID recorded against a partner's facility and
 * the commissions each made, adjustments, and payments to partners and their reversal. Recording money needs
 * `platform.partner.ledger`; Health ID records payments, it never moves money.
 */

function DateFilters({ id, from, to, onChange }: { id: string; from: string; to: string; onChange: (next: { from: string; to: string }) => void }) {
  const today = lagosDay()
  return <>
    <Field label="From" htmlFor={`${id}-from`}><Input id={`${id}-from`} type="date" max={to || today} value={from}
      onChange={event => onChange({ from: event.target.value, to })} /></Field>
    <Field label="To" htmlFor={`${id}-to`}><Input id={`${id}-to`} type="date" min={from || undefined} max={today} value={to}
      onChange={event => onChange({ from, to: event.target.value })} /></Field>
  </>
}

/* ---------------------------------------------------------------- Sales ---------------------------------------------------------------- */

export function PartnerSalesPage({ actor }: { actor: AdminActor }) {
  const [filters, setFilters] = useUrlFilters(['from', 'to', 'member', 'tests', 'page', 'facility'] as const)
  const page = pageNumber(filters.page)
  const includeQa = filters.tests === 'yes'
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.transactions({ from: filters.from || undefined, to: filters.to || undefined,
    memberId: filters.member || undefined, includeQa, page }, signal), [filters.from, filters.to, filters.member, includeQa, page])
  const resource = useHubResource(load, 'The sales could not be loaded.')
  // A facility's page opens this with `?facility=` to record a sale for it.
  const [recording, setRecording] = useState(Boolean(filters.facility))
  const [notice, setNotice] = useState<string | null>(null)

  return <Page eyebrow="Partners" title="Sales"
    description="Sales Health ID made to partners’ facilities, and the commissions each one earned."
    action={<>
      <Refresh onClick={resource.reload} disabled={resource.loading} />
      {canLedger(actor) && !resource.closed ? <Button variant="primary" icon={Plus} onClick={() => setRecording(true)}>Record sale</Button> : null}
    </>}>
    <div className="flex flex-wrap items-end gap-3">
      <DateFilters id="partner-sales" from={filters.from} to={filters.to} onChange={range => setFilters({ ...range, page: '' })} />
      <TestAccountsFilter checked={includeQa} onChange={checked => setFilters({ tests: checked ? 'yes' : '', page: '' })} />
    </div>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <HubView resource={resource} empty={value => value.items.length === 0} emptyTitle="No sale recorded yet.">{value => <>
      <Table headings={['Date', 'Facility', 'Service', 'Sale', 'Commissions', 'Reference']}>
        {value.items.map(row => <tr key={row.id}>
          <td>{day(row.transactionDate)}</td>
          <td><Link to={`/admin/partners/facilities/${encodeURIComponent(row.leadId)}`}><strong>{row.leadName}</strong></Link>
            {row.description ? <small>{row.description}</small> : null}</td>
          <td>{row.serviceName}</td>
          <td>{money(row.amountKobo)}{row.source === 'import' ? <small>From the earlier hub</small> : null}</td>
          <td>{money(row.commissions.reduce((total, item) => total + item.commissionAmountKobo, 0))}
            <small>{row.commissions.length === 1 ? '1 commission' : `${row.commissions.length} commissions`}</small></td>
          <td>{row.reference ?? 'None'}</td>
        </tr>)}
      </Table>
      <Pager page={value.page} pageSize={value.pageSize || PARTNER_PAGE_SIZE} total={value.total} disabled={resource.loading}
        onPage={next => setFilters({ page: next > 1 ? String(next) : '' })} />
    </>}</HubView>
    {recording && <RecordSaleDialog leadId={filters.facility || null}
      onClose={() => { setRecording(false); if (filters.facility) setFilters({ facility: '' }) }}
      onRecorded={text => { setRecording(false); setFilters({ facility: '' }); setNotice(text); resource.reload() }} />}
  </Page>
}

/**
 * Record a sale (functions 49 and 51; defect 16): the commissions are checked first, then the sale is recorded with
 * that check's `expectedPreviewSha256`. Any change to the sale clears the check. When the rates changed in between
 * (409 `PREVIEW_STALE`), the check is made again and shown, and nothing is recorded until it is confirmed.
 */
function RecordSaleDialog({ leadId, onClose, onRecorded }: { leadId: string | null; onClose: () => void; onRecorded: (text: string) => void }) {
  const writeKey = useWriteKey()
  const [search, setSearch] = useState('')
  const [found, setFound] = useState<AdminLeadRow[] | null>(null)
  const [lead, setLead] = useState<AdminLeadDetail | null>(null)
  const services = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.services(signal), []), 'The services could not be loaded.')
  const [serviceId, setServiceId] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(lagosDay())
  const [description, setDescription] = useState('')
  const [reference, setReference] = useState('')
  const [notes, setNotes] = useState('')
  const [preview, setPreview] = useState<CommissionPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const today = lagosDay()

  const choose = useCallback(async (id: string) => {
    setProblem(null); setPreview(null); setServiceId('')
    try { setLead(await partnerAdminApi.lead(id)) }
    catch (caught) { setProblem(hubProblem(caught, 'The facility could not be loaded. Try again.')) }
  }, [])
  useEffect(() => { if (leadId) void choose(leadId) }, [leadId, choose])

  async function find() {
    if (!search.trim()) return
    setProblem(null)
    try { setFound((await partnerAdminApi.leads({ q: search.trim(), includeQa: true, pageSize: 10 })).items) }
    catch (caught) { setProblem(hubProblem(caught, 'The facilities could not be searched. Try again.')) }
  }
  /** Any change to the sale clears the check: a sale is recorded only as it was checked. */
  const change = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setPreview(null) }

  function sale() {
    const amountKobo = parseNaira(amount)
    const problems: Record<string, string> = {}
    if (!lead) problems.leadId = 'Choose the facility.'
    if (!serviceId) problems.serviceId = 'Choose the service.'
    if (amountKobo === null || amountKobo <= 0) problems.amountKobo = 'Enter the amount of the sale in naira.'
    if (!date || date > today) problems.transactionDate = 'Enter a date no later than today.'
    setFields(problems)
    return Object.keys(problems).length || !lead || amountKobo === null ? null
      : { leadId: lead.id, serviceId, amountKobo, transactionDate: date }
  }

  async function check() {
    const body = sale()
    if (!body || busy) return
    setBusy(true); setProblem(null)
    try { setPreview(await partnerAdminApi.previewCommission(body)) }
    catch (caught) { setFields(hubFieldProblems(caught)); setProblem(hubProblem(caught, 'The commissions could not be checked. Try again.')) }
    finally { setBusy(false) }
  }

  async function record() {
    const body = sale()
    if (!body || !preview || busy) return
    if (!description.trim()) { setFields({ description: 'Say what was sold.' }); return }
    setBusy(true); setProblem(null)
    try {
      const answer = await partnerAdminApi.recordTransaction({ ...body, description: description.trim(),
        ...(reference.trim() ? { reference: reference.trim() } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}),
        expectedPreviewSha256: preview.previewSha256 }, { key: writeKey.key() })
      writeKey.done()
      const total = answer.commissions.reduce((sum, item) => sum + item.commissionAmountKobo, 0)
      onRecorded(`The sale to ${lead?.name ?? 'the facility'} is recorded, with ${money(total)} in commissions.`)
    } catch (caught) {
      if (isHidApiError(caught) && caught.code === 'PREVIEW_STALE') {
        // The rates changed since the check: check again, and record only once the new figures are confirmed.
        writeKey.done()
        setPreview(null)
        try { setPreview(await partnerAdminApi.previewCommission(body)) } catch { /* the words below say what to do */ }
      }
      setFields(hubFieldProblems(caught))
      setProblem(hubProblem(caught, 'The sale could not be recorded. Try again.'))
    } finally { setBusy(false) }
  }

  const offered = (services.data?.items ?? []).filter(item => lead?.serviceIds.includes(item.id))
  return <Modal open onClose={() => { if (!busy) onClose() }} title="Record sale" size="lg"
    description="Check the commissions first. The sale is recorded with exactly the figures you checked."
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button>
      {preview ? <Button variant="primary" loading={busy} disabled={busy} onClick={() => void record()}>Record sale</Button>
        : <Button variant="primary" loading={busy} disabled={busy} onClick={() => void check()}>Check commissions</Button>}</>}>
    <div className="flex flex-col gap-4">
      <Problem text={problem} />
      {lead ? <p className="m-0 text-sm text-ink-2">Facility: <strong className="text-ink">{lead.name}</strong>, registered by {lead.memberName}.{' '}
        {!leadId && <Button variant="link" size="sm" onClick={() => { setLead(null); setPreview(null) }}>Choose another</Button>}</p>
        : <>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Facility" htmlFor="sale-search" className="min-w-0 flex-1" error={fields.leadId}>
              <Input id="sale-search" type="search" value={search} placeholder="Search by name" onChange={event => setSearch(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void find() } }} />
            </Field>
            <Button onClick={() => void find()}>Search</Button>
          </div>
          {found && (found.length === 0 ? <p className="m-0 text-sm text-ink-3">No facility has that name.</p>
            : <ul className="m-0 flex flex-col gap-1 p-0">{found.map(item => <li key={item.id} className="list-none">
              <Button variant="link" size="sm" onClick={() => void choose(item.id)}>{item.name}, {item.memberName}</Button></li>)}</ul>)}
        </>}
      {lead && <>
        <Field label="Service" htmlFor="sale-service" error={fields.serviceId}
          hint={offered.length === 0 ? 'This facility has no service yet. Add one to the facility first.' : undefined}>
          <Select id="sale-service" value={serviceId} onChange={event => change(setServiceId)(event.target.value)}>
            <option value="">Choose a service</option>
            {offered.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Amount of the sale (₦)" htmlFor="sale-amount" error={fields.amountKobo}>
            <Input id="sale-amount" inputMode="decimal" value={amount} onChange={event => change(setAmount)(event.target.value)} /></Field>
          <Field label="Date of the sale" htmlFor="sale-date" error={fields.transactionDate}>
            <Input id="sale-date" type="date" max={today} value={date} onChange={event => change(setDate)(event.target.value)} /></Field>
        </div>
        <Field label="What was sold" htmlFor="sale-description" error={fields.description}>
          <Input id="sale-description" maxLength={300} value={description} onChange={event => setDescription(event.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Reference" htmlFor="sale-reference" optional error={fields.reference}>
            <Input id="sale-reference" maxLength={120} value={reference} onChange={event => setReference(event.target.value)} /></Field>
          <Field label="Notes" htmlFor="sale-notes" optional>
            <Input id="sale-notes" maxLength={1000} value={notes} onChange={event => setNotes(event.target.value)} /></Field>
        </div>
      </>}
      {preview && <section aria-labelledby="sale-preview-title" className="flex flex-col gap-2">
        <h3 id="sale-preview-title" className="m-0 text-title-3 text-ink">Commissions this sale makes</h3>
        {preview.rows.length === 0 ? <p className="m-0 text-sm text-ink-3">No partner earns on this sale.</p>
          : <Table headings={['Partner', 'Kind', 'Rate', 'Commission']}>
            {preview.rows.map(row => <tr key={`${row.memberId}-${row.earningKind}`}>
              <td>{row.memberName}</td><td>{row.earningKind === 'direct' ? 'Their own facility' : 'Their team’s facility'}</td>
              <td>{rateWords(row)}</td><td>{money(row.commissionAmountKobo)}</td>
            </tr>)}
          </Table>}
        <p className="m-0 text-sm font-medium text-ink">Total commissions: {money(preview.totalKobo)}</p>
      </section>}
    </div>
  </Modal>
}

/* ------------------------------------------------------------ Commissions ------------------------------------------------------------ */

export function PartnerCommissionsPage({ actor }: { actor: AdminActor }) {
  const [filters, setFilters] = useUrlFilters(['from', 'to', 'member', 'paid', 'tests', 'page'] as const)
  const page = pageNumber(filters.page)
  const includeQa = filters.tests === 'yes'
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.commissions({ from: filters.from || undefined, to: filters.to || undefined,
    memberId: filters.member || undefined, paymentStatus: filters.paid || undefined, includeQa, page }, signal),
  [filters.from, filters.to, filters.member, filters.paid, includeQa, page])
  const resource = useHubResource(load, 'The commissions could not be loaded.')
  const [adjusting, setAdjusting] = useState<AdminCommissionRow | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const ledger = canLedger(actor)

  return <Page eyebrow="Partners" title="Commissions" description="What each partner earned on each sale, what was adjusted and what is still to pay."
    action={<Refresh onClick={resource.reload} disabled={resource.loading} />}>
    <div className="flex flex-wrap items-end gap-3">
      <DateFilters id="partner-commissions" from={filters.from} to={filters.to} onChange={range => setFilters({ ...range, page: '' })} />
      <Field label="Paid" htmlFor="partner-commissions-paid">
        <Select id="partner-commissions-paid" value={filters.paid} onChange={event => setFilters({ paid: event.target.value, page: '' })}>
          <option value="">Any</option>
          {(Object.keys(PAYMENT_STATUS_WORDS) as (keyof typeof PAYMENT_STATUS_WORDS)[]).map(key =>
            <option key={key} value={key}>{PAYMENT_STATUS_WORDS[key]}</option>)}
        </Select>
      </Field>
      <TestAccountsFilter checked={includeQa} onChange={checked => setFilters({ tests: checked ? 'yes' : '', page: '' })} />
      {filters.member && <Button size="sm" onClick={() => setFilters({ member: '', page: '' })}>Show every partner’s</Button>}
    </div>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <HubView resource={resource} empty={value => value.items.length === 0} emptyTitle="No commission yet.">{value => <>
      <Table headings={['Partner', 'Sale', 'Rate', 'Earned', 'Paid', ...(ledger ? [''] : [])]}>
        {value.items.map(row => <tr key={row.commissionId}>
          <td><Link to={`/admin/partners/members/${encodeURIComponent(row.memberId)}`}><strong>{row.memberName}</strong></Link>
            <small>{row.earningKind === 'direct' ? 'Their own facility' : 'Their team’s facility'}</small></td>
          <td>{row.leadName}<small>{row.serviceName}, {day(row.transactionDate)}</small></td>
          <td>{rateWords(row.rate)}</td>
          <td>{money(row.earnedKobo)}{row.adjustmentsKobo !== 0 ? <small>{money(row.originalKobo)} before adjustments</small> : null}</td>
          <td>{PAYMENT_STATUS_WORDS[row.paymentStatus]}<small>{money(row.outstandingKobo)} to pay</small></td>
          {ledger ? <td><Button size="sm" onClick={() => setAdjusting(row)} aria-label={`Adjust ${row.memberName}’s commission on ${row.leadName}`}>Adjust</Button></td> : null}
        </tr>)}
      </Table>
      <Pager page={value.page} pageSize={value.pageSize || PARTNER_PAGE_SIZE} total={value.total} disabled={resource.loading}
        onPage={next => setFilters({ page: next > 1 ? String(next) : '' })} />
    </>}</HubView>
    {adjusting && <AdjustDialog commission={adjusting} onClose={() => setAdjusting(null)}
      onSaved={text => { setAdjusting(null); setNotice(text); resource.reload() }} />}
  </Page>
}

/**
 * Adjust a commission (function 53): add to it or take from it, with a reason of at least 5 characters (defect 15). The
 * minimum is said under the reason before anything is sent; a shorter reason is refused here with the same words, and
 * the server's own 422 `REASON_TOO_SHORT` is shown on the reason too. It can't fall below what was already paid.
 */
export function AdjustDialog({ commission, onClose, onSaved }: { commission: AdminCommissionRow; onClose: () => void; onSaved: (text: string) => void }) {
  const writeKey = useWriteKey()
  const [direction, setDirection] = useState<'add' | 'deduct'>('add')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')

  async function save() {
    const value = parseNaira(amount)
    if (value === null || value <= 0) throw new FormCheck('Enter an amount in naira, more than nothing.', 'amountKobo')
    if (reason.trim().length < ADJUSTMENT_REASON_MIN) throw new FormCheck(reasonTooShort(ADJUSTMENT_REASON_MIN), 'reason')
    try {
      const answer = await partnerAdminApi.adjustCommission(commission.commissionId,
        { amountKobo: direction === 'add' ? value : -value, reason: reason.trim() }, { key: writeKey.key() })
      writeKey.done()
      onSaved(`${commission.memberName}’s commission on ${commission.leadName} now earns ${money(answer.earnedKobo)}, with ${money(answer.outstandingKobo)} still to pay.`)
    } catch (caught) {
      if (reasonRefused(caught)) throw new FormCheck(reasonTooShort(ADJUSTMENT_REASON_MIN), 'reason')
      throw caught
    }
  }

  return <FormDialog title="Adjust commission" submitLabel="Save adjustment" onClose={onClose} onSubmit={save}
    description={`${commission.memberName}, ${commission.leadName} (${commission.serviceName}). It earns ${money(commission.earnedKobo)} now; ${money(commission.allocatedKobo)} of it is paid.`}
    fallback="The adjustment could not be saved. Try again.">{fields => <>
    <Segmented ariaLabel="Add or take away" value={direction} onChange={setDirection}
      options={[{ value: 'add', label: 'Add to it' }, { value: 'deduct', label: 'Take away from it' }]} />
    <Field label="Amount (₦)" htmlFor="adjust-amount" error={fields.amountKobo} errorId="adjust-amount-error">
      <Input id="adjust-amount" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)}
        aria-invalid={fields.amountKobo ? true : undefined} aria-describedby={fields.amountKobo ? 'adjust-amount-error' : undefined} />
    </Field>
    <ReasonField id="adjust-reason" value={reason} onChange={setReason} min={ADJUSTMENT_REASON_MIN} error={fields.reason} />
  </>}</FormDialog>
}

/* --------------------------------------------------------------- Payments --------------------------------------------------------------- */

const PAYMENT_METHODS = ['bank_transfer', 'cash', 'cheque', 'mobile_money', 'other'] as const

export function PartnerPaymentsPage({ actor }: { actor: AdminActor }) {
  const [filters, setFilters] = useUrlFilters(['from', 'to', 'member', 'tests', 'page'] as const)
  const page = pageNumber(filters.page)
  const includeQa = filters.tests === 'yes'
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.payments({ from: filters.from || undefined, to: filters.to || undefined,
    memberId: filters.member || undefined, includeQa, page }, signal), [filters.from, filters.to, filters.member, includeQa, page])
  const resource = useHubResource(load, 'The payments could not be loaded.')
  const [recording, setRecording] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  return <Page eyebrow="Partners" title="Payments to partners" description="Payments Health ID made to partners, and what each one paid."
    action={<>
      <Refresh onClick={resource.reload} disabled={resource.loading} />
      {canLedger(actor) && !resource.closed ? <Button variant="primary" icon={Plus} onClick={() => setRecording(true)}>Record payment</Button> : null}
    </>}>
    <div className="flex flex-wrap items-end gap-3">
      <DateFilters id="partner-payments" from={filters.from} to={filters.to} onChange={range => setFilters({ ...range, page: '' })} />
      <TestAccountsFilter checked={includeQa} onChange={checked => setFilters({ tests: checked ? 'yes' : '', page: '' })} />
      {filters.member && <Button size="sm" onClick={() => setFilters({ member: '', page: '' })}>Show every partner’s</Button>}
    </div>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <HubView resource={resource} empty={value => value.items.length === 0} emptyTitle="No payment recorded yet.">{value => <>
      <Table headings={['Date', 'Partner', 'Amount', 'How', 'Reference', 'Status']}>
        {value.items.map(row => <tr key={row.id}>
          <td><Link to={`/admin/partners/payments/${encodeURIComponent(row.id)}`}><strong>{day(row.paymentDate)}</strong></Link></td>
          <td>{row.memberName}</td><td>{money(row.amountKobo)}</td><td>{methodWords(row.paymentMethod)}</td>
          <td>{row.reference ?? 'None'}</td><td>{row.reversed ? 'Reversed' : 'Recorded'}</td>
        </tr>)}
      </Table>
      <Pager page={value.page} pageSize={value.pageSize || PARTNER_PAGE_SIZE} total={value.total} disabled={resource.loading}
        onPage={next => setFilters({ page: next > 1 ? String(next) : '' })} />
    </>}</HubView>
    {recording && <RecordPaymentDialog memberId={filters.member || null} onClose={() => setRecording(false)}
      onSaved={text => { setRecording(false); setNotice(text); resource.reload() }} />}
  </Page>
}

/** Record a payment to a partner (function 56): to their oldest commissions first, or to the ones chosen. */
function RecordPaymentDialog({ memberId, onClose, onSaved }: { memberId: string | null; onClose: () => void; onSaved: (text: string) => void }) {
  const writeKey = useWriteKey()
  const members = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.members({ pageSize: 200, includeQa: true }, signal), []),
    'The partners could not be loaded.')
  const [member, setMember] = useState(memberId ?? '')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(lagosDay())
  const [method, setMethod] = useState<string>('bank_transfer')
  const [reference, setReference] = useState('')
  const [notes, setNotes] = useState('')
  const [choose, setChoose] = useState(false)
  const [chosen, setChosen] = useState<string[]>([])
  const owed = useHubResource(useCallback((signal?: AbortSignal) => member
    ? partnerAdminApi.commissions({ memberId: member, includeQa: true, pageSize: 200 }, signal).then(page => page.items.filter(row => row.outstandingKobo > 0))
    : Promise.resolve([] as AdminCommissionRow[]), [member]), 'Their commissions could not be loaded.')
  const today = lagosDay()
  const person = members.data?.items.find(item => item.id === member)

  async function save() {
    if (!member) throw new FormCheck('Choose the partner.', 'memberId')
    const amountKobo = parseNaira(amount)
    if (amountKobo === null || amountKobo <= 0) throw new FormCheck('Enter the amount paid in naira.', 'amountKobo')
    if (!date || date > today) throw new FormCheck('Enter a date no later than today.', 'paymentDate')
    if (choose && chosen.length === 0) throw new FormCheck('Choose the commissions this pays, or pay the oldest first.')
    const answer = await partnerAdminApi.recordPayment({ memberId: member, amountKobo, paymentDate: date, paymentMethod: method,
      ...(reference.trim() ? { reference: reference.trim() } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(choose ? { commissionIds: chosen } : {}) }, { key: writeKey.key() })
    writeKey.done()
    onSaved(`A payment of ${money(amountKobo)} to ${person?.fullName ?? 'the partner'} is recorded. It paid ${answer.allocations.length === 1
      ? '1 commission' : `${answer.allocations.length} commissions`}. We email them that a payment was recorded.`)
  }

  return <FormDialog title="Record payment" submitLabel="Record payment" onClose={onClose} onSubmit={save} size="lg"
    description="Record a payment Health ID made to a partner. Health ID does not send the money from here."
    fallback="The payment could not be recorded. Try again.">{fields => <>
    <Field label="Partner" htmlFor="payment-member" error={fields.memberId}
      hint={person ? `${money(person.finance.outstandingKobo)} still to pay.` : undefined}>
      <Select id="payment-member" value={member} onChange={event => { setMember(event.target.value); setChosen([]) }}>
        <option value="">Choose a partner</option>
        {(members.data?.items ?? []).map(item => <option key={item.id} value={item.id}>{item.fullName}</option>)}
      </Select>
    </Field>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Amount paid (₦)" htmlFor="payment-amount" error={fields.amountKobo}>
        <Input id="payment-amount" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></Field>
      <Field label="Paid on" htmlFor="payment-date" error={fields.paymentDate}>
        <Input id="payment-date" type="date" max={today} value={date} onChange={event => setDate(event.target.value)} /></Field>
      <Field label="How it was paid" htmlFor="payment-method">
        <Select id="payment-method" value={method} onChange={event => setMethod(event.target.value)}>
          {PAYMENT_METHODS.map(item => <option key={item} value={item}>{methodWords(item)}</option>)}
        </Select>
      </Field>
      <Field label="Reference" htmlFor="payment-reference" optional error={fields.reference}>
        <Input id="payment-reference" maxLength={120} value={reference} onChange={event => setReference(event.target.value)} /></Field>
    </div>
    <Field label="Notes" htmlFor="payment-notes" optional><Textarea id="payment-notes" rows={2} maxLength={1000} value={notes}
      onChange={event => setNotes(event.target.value)} /></Field>
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-[13px] font-medium text-ink-2">What it pays</legend>
      <label className="inline-flex items-center gap-2 text-sm"><input type="radio" name="payment-allocation" checked={!choose}
        onChange={() => setChoose(false)} /> Their oldest commissions first</label>
      <label className="inline-flex items-center gap-2 text-sm"><input type="radio" name="payment-allocation" checked={choose}
        onChange={() => setChoose(true)} disabled={!member} /> The commissions I choose</label>
      {choose && member && (owed.data?.length === 0 ? <p className="m-0 text-sm text-ink-3">Nothing is owed to this partner.</p>
        : <ul className="m-0 flex flex-col gap-1 p-0">{(owed.data ?? []).map(row => <li key={row.commissionId} className="list-none">
          <label className="inline-flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={chosen.includes(row.commissionId)}
            onChange={event => setChosen(event.target.checked ? [...chosen, row.commissionId] : chosen.filter(id => id !== row.commissionId))} />
            <span>{row.leadName}, {row.serviceName}, {day(row.transactionDate)}: {money(row.outstandingKobo)} to pay</span></label>
        </li>)}</ul>)}
    </fieldset>
  </>}</FormDialog>
}

export function PartnerPaymentPage({ actor }: { actor: AdminActor }) {
  const { paymentId = '' } = useParams()
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.payment(paymentId, signal), [paymentId])
  const resource = useHubResource(load, 'This payment could not be loaded.')
  const [reversing, setReversing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const payment = resource.data

  return <Page eyebrow="Partners" title={payment ? `Payment to ${payment.memberName}` : 'Payment'}
    description={payment ? `${money(payment.amountKobo)} on ${day(payment.paymentDate)}` : 'A payment to a partner.'}
    back={{ to: '/admin/partners/payments', label: 'Back to payments' }}
    action={payment && !payment.reversed && canLedger(actor)
      ? <Button icon={Undo2} onClick={() => setReversing(true)}>Reverse payment</Button> : undefined}>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <HubView resource={resource}>{value => <PaymentDetails payment={value} />}</HubView>
    {payment && reversing && <ReverseDialog payment={payment} onClose={() => setReversing(false)}
      onSaved={text => { setReversing(false); setNotice(text); resource.reload() }} />}
  </Page>
}

function PaymentDetails({ payment }: { payment: AdminPaymentRow }) {
  return <>
    {payment.reversal && <Alert intent="warning" title="This payment was reversed">
      {moment(payment.reversal.createdAt)}: {payment.reversal.reason}</Alert>}
    <Card className="p-4 sm:p-5">
      <DescriptionList items={[
        ['Partner', <Link key="member" to={`/admin/partners/members/${encodeURIComponent(payment.memberId)}`}>{payment.memberName}</Link>],
        ['Amount', money(payment.amountKobo)], ['Paid on', day(payment.paymentDate)], ['How', methodWords(payment.paymentMethod)],
        ['Reference', payment.reference ?? 'None'], ['Recorded', moment(payment.createdAt)],
        payment.source === 'import' ? ['From', 'The earlier hub'] : null,
        payment.notes ? ['Notes', payment.notes] : null,
      ]} />
    </Card>
    <section aria-labelledby="payment-allocations" className="flex flex-col gap-2">
      <h2 id="payment-allocations" className="m-0 text-title-3 text-ink">What it paid</h2>
      {payment.allocations.length === 0 ? <p className="m-0 text-sm text-ink-3">It paid no commission.</p>
        : <Table headings={['Sale', 'Facility', 'Service', 'Kind', 'Paid']}>
          {payment.allocations.map(row => <tr key={row.commissionId}>
            <td>{day(row.transactionDate)}</td><td>{row.leadName}</td><td>{row.serviceName}</td>
            <td>{row.earningKind === 'direct' ? 'Their own facility' : 'Their team’s facility'}</td><td>{money(row.amountKobo)}</td>
          </tr>)}
        </Table>}
    </section>
  </>
}

/** Reverse a payment (function 57): with a reason of at least 10 characters, shown before sending as for an adjustment. */
function ReverseDialog({ payment, onClose, onSaved }: { payment: AdminPaymentRow; onClose: () => void; onSaved: (text: string) => void }) {
  const writeKey = useWriteKey()
  const [reason, setReason] = useState('')
  async function save() {
    if (reason.trim().length < REVERSAL_REASON_MIN) throw new FormCheck(reasonTooShort(REVERSAL_REASON_MIN), 'reason')
    try {
      await partnerAdminApi.reversePayment(payment.id, reason.trim(), { key: writeKey.key() })
      writeKey.done()
      onSaved(`The payment of ${money(payment.amountKobo)} to ${payment.memberName} is reversed. What it paid is owed again.`)
    } catch (caught) {
      if (reasonRefused(caught)) throw new FormCheck(reasonTooShort(REVERSAL_REASON_MIN), 'reason')
      throw caught
    }
  }
  return <FormDialog title="Reverse this payment?" submitLabel="Reverse payment" destructive onClose={onClose} onSubmit={save}
    description={`${money(payment.amountKobo)} to ${payment.memberName} on ${day(payment.paymentDate)}. The commissions it paid are owed again. This can’t be undone.`}
    fallback="The payment could not be reversed. Try again.">{fields =>
    <ReasonField id="reverse-reason" value={reason} onChange={setReason} min={REVERSAL_REASON_MIN} error={fields.reason} />}
  </FormDialog>
}

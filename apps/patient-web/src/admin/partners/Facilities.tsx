import { useCallback, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Link2, Link2Off, Pencil, Plus } from 'lucide-react'
import { isHidApiError } from '@hid/http'
import { lagosDay } from '@hid/ui/display'
import { Badge, Button, Card, DescriptionList, Field, Input, Select, Textarea } from '../../kasuwa/ui'
import { ONBOARDING_STATUSES, ONBOARDING_WORDS, PAYMENT_STATUS_WORDS, rateWords } from '../../partner/words'
import { adminApi, type AdminActor, type Facility } from '../api'
import { has, Page, Pager, Refresh, Table, pageNumber, useUrlFilters } from '../ui'
import { partnerAdminApi, PARTNER_PAGE_SIZE } from './api'
import type { AdminLeadDetail, AdminLeadRow, LeadSave, OnboardingStatus } from './types'
import {
  canLedger, canManage, day, FormCheck, FormDialog, HubView, money, moment, NOTES_MAX, Problem, ReasonField, TestAccountsFilter,
  useHubResource, useWriteKey,
} from './ui'
import { adminEventWords, DUPLICATE_REASON_MIN, hubProblem } from './words'

/**
 * The facilities partners registered (contract section 10, functions 43 to 48; "leads" in the API): every partner's,
 * with their progress. An administrator who manages the hub registers one for a partner, edits or moves one to another
 * partner (If-Match its version), and links one to the Health ID customer it became, or unlinks it.
 *
 * Linking finds the customer by searching Health ID's facilities (GET /api/v1/admin/facilities), which needs
 * `platform.facility.read`. Section 10 defines no lookup of its own, and partner_admin (4.2) holds no facility code, so
 * only an account that can read the facility list is offered Link; anyone else who manages the hub is told plainly who
 * can. Unlinking needs no search, so every manager keeps it. (A contract decision is pending: a lookup route in section
 * 10, or a facility code for partner_admin.)
 */

/** Whether this account can search Health ID's facilities, which linking a facility to its customer needs. */
export const canSearchFacilities = (actor: AdminActor) => has(actor, 'platform.facility.read')

export function PartnerFacilitiesPage({ actor }: { actor: AdminActor }) {
  const [filters, setFilters] = useUrlFilters(['q', 'progress', 'member', 'tests', 'page'] as const)
  const page = pageNumber(filters.page)
  const includeQa = filters.tests === 'yes'
  const [search, setSearch] = useState(filters.q)
  // The progress is the lead list's `onboardingStatus` filter; the list refuses `status` (contract 6.4).
  const progress = ONBOARDING_STATUSES.find(status => status === filters.progress)
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.leads({ q: filters.q || undefined, includeQa, page,
    memberId: filters.member || undefined, onboardingStatus: progress }, signal),
  [filters.q, progress, filters.member, includeQa, page])
  const resource = useHubResource(load, 'The facilities could not be loaded.')
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  return <Page eyebrow="Partners" title="Partner facilities"
    description="Facilities partners registered, how far each has got, and which became Health ID customers."
    action={<>
      <Refresh onClick={resource.reload} disabled={resource.loading} />
      {canManage(actor) && !resource.closed ? <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Register facility</Button> : null}
    </>}>
    <div className="flex flex-wrap items-end gap-3">
      <form className="flex flex-wrap items-end gap-2" role="search" onSubmit={event => { event.preventDefault(); setFilters({ q: search.trim(), page: '' }) }}>
        <Field label="Search by name or contact" htmlFor="partner-lead-search">
          <Input id="partner-lead-search" type="search" value={search} onChange={event => setSearch(event.target.value)} />
        </Field>
        <Button type="submit">Search</Button>
      </form>
      <Field label="Progress" htmlFor="partner-lead-progress">
        <Select id="partner-lead-progress" value={progress ?? ''} onChange={event => setFilters({ progress: event.target.value, page: '' })}>
          <option value="">Any</option>
          {ONBOARDING_STATUSES.map(status => <option key={status} value={status}>{ONBOARDING_WORDS[status]}</option>)}
        </Select>
      </Field>
      <TestAccountsFilter checked={includeQa} onChange={checked => setFilters({ tests: checked ? 'yes' : '', page: '' })} />
      {filters.member && <Button size="sm" onClick={() => setFilters({ member: '', page: '' })}>Show every partner’s</Button>}
    </div>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    <HubView resource={resource} empty={value => value.items.length === 0} emptyTitle="No facility registered yet.">{value => <>
      <Table headings={['Facility', 'Partner', 'Where', 'Registered', 'Progress', 'Health ID customer']}>
        {value.items.map(lead => <tr key={lead.id}>
          <td><Link to={`/admin/partners/facilities/${encodeURIComponent(lead.id)}`}><strong>{lead.name}</strong></Link><small>{lead.categoryName}</small></td>
          <td>{lead.memberName}</td>
          <td>{[lead.city, lead.state].filter(Boolean).join(', ') || 'Not given'}</td>
          <td>{day(lead.registeredOn)}</td>
          <td>{ONBOARDING_WORDS[lead.onboardingStatus]}</td>
          <td>{lead.linkedToCustomer ? 'Linked' : 'Not linked'}{lead.identityNameMatch && !lead.linkedToCustomer
            ? <small><Badge size="sm" tone="info">Name matches a Health ID facility</Badge></small> : null}</td>
        </tr>)}
      </Table>
      <Pager page={value.page} pageSize={value.pageSize || PARTNER_PAGE_SIZE} total={value.total} disabled={resource.loading}
        onPage={next => setFilters({ page: next > 1 ? String(next) : '' })} />
    </>}</HubView>
    {adding && <LeadDialog lead={null} onClose={() => setAdding(false)}
      onSaved={text => { setAdding(false); setNotice(text); resource.reload() }} />}
  </Page>
}

const EMPTY_LEAD = {
  name: '', categoryId: '', contactPerson: '', contactEmail: '', contactPhone: '', state: '', city: '', address: '', memberId: '',
  onboardingStatus: 'new' as OnboardingStatus, registeredOn: '', notes: '', serviceIds: [] as string[],
}

/** Register a facility for a partner (function 45), or edit one (46; If-Match), moving it to another partner if need be. */
function LeadDialog({ lead, onClose, onSaved }: { lead: AdminLeadRow | null; onClose: () => void; onSaved: (text: string) => void }) {
  const writeKey = useWriteKey()
  const choices = useHubResource(useCallback(async (signal?: AbortSignal) => {
    const [categories, services, members] = await Promise.all([partnerAdminApi.categories(signal), partnerAdminApi.services(signal),
      partnerAdminApi.members({ status: 'active', pageSize: 200, includeQa: true }, signal)])
    return { categories: categories.items, services: services.items, members: members.items }
  }, []), 'The choices could not be loaded.')
  const [values, setValues] = useState<typeof EMPTY_LEAD>(() => lead ? {
    name: lead.name, categoryId: lead.categoryId, contactPerson: lead.contactPerson, contactEmail: lead.contactEmail ?? '',
    contactPhone: lead.contactPhone, state: lead.state, city: lead.city, address: lead.address, memberId: lead.memberId,
    onboardingStatus: lead.onboardingStatus, registeredOn: lead.registeredOn, notes: lead.notes, serviceIds: lead.serviceIds,
  } : { ...EMPTY_LEAD, registeredOn: lagosDay() })
  const [duplicate, setDuplicate] = useState(false)
  const [reason, setReason] = useState('')
  const set = <K extends keyof typeof values>(key: K, value: (typeof values)[K]) => setValues(current => ({ ...current, [key]: value }))
  const today = lagosDay()

  async function save() {
    if (!values.memberId) throw new FormCheck('Choose the partner.', 'memberId')
    if (!values.categoryId) throw new FormCheck('Choose the kind of facility.', 'categoryId')
    if (values.registeredOn > today) throw new FormCheck('Enter a date no later than today.', 'registeredOn')
    if (duplicate && reason.trim().length < DUPLICATE_REASON_MIN) throw new FormCheck(`Write at least ${DUPLICATE_REASON_MIN} characters.`, 'duplicateReviewReason')
    const body: LeadSave = {
      name: values.name.trim(), categoryId: values.categoryId, contactPerson: values.contactPerson.trim(),
      contactPhone: values.contactPhone.trim(), state: values.state.trim(), city: values.city.trim(), memberId: values.memberId,
      onboardingStatus: values.onboardingStatus, registeredOn: values.registeredOn, serviceIds: values.serviceIds,
      ...(values.contactEmail.trim() ? { contactEmail: values.contactEmail.trim() } : {}),
      address: values.address.trim(), notes: values.notes.trim(),
      ...(duplicate ? { duplicateReviewReason: reason.trim() } : {}),
    }
    try {
      if (lead) await partnerAdminApi.updateLead(lead, body, { key: writeKey.key() })
      else await partnerAdminApi.createLead({ ...body, memberId: values.memberId }, { key: writeKey.key() })
    } catch (caught) {
      // A possible duplicate is registered only with a reason, kept with it (contract section 10).
      if (isHidApiError(caught) && caught.code === 'POTENTIAL_DUPLICATE') setDuplicate(true)
      throw caught
    }
    writeKey.done()
    onSaved(`${body.name ?? 'The facility'} is saved.`)
  }

  const data = choices.data
  // A facility stays on its partner's side (contract 6.4, Q-R6): an edit offers only partners on the same side as the
  // current one, test with test and real with real; moving it across answers 422.
  const current = lead ? data?.members.find(member => member.id === lead.memberId) : undefined
  const partners = (data?.members ?? []).filter(member => !current || member.isQa === current.isQa)
  return <FormDialog title={lead ? `Edit ${lead.name}` : 'Register a facility'} submitLabel="Save facility" onClose={onClose} onSubmit={save}
    fallback="The facility could not be saved. Try again." size="lg">{fields => <>
    <Field label="Partner" htmlFor="lead-member" error={fields.memberId}
      hint={lead ? 'Choosing another partner moves the facility to them. Commissions already recorded stay where they are.' : undefined}>
      <Select id="lead-member" value={values.memberId} onChange={event => set('memberId', event.target.value)}>
        <option value="">Choose a partner</option>
        {lead && !(data?.members ?? []).some(member => member.id === lead.memberId)
          ? <option value={lead.memberId}>{lead.memberName}</option> : null}
        {partners.map(member => <option key={member.id} value={member.id}>{member.fullName}</option>)}
      </Select>
    </Field>
    <Field label="Facility name" htmlFor="lead-name" error={fields.name}>
      <Input id="lead-name" required maxLength={200} value={values.name} onChange={event => set('name', event.target.value)} /></Field>
    <Field label="Kind of facility" htmlFor="lead-category" error={fields.categoryId}>
      <Select id="lead-category" value={values.categoryId} onChange={event => set('categoryId', event.target.value)}>
        <option value="">Choose a kind</option>
        {(data?.categories ?? []).filter(item => item.status === 'active' || item.id === values.categoryId)
          .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Select>
    </Field>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Contact person" htmlFor="lead-contact" error={fields.contactPerson}>
        <Input id="lead-contact" required maxLength={120} value={values.contactPerson} onChange={event => set('contactPerson', event.target.value)} /></Field>
      <Field label="Contact phone" htmlFor="lead-phone" error={fields.contactPhone}>
        <Input id="lead-phone" type="tel" required maxLength={20} value={values.contactPhone} onChange={event => set('contactPhone', event.target.value)} /></Field>
      <Field label="Contact email" htmlFor="lead-email" optional error={fields.contactEmail}>
        <Input id="lead-email" type="email" maxLength={254} value={values.contactEmail} onChange={event => set('contactEmail', event.target.value)} /></Field>
      <Field label="Registered on" htmlFor="lead-registered" error={fields.registeredOn}>
        <Input id="lead-registered" type="date" required max={today} value={values.registeredOn} onChange={event => set('registeredOn', event.target.value)} /></Field>
      <Field label="State" htmlFor="lead-state" error={fields.state}>
        <Input id="lead-state" required maxLength={60} value={values.state} onChange={event => set('state', event.target.value)} /></Field>
      <Field label="City or town" htmlFor="lead-city" error={fields.city}>
        <Input id="lead-city" required maxLength={80} value={values.city} onChange={event => set('city', event.target.value)} /></Field>
    </div>
    <Field label="Address" htmlFor="lead-address" optional><Textarea id="lead-address" rows={2} maxLength={300} value={values.address}
      onChange={event => set('address', event.target.value)} /></Field>
    <Field label="Progress" htmlFor="lead-progress">
      <Select id="lead-progress" value={values.onboardingStatus} onChange={event => set('onboardingStatus', event.target.value as OnboardingStatus)}>
        {ONBOARDING_STATUSES.map(status => <option key={status} value={status}>{ONBOARDING_WORDS[status]}</option>)}
      </Select>
    </Field>
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-[13px] font-medium text-ink-2">Services they are interested in</legend>
      {(data?.services ?? []).filter(item => item.status === 'active' || values.serviceIds.includes(item.id)).map(item =>
        <label key={item.id} className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={values.serviceIds.includes(item.id)}
          onChange={event => set('serviceIds', event.target.checked ? [...values.serviceIds, item.id] : values.serviceIds.filter(id => id !== item.id))} />
          {item.name}</label>)}
    </fieldset>
    <Field label="Notes" htmlFor="lead-notes" optional><Textarea id="lead-notes" rows={2} maxLength={NOTES_MAX} value={values.notes}
      onChange={event => set('notes', event.target.value)} /></Field>
    {duplicate && <ReasonField id="lead-duplicate-reason" label="Why register it anyway" value={reason} onChange={setReason}
      min={DUPLICATE_REASON_MIN} error={fields.duplicateReviewReason} keptWhere="It is kept with the facility." />}
  </>}</FormDialog>
}

export function PartnerFacilityPage({ actor }: { actor: AdminActor }) {
  const { leadId = '' } = useParams()
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.lead(leadId, signal), [leadId])
  const resource = useHubResource(load, 'This facility could not be loaded.')
  const [editing, setEditing] = useState(false)
  const [linking, setLinking] = useState(false)
  const [unlinking, setUnlinking] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const lead = resource.data
  const manage = canManage(actor)
  const search = canSearchFacilities(actor)
  const done = (text: string) => { setEditing(false); setLinking(false); setUnlinking(false); setNotice(text); resource.reload() }

  return <Page eyebrow="Partners" title={lead?.name ?? 'Facility'} description={lead ? `${lead.categoryName}, registered by ${lead.memberName}` : 'A facility a partner registered.'}
    back={{ to: '/admin/partners/facilities', label: 'Back to partner facilities' }}
    action={lead && manage ? <>
      {lead.linkedToCustomer
        ? <Button icon={Link2Off} onClick={() => setUnlinking(true)}>Unlink customer</Button>
        : search ? <Button icon={Link2} onClick={() => setLinking(true)}>Link to Health ID customer</Button> : null}
      <Button variant="primary" icon={Pencil} onClick={() => setEditing(true)}>Edit</Button>
    </> : undefined}>
    <div role="status">{notice && <p className="admin-success">{notice}</p>}</div>
    {lead && manage && !search && !lead.linkedToCustomer && <p className="m-0 text-sm text-ink-2">
      Linking this facility to its Health ID customer needs a search of Health ID’s facilities, which your roles don’t
      include. An administrator who can see Health ID’s facilities can link it.</p>}
    <HubView resource={resource}>{value => <LeadDetails lead={value} ledger={canLedger(actor)} facilities={search} />}</HubView>
    {lead && editing && <LeadDialog lead={lead} onClose={() => setEditing(false)} onSaved={done} />}
    {lead && linking && <LinkDialog lead={lead} onClose={() => setLinking(false)} onSaved={done} />}
    {lead && unlinking && <UnlinkDialog lead={lead} onClose={() => setUnlinking(false)} onSaved={done} />}
  </Page>
}

function LeadDetails({ lead, ledger, facilities }: { lead: AdminLeadDetail; ledger: boolean; facilities: boolean }) {
  return <>
    <Card className="p-4 sm:p-5">
      <DescriptionList items={[
        ['Partner', <Link key="member" to={`/admin/partners/members/${encodeURIComponent(lead.memberId)}`}>{lead.memberName}</Link>],
        ['Contact', [lead.contactPerson, lead.contactPhone, lead.contactEmail].filter(Boolean).join(', ')],
        ['Where', [lead.address, lead.city, lead.state].filter(Boolean).join(', ') || 'Not given'],
        ['Registered', day(lead.registeredOn)], ['Progress', ONBOARDING_WORDS[lead.onboardingStatus]],
        ['Health ID customer', lead.linkedToCustomer
          ? <span key="linked">Linked {lead.linkedAt ? moment(lead.linkedAt) : ''}{lead.facilityId && facilities
            ? <> · <Link to={`/admin/facilities/${encodeURIComponent(lead.facilityId)}`}>Open the facility</Link></> : null}</span>
          : lead.identityNameMatch ? 'Not linked. Its name matches a Health ID facility.' : 'Not linked'],
        lead.notes ? ['Notes', lead.notes] : null,
      ]} />
    </Card>
    {lead.duplicateReviews.length > 0 && <section aria-labelledby="lead-duplicates" className="flex flex-col gap-2">
      <h2 id="lead-duplicates" className="m-0 text-title-3 text-ink">Registered as a possible duplicate</h2>
      <ul className="m-0 flex flex-col gap-1 pl-5 text-sm">{lead.duplicateReviews.map(review =>
        <li key={`${review.matchedLeadId}-${review.reviewedAt}`}>{moment(review.reviewedAt)}: {review.reason} (<Link
          to={`/admin/partners/facilities/${encodeURIComponent(review.matchedLeadId)}`}>the other facility</Link>)</li>)}</ul>
    </section>}
    <section aria-labelledby="lead-progress" className="flex flex-col gap-2">
      <h2 id="lead-progress" className="m-0 text-title-3 text-ink">Progress</h2>
      {lead.statusHistory.length === 0 ? <p className="m-0 text-sm text-ink-3">No change yet.</p>
        : <ul className="m-0 flex flex-col gap-1 pl-5 text-sm">{lead.statusHistory.map(row =>
          <li key={`${row.changedAt}-${row.toStatus}`}>{moment(row.changedAt)}: {row.fromStatus ? `${ONBOARDING_WORDS[row.fromStatus]} to ` : ''}{ONBOARDING_WORDS[row.toStatus]}</li>)}</ul>}
    </section>
    <section aria-labelledby="lead-commissions" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="lead-commissions" className="m-0 text-title-3 text-ink">Commissions</h2>
        {ledger && <Button size="sm" to={`/admin/partners/sales?facility=${encodeURIComponent(lead.id)}`}>Record a sale</Button>}
      </div>
      {lead.commissions.length === 0 ? <p className="m-0 text-sm text-ink-3">No commission yet.</p>
        : <Table headings={['Sale', 'Service', 'Kind', 'Rate', 'Earned', 'Paid']}>
          {lead.commissions.map(row => <tr key={row.commissionId}>
            <td>{day(row.transactionDate)}</td><td>{row.serviceName}</td><td>{row.earningKind === 'direct' ? 'Their own facility' : 'Their team’s facility'}</td>
            <td>{rateWords(row.rate)}</td><td>{money(row.earnedKobo)}</td><td>{PAYMENT_STATUS_WORDS[row.paymentStatus]}</td>
          </tr>)}
        </Table>}
    </section>
    <section aria-labelledby="lead-activity" className="flex flex-col gap-2">
      <h2 id="lead-activity" className="m-0 text-title-3 text-ink">Activity</h2>
      {lead.activity.length === 0 ? <p className="m-0 text-sm text-ink-3">Nothing yet.</p>
        : <ul className="m-0 flex flex-col gap-1 pl-5 text-sm">{lead.activity.map(event =>
          <li key={event.id}>{moment(event.createdAt)}: {event.actorLabel} {adminEventWords(event)}</li>)}</ul>}
    </section>
  </>
}

/**
 * Link a facility to the Health ID customer it became (function 47; If-Match): found by searching Health ID's
 * facilities by name, so no id is typed. The customer is the facility's organization.
 */
function LinkDialog({ lead, onClose, onSaved }: { lead: AdminLeadRow; onClose: () => void; onSaved: (text: string) => void }) {
  const writeKey = useWriteKey()
  const [query, setQuery] = useState(lead.name)
  const [found, setFound] = useState<Facility[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchProblem, setSearchProblem] = useState<string | null>(null)
  const [chosen, setChosen] = useState<Facility | null>(null)

  async function search() {
    if (searching || !query.trim()) return
    setSearching(true); setSearchProblem(null); setChosen(null)
    try { setFound((await adminApi.facilities({ query: query.trim(), pageSize: 10 })).items) }
    catch (caught) { setSearchProblem(hubProblem(caught, 'Health ID’s facilities could not be searched. Try again.')) }
    finally { setSearching(false) }
  }

  async function save() {
    if (!chosen) throw new FormCheck('Search for the facility, then choose it.')
    await partnerAdminApi.linkLead(lead, { organizationId: chosen.organizationId, facilityId: chosen.id }, { key: writeKey.key() })
    writeKey.done()
    onSaved(`${lead.name} is linked to ${chosen.name}.`)
  }

  return <FormDialog title={`Link ${lead.name}`} submitLabel="Link" onClose={onClose} onSubmit={save}
    description="Choose the Health ID facility this became. Its partner is then credited with the customer."
    fallback="The facility could not be linked. Try again.">{() => <>
    <div className="flex flex-wrap items-end gap-2">
      <Field label="Health ID facility name" htmlFor="lead-link-search" className="min-w-0 flex-1">
        <Input id="lead-link-search" type="search" value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void search() } }} />
      </Field>
      <Button onClick={() => void search()} loading={searching} disabled={searching}>Search</Button>
    </div>
    <Problem text={searchProblem} />
    {found && (found.length === 0 ? <p className="m-0 text-sm text-ink-3">No Health ID facility has that name.</p>
      : <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-[13px] font-medium text-ink-2">Choose the facility</legend>
        {found.map(facility => <label key={facility.id} className="inline-flex items-start gap-2 text-sm">
          <input type="radio" name="lead-link-choice" className="mt-1" checked={chosen?.id === facility.id} onChange={() => setChosen(facility)} />
          <span><strong>{facility.name}</strong><br /><span className="text-ink-3">{facility.organizationName}</span></span>
        </label>)}
      </fieldset>)}
  </>}</FormDialog>
}

function UnlinkDialog({ lead, onClose, onSaved }: { lead: AdminLeadRow; onClose: () => void; onSaved: (text: string) => void }) {
  const writeKey = useWriteKey()
  async function save() {
    await partnerAdminApi.unlinkLead(lead, { key: writeKey.key() })
    writeKey.done()
    onSaved(`${lead.name} is no longer linked to a Health ID customer.`)
  }
  return <FormDialog title={`Unlink ${lead.name}?`} submitLabel="Unlink" destructive size="sm" onClose={onClose} onSubmit={save}
    fallback="The facility could not be unlinked. Try again.">{() =>
    <p className="m-0 text-sm text-ink-2">The partner is no longer credited with this Health ID customer. Commissions already recorded stay. You can link it again later.</p>}
  </FormDialog>
}

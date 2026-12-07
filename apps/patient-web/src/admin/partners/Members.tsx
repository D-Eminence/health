import { useCallback, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Pencil, Send, UserPlus } from 'lucide-react'
import { Alert, Badge, Button, Card, DescriptionList, Field, Input, Select, Textarea } from '../../kasuwa/ui'
import { SuccessModal } from '../../kasuwa/parts'
import { EMPTY_MEMBER, MemberFormDialog, type MemberValues } from '../../partner/MemberForm'
import { INVITATION_WORDS, MEMBER_TYPE_WORDS } from '../../partner/words'
import type { AdminActor } from '../api'
import { Page, Pager, Refresh, Table, pageNumber, useUrlFilters } from '../ui'
import { partnerAdminApi, PARTNER_PAGE_SIZE } from './api'
import { RulesPanel } from './Catalogue'
import type { AdminMemberDetail, AdminMemberRow, AgentDisposition, MemberCreate, MemberType, MemberUpdate } from './types'
import {
  canManage, day, FormCheck, HubView, money, moment, NOTES_MAX, Problem, TestAccountsFilter, useHubResource, useWriteKey,
} from './ui'
import { hubProblem } from './words'

/**
 * The partners (contract section 10, functions 31 to 35): every master partner and field agent, their team, invitation,
 * agreement and earnings. An administrator who manages the hub adds a partner (the invitation goes by email), edits
 * one (If-Match its version) and resends an invitation; each is confirmed in a dialog once done (defect 13). The ops
 * email's link (section 11) opens `/admin/partners/members/<memberId>`.
 */

const STATUS_FILTERS = [{ value: 'all', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'inactive', label: 'Not active' }] as const

/** What was just done, for the dialog that says so (defect 13). */
export type MemberDone =
  | { kind: 'created'; memberId: string; name: string; email: string; sent: boolean }
  | { kind: 'saved'; name: string }
  | { kind: 'resent'; memberId: string; name: string; email: string; sent: boolean }

/** The dialog after an administrator adds a partner, saves their details or resends their invitation (defect 13). */
export function MemberSuccess({ done, onClose, onResent }: {
  done: MemberDone | null; onClose: () => void; onResent: (next: MemberDone) => void
}) {
  const writeKey = useWriteKey()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (!done) return null
  const unsent = done.kind !== 'saved' && !done.sent

  async function resend() {
    if (!done || done.kind === 'saved' || busy) return
    setBusy(true); setProblem(null)
    try {
      const answer = await partnerAdminApi.resendInvitation(done.memberId, { key: writeKey.key() })
      writeKey.done()
      onResent({ kind: 'resent', memberId: done.memberId, name: done.name, email: done.email, sent: answer.invitationSent })
    } catch (caught) { setProblem(hubProblem(caught, 'The invitation could not be sent again. Try again.')) }
    finally { setBusy(false) }
  }

  const title = done.kind === 'created' ? 'Partner added' : done.kind === 'saved' ? 'Changes saved'
    : done.sent ? 'Invitation sent' : 'Invitation not sent'
  return <SuccessModal open title={title} onClose={() => { setProblem(null); onClose() }}
    action={unsent ? <Button loading={busy} disabled={busy} onClick={() => void resend()}>Resend invitation</Button> : undefined}>
    {done.kind === 'created' && done.sent && <p>We sent an invitation to {done.email}. {done.name} can sign in to the Partner Hub once they accept it.</p>}
    {done.kind === 'created' && !done.sent && <p>{done.name} is added, but the invitation email could not be sent. Use Resend invitation to try again.</p>}
    {done.kind === 'saved' && <p>{done.name}’s details are saved.</p>}
    {done.kind === 'resent' && done.sent && <p>We sent a new invitation to {done.email}. The earlier one no longer works.</p>}
    {done.kind === 'resent' && !done.sent && <p>The invitation email to {done.email} could not be sent. Try again later.</p>}
    {problem && <Alert intent="error" size="sm">{problem}</Alert>}
  </SuccessModal>
}

/**
 * Active master partners, for a field agent's team: one read of the active partners, test accounts included, masters
 * kept. Each picker then offers only the masters on the partner's own side (`onSide`): a test field agent's team is a
 * test master partner and a real one's a real master partner (contract 5.2; any other answers 422).
 */
function useMasters(skip = false) {
  const load = useCallback((signal?: AbortSignal) => skip
    ? Promise.resolve([] as AdminMemberRow[])
    : partnerAdminApi.members({ status: 'active', pageSize: 200, includeQa: true }, signal)
      .then(page => page.items.filter(member => member.memberType === 'master')),
  [skip])
  return useHubResource(load, 'The master partners could not be loaded.')
}

/** The masters a partner on this side may work for: test with test, real with real (contract 5.2). */
export function onSide(masters: readonly AdminMemberRow[] | null | undefined, isQa: boolean): AdminMemberRow[] {
  return (masters ?? []).filter(master => master.isQa === isQa)
}

export function PartnerMembersPage({ actor }: { actor: AdminActor }) {
  const [filters, setFilters] = useUrlFilters(['q', 'status', 'tests', 'page'] as const)
  const page = pageNumber(filters.page)
  const status = filters.status === 'active' || filters.status === 'inactive' ? filters.status : 'all'
  const includeQa = filters.tests === 'yes'
  const [search, setSearch] = useState(filters.q)
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.members({ q: filters.q || undefined,
    status: status === 'all' ? undefined : status, includeQa, page }, signal), [filters.q, status, includeQa, page])
  const resource = useHubResource(load, 'The partners could not be loaded.')
  const [adding, setAdding] = useState(false)
  const [done, setDone] = useState<MemberDone | null>(null)

  return <Page eyebrow="Partners" title="Partners"
    description="Master partners and field agents: their team, invitation, agreement and earnings."
    action={<>
      <Refresh onClick={resource.reload} disabled={resource.loading} />
      {canManage(actor) && !resource.closed ? <Button variant="primary" icon={UserPlus} onClick={() => setAdding(true)}>Add partner</Button> : null}
    </>}>
    <div className="flex flex-wrap items-end gap-3">
      <form className="flex flex-wrap items-end gap-2" role="search" onSubmit={event => { event.preventDefault(); setFilters({ q: search.trim(), page: '' }) }}>
        <Field label="Search by name, email or phone" htmlFor="partner-member-search">
          <Input id="partner-member-search" type="search" value={search} onChange={event => setSearch(event.target.value)} />
        </Field>
        <Button type="submit">Search</Button>
      </form>
      <Field label="Access" htmlFor="partner-member-status">
        <Select id="partner-member-status" value={status} onChange={event => setFilters({ status: event.target.value === 'all' ? '' : event.target.value, page: '' })}>
          {STATUS_FILTERS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </Select>
      </Field>
      <TestAccountsFilter checked={includeQa} onChange={checked => setFilters({ tests: checked ? 'yes' : '', page: '' })} />
    </div>
    <HubView resource={resource} empty={value => value.items.length === 0}
      emptyTitle={filters.q ? 'No partner matches this search.' : 'No partner yet.'}>{value => <>
      <Table headings={['Partner', 'Kind', 'Where', 'Invitation and agreement', 'Facilities', 'Earned', 'Access']}>
        {value.items.map(member => <tr key={member.id}>
          <td><Link to={`/admin/partners/members/${encodeURIComponent(member.id)}`}><strong>{member.fullName}</strong></Link>
            <small>{member.email}</small>{member.isQa ? <small><Badge size="sm" tone="info">Test account</Badge></small> : null}</td>
          <td>{MEMBER_TYPE_WORDS[member.memberType]}</td>
          <td>{[member.city, member.state].filter(Boolean).join(', ') || 'Not given'}</td>
          <td>{INVITATION_WORDS[member.invitationStatus]}<small>{member.agreementAccepted ? 'Agreement accepted' : 'Agreement not accepted yet'}</small></td>
          <td>{member.facilities} registered<small>{member.onboarded} onboarded</small></td>
          <td>{money(member.finance.earnedKobo)}<small>{money(member.finance.outstandingKobo)} to pay</small></td>
          <td>{member.status === 'active' ? 'Active' : 'Not active'}</td>
        </tr>)}
      </Table>
      <Pager page={value.page} pageSize={value.pageSize || PARTNER_PAGE_SIZE} total={value.total} disabled={resource.loading}
        onPage={next => setFilters({ page: next > 1 ? String(next) : '' })} />
    </>}</HubView>
    {adding && <CreateMemberDialog onClose={() => setAdding(false)}
      onCreated={next => { setAdding(false); setDone(next); resource.reload() }} />}
    <MemberSuccess done={done} onClose={() => setDone(null)} onResent={next => { setDone(next); resource.reload() }} />
  </Page>
}

/** Add a partner (function 33): a master, or a field agent in a master's team or on their own, and an optional first rate. */
function CreateMemberDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (done: MemberDone) => void }) {
  const masters = useMasters()
  const services = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.services(signal), []), 'The services could not be loaded.')
  const writeKey = useWriteKey()
  const [memberType, setMemberType] = useState<MemberType>('master')
  const [parentMemberId, setParent] = useState('')
  const [notes, setNotes] = useState('')
  const [testPartner, setTestPartner] = useState(false)
  const [ruleService, setRuleService] = useState('')
  const [rulePercent, setRulePercent] = useState('')
  // The Team picker offers the masters on the side chosen here; a field agent in a master's team then takes its side
  // from that master, so the choice is not shown once a master is chosen (contract 5.2: the parent has the same isQa).
  const teamMasters = onSide(masters.data, testPartner)
  const followsMaster = memberType === 'field' && parentMemberId !== ''
  const isQa = followsMaster ? (teamMasters.find(master => master.id === parentMemberId)?.isQa ?? testPartner) : testPartner

  async function create(values: MemberValues) {
    let initialRule: MemberCreate['initialRule']
    if (ruleService) {
      const basisPoints = percentToBasisPoints(rulePercent)
      if (basisPoints === null) throw new FormCheck('Enter the rate as a percentage from 0 to 100, for example 10 or 12.5.')
      initialRule = { serviceId: ruleService, directPercentBasisPoints: basisPoints }
    }
    const body: MemberCreate = { ...values, memberType, state: values.state, city: values.city, address: values.address,
      ...(memberType === 'field' && parentMemberId ? { parentMemberId } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}), ...(isQa ? { isQa: true } : {}), ...(initialRule ? { initialRule } : {}) }
    const answer = await partnerAdminApi.createMember(body, { key: writeKey.key() })
    writeKey.done()
    onCreated({ kind: 'created', memberId: answer.id, name: values.fullName, email: values.email, sent: answer.invitationSent })
  }

  return <MemberFormDialog open title="Add partner" initial={EMPTY_MEMBER} withEmail submitLabel="Add and send invitation"
    onClose={onClose} onSubmit={create} wordsFor={localWords}
    note={<p className="m-0 text-sm text-ink-2">We email them an invitation to the Partner Hub. They choose a password and accept the partner agreement there.</p>}>
    <Field label="Kind of partner" htmlFor="member-type">
      <Select id="member-type" value={memberType} onChange={event => setMemberType(event.target.value as MemberType)}>
        <option value="master">{MEMBER_TYPE_WORDS.master}</option>
        <option value="field">{MEMBER_TYPE_WORDS.field}</option>
      </Select>
    </Field>
    {!followsMaster && <div className="flex flex-col gap-1">
      <label className="inline-flex items-center gap-2 text-sm font-medium text-ink-2">
        <input id="member-test" type="checkbox" className="size-4" aria-describedby="member-test-hint" checked={testPartner}
          onChange={event => { setTestPartner(event.target.checked); setParent('') }} />
        Test partner
      </label>
      <p id="member-test-hint" className="m-0 text-xs text-ink-3">For trying the Partner Hub out. A test partner needs one of the
        test team’s email addresses and is kept apart from real partners.</p>
    </div>}
    {memberType === 'field' && <Field label="Team" htmlFor="member-parent" hint={isQa
      ? 'A test field agent works for a test master partner, or on their own.'
      : 'A field agent works for a master partner, or on their own.'}>
      <Select id="member-parent" value={parentMemberId} onChange={event => setParent(event.target.value)}>
        <option value="">Works on their own</option>
        {teamMasters.map(master => <option key={master.id} value={master.id}>{master.fullName}</option>)}
      </Select>
    </Field>}
    <Field label="Notes for Health ID" htmlFor="member-notes" optional hint="Only Health ID staff see these.">
      <Textarea id="member-notes" rows={2} maxLength={NOTES_MAX} value={notes} onChange={event => setNotes(event.target.value)} />
    </Field>
    <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
      <legend className="mb-2 text-[13px] font-medium text-ink-2">First rate (optional)</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Service" htmlFor="member-rule-service">
          <Select id="member-rule-service" value={ruleService} onChange={event => setRuleService(event.target.value)}>
            <option value="">No rate now</option>
            {(services.data?.items ?? []).filter(service => service.status === 'active')
              .map(service => <option key={service.id} value={service.id}>{service.name}</option>)}
          </Select>
        </Field>
        {ruleService && <Field label="Rate on their own facilities (%)" htmlFor="member-rule-percent">
          <Input id="member-rule-percent" inputMode="decimal" required value={rulePercent} onChange={event => setRulePercent(event.target.value)} />
        </Field>}
      </div>
    </fieldset>
  </MemberFormDialog>
}

/** The words of a check made here before sending, or any other refusal in this console's words (never raw error text). */
function localWords(error: unknown, fallback: string): string {
  return error instanceof FormCheck ? error.message : hubProblem(error, fallback)
}

/** "12.5" → 1250 basis points; null when it is not a percentage from 0 to 100 with at most two decimals. */
export function percentToBasisPoints(text: string): number | null {
  const cleaned = text.trim().replace(/%$/, '').trim()
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(cleaned)) return null
  const value = Math.round(Number(cleaned) * 100)
  return value >= 0 && value <= 10_000 ? value : null
}

export function PartnerMemberPage({ actor }: { actor: AdminActor }) {
  const { memberId = '' } = useParams()
  const load = useCallback((signal?: AbortSignal) => partnerAdminApi.member(memberId, signal), [memberId])
  const resource = useHubResource(load, 'This partner could not be loaded.')
  // Every partner's name, for the team, its history and a master's agents (the admin list includes test accounts here,
  // so a test partner's team reads the same as any other).
  const names = useHubResource(useCallback((signal?: AbortSignal) => partnerAdminApi.members({ includeQa: true, pageSize: 200 }, signal), []),
    'The partners could not be loaded.')
  const [editing, setEditing] = useState(false)
  const [done, setDone] = useState<MemberDone | null>(null)
  const [resending, setResending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const resendKey = useWriteKey()
  const member = resource.data
  const nameOf = (id: string | null) => id === null ? null : names.data?.items.find(item => item.id === id)?.fullName ?? 'Another partner'

  async function resend(target: AdminMemberDetail) {
    if (resending) return
    setResending(true); setProblem(null)
    try {
      const answer = await partnerAdminApi.resendInvitation(target.id, { key: resendKey.key() })
      resendKey.done()
      setDone({ kind: 'resent', memberId: target.id, name: target.fullName, email: target.email, sent: answer.invitationSent })
      resource.reload()
    } catch (caught) { setProblem(hubProblem(caught, 'The invitation could not be sent again. Try again.')) }
    finally { setResending(false) }
  }

  const manage = canManage(actor)
  const agents = member?.memberType === 'master' ? (names.data?.items ?? []).filter(item => item.parentMemberId === member.id) : []
  return <Page eyebrow="Partners" title={member?.fullName ?? 'Partner'} description={member ? MEMBER_TYPE_WORDS[member.memberType] : 'A master partner or field agent.'}
    back={{ to: '/admin/partners/members', label: 'Back to partners' }}
    action={member && manage ? <>
      {member.invitationStatus !== 'accepted' && !member.accountLinked
        ? <Button icon={Send} loading={resending} disabled={resending} onClick={() => void resend(member)}>Resend invitation</Button> : null}
      <Button variant="primary" icon={Pencil} onClick={() => setEditing(true)}>Edit details</Button>
    </> : undefined}>
    <Problem text={problem} />
    <HubView resource={resource}>{value => <>
      <Card className="p-4 sm:p-5">
        <DescriptionList items={[
          ['Email', value.email], ['Phone number', value.phone],
          ['Where', [value.address, value.city, value.state].filter(Boolean).join(', ') || 'Not given'],
          value.memberType === 'field' && ['Team', value.parentMemberId
            ? <Link to={`/admin/partners/members/${encodeURIComponent(value.parentMemberId)}`}>{nameOf(value.parentMemberId)}</Link>
            : 'Works on their own'],
          ['Joined', day(value.joinedOn)], ['Added', moment(value.createdAt)],
          ['Access', value.status === 'active' ? 'Active' : 'Not active'],
          ['Invitation', INVITATION_WORDS[value.invitationStatus]],
          ['Agreement', value.agreementAccepted ? 'Accepted' : 'Not accepted yet'],
          value.isQa && ['Account', 'Test account'],
          value.notes ? ['Notes for Health ID', value.notes] : null,
        ]} />
      </Card>
      <section aria-labelledby="partner-member-money" className="flex flex-col gap-3">
        <h2 id="partner-member-money" className="m-0 text-title-3 text-ink">Earnings</h2>
        <DescriptionList items={[
          ['Facilities', `${value.facilities} registered, ${value.onboarded} onboarded`],
          ['Earned', money(value.finance.earnedKobo)], ['Paid', money(value.finance.paidKobo)], ['Still to pay', money(value.finance.outstandingKobo)],
        ]} />
        <p className="m-0 text-sm"><Link to={`/admin/partners/commissions?member=${encodeURIComponent(value.id)}`}>See their commissions</Link>
          {' · '}<Link to={`/admin/partners/payments?member=${encodeURIComponent(value.id)}`}>See their payments</Link>
          {' · '}<Link to={`/admin/partners/facilities?member=${encodeURIComponent(value.id)}`}>See their facilities</Link></p>
      </section>
      {value.memberType === 'master' && <section aria-labelledby="partner-member-agents" className="flex flex-col gap-3">
        <h2 id="partner-member-agents" className="m-0 text-title-3 text-ink">Field agents in this team</h2>
        {agents.length === 0 ? <p className="m-0 text-sm text-ink-3">No field agent works for this master partner.</p>
          : <ul className="m-0 flex flex-col gap-1 pl-5 text-sm">{agents.map(agent =>
            <li key={agent.id}><Link to={`/admin/partners/members/${encodeURIComponent(agent.id)}`}>{agent.fullName}</Link>
              {agent.status === 'active' ? '' : ' (not active)'}</li>)}</ul>}
      </section>}
      {value.memberType === 'field' && value.parentHistory.length > 0 && <section aria-labelledby="partner-member-history" className="flex flex-col gap-3">
        <h2 id="partner-member-history" className="m-0 text-title-3 text-ink">Team history</h2>
        <ul className="m-0 flex flex-col gap-1 pl-5 text-sm">{value.parentHistory.map(row =>
          <li key={`${row.validFrom}-${row.parentMemberId ?? 'own'}`}>From {day(row.validFrom)}: {row.parentMemberId ? nameOf(row.parentMemberId) : 'on their own'}</li>)}</ul>
      </section>}
      <section aria-labelledby="partner-member-acceptances" className="flex flex-col gap-3">
        <h2 id="partner-member-acceptances" className="m-0 text-title-3 text-ink">Agreements accepted</h2>
        {value.acceptances.length === 0 ? <p className="m-0 text-sm text-ink-3">No agreement accepted yet.</p>
          : <ul className="m-0 flex flex-col gap-1 pl-5 text-sm">{value.acceptances.map(row =>
            <li key={row.version}>Version {row.version}, accepted {moment(row.acceptedAt)}</li>)}</ul>}
      </section>
      <RulesPanel actor={actor} memberId={value.id} memberType={value.memberType} />
      {editing && <EditMemberDialog member={value} onClose={() => setEditing(false)}
        onSaved={name => { setEditing(false); setDone({ kind: 'saved', name }); resource.reload(); names.reload() }} />}
    </>}</HubView>
    <MemberSuccess done={done} onClose={() => setDone(null)} onResent={next => { setDone(next); resource.reload() }} />
  </Page>
}

/**
 * Edit a partner (function 34; If-Match its version): details, the email only until they have an account, notes,
 * a field agent's team, and access. Turning a master partner's access off says what happens to its field agents.
 */
function EditMemberDialog({ member, onClose, onSaved }: { member: AdminMemberDetail; onClose: () => void; onSaved: (name: string) => void }) {
  const masters = useMasters(member.memberType !== 'field' && member.status !== 'active')
  const writeKey = useWriteKey()
  const [notes, setNotes] = useState(member.notes)
  const [parent, setParent] = useState(member.parentMemberId ?? '')
  const [status, setStatus] = useState(member.status)
  const [disposition, setDisposition] = useState<'independent' | 'reassign'>('reassign')
  const [newMaster, setNewMaster] = useState('')
  const closingMaster = member.memberType === 'master' && member.status === 'active' && status === 'inactive'
  // Only masters on this partner's side: a test partner's team is a test master partner, a real one's a real one.
  const sideMasters = onSide(masters.data, member.isQa)
  const otherMasters = sideMasters.filter(master => master.id !== member.id)

  async function save(values: MemberValues) {
    let agentDisposition: AgentDisposition | undefined
    if (closingMaster) {
      if (disposition === 'reassign' && !newMaster) throw new FormCheck('Choose the master partner their field agents move to, or let them work on their own.')
      agentDisposition = disposition === 'reassign' ? { action: 'reassign', masterId: newMaster } : { action: 'independent' }
    }
    const changes: MemberUpdate = {}
    const set = <K extends keyof MemberUpdate>(key: K, next: MemberUpdate[K], before: unknown) => { if (next !== before) changes[key] = next }
    set('fullName', values.fullName, member.fullName)
    if (!member.accountLinked) set('email', values.email, member.email)
    set('phone', values.phone, member.phone); set('state', values.state, member.state); set('city', values.city, member.city)
    set('address', values.address, member.address); set('notes', notes.trim(), member.notes)
    if (member.memberType === 'field') set('parentMemberId', parent || null, member.parentMemberId)
    set('status', status, member.status)
    if (agentDisposition) changes.agentDisposition = agentDisposition
    // Nothing changed: nothing is sent, and no "Changes saved" dialog says otherwise.
    if (Object.keys(changes).length === 0) { onClose(); return }
    await partnerAdminApi.updateMember(member.id, changes, { key: writeKey.key(), version: member.rowVersion })
    writeKey.done()
    onSaved(values.fullName)
  }

  return <MemberFormDialog open title={`Edit ${member.fullName}`} withEmail={!member.accountLinked} submitLabel="Save changes"
    initial={{ fullName: member.fullName, email: member.email, phone: member.phone, state: member.state, city: member.city, address: member.address }}
    onClose={onClose} onSubmit={save} wordsFor={localWords}
    note={member.accountLinked ? <p className="m-0 text-sm text-ink-2">{member.fullName} has an account, so their email is changed from their own sign-in, not here.</p> : undefined}>
    {member.memberType === 'field' && <Field label="Team" htmlFor="member-edit-parent"
      hint="Commissions on facilities from before a move stay with the earlier master partner.">
      <Select id="member-edit-parent" value={parent} onChange={event => setParent(event.target.value)}>
        <option value="">Works on their own</option>
        {member.parentMemberId && !sideMasters.some(master => master.id === member.parentMemberId)
          ? <option value={member.parentMemberId}>Their current master partner (not active)</option> : null}
        {sideMasters.map(master => <option key={master.id} value={master.id}>{master.fullName}</option>)}
      </Select>
    </Field>}
    <Field label="Access" htmlFor="member-edit-status" hint="A partner without access can’t sign in to the Partner Hub. Nothing they did is removed.">
      <Select id="member-edit-status" value={status} onChange={event => setStatus(event.target.value as typeof status)}>
        <option value="active">Active</option>
        <option value="inactive">Not active</option>
      </Select>
    </Field>
    {closingMaster && <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 text-[13px] font-medium text-ink-2">Their field agents</legend>
      <label className="inline-flex items-center gap-2 text-sm"><input type="radio" name="member-disposition" checked={disposition === 'reassign'}
        onChange={() => setDisposition('reassign')} /> Move them to another master partner</label>
      {disposition === 'reassign' && <Field label="New master partner" htmlFor="member-edit-new-master">
        <Select id="member-edit-new-master" value={newMaster} onChange={event => setNewMaster(event.target.value)}>
          <option value="">Choose a master partner</option>
          {otherMasters.map(master => <option key={master.id} value={master.id}>{master.fullName}</option>)}
        </Select>
      </Field>}
      <label className="inline-flex items-center gap-2 text-sm"><input type="radio" name="member-disposition" checked={disposition === 'independent'}
        onChange={() => setDisposition('independent')} /> Let them work on their own</label>
    </fieldset>}
    <Field label="Notes for Health ID" htmlFor="member-edit-notes" optional hint="Only Health ID staff see these.">
      <Textarea id="member-edit-notes" rows={2} maxLength={NOTES_MAX} value={notes} onChange={event => setNotes(event.target.value)} />
    </Field>
  </MemberFormDialog>
}

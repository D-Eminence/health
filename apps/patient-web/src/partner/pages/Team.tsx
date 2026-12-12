import { useCallback, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Search, UserPlus } from 'lucide-react'
import { useDocumentTitle } from '../../authSteps'
import { Alert, Badge, Button, Card, EmptyState, Input, Select } from '../../kasuwa/ui'
import { LoadingRows, SuccessModal } from '../../kasuwa/parts'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { EMPTY_MEMBER, MemberFormDialog } from '../MemberForm'
import { usePartner } from '../session'
import { Cell, DataTable, money, Pager, PartnerPage, usePartnerRead, useWriteKey } from '../ui'
import { INVITATION_WORDS, partnerProblem } from '../words'
import { NotFoundPage } from './NotFound'

/** What a master just did for an agent, said in a dialog once it is done (the Partner Hub's defect 13). */
export type TeamDone =
  | { readonly kind: 'added'; readonly name: string; readonly email: string; readonly memberId: string; readonly sent: boolean }
  | { readonly kind: 'saved'; readonly name: string }
  | { readonly kind: 'resent'; readonly name: string; readonly email: string; readonly sent: boolean }

/**
 * The dialog after adding an agent, saving an agent's details or resending an invitation. When the invitation email
 * could not be sent (`invitationSent: false`), it says so and offers Resend invitation in place.
 */
export function TeamSuccess({ done, onClose, onResent }: {
  done: TeamDone | null; onClose: () => void; onResent: (next: TeamDone) => void
}) {
  const writeKey = useWriteKey()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (!done) return null
  const unsent = (done.kind === 'added' || done.kind === 'resent') && !done.sent
  const memberId = done.kind === 'added' ? done.memberId : null

  async function resend() {
    if (!memberId || busy || done?.kind !== 'added') return
    setBusy(true); setProblem(null)
    try {
      const answer = await partnerApi.resendInvitation(memberId, writeKey.key())
      writeKey.done()
      onResent({ kind: 'resent', name: done.name, email: done.email, sent: answer.invitationSent })
    } catch (caught) { setProblem(partnerProblem(caught, 'We couldn’t resend the invitation. Try again.')) }
    finally { setBusy(false) }
  }

  const title = done.kind === 'added' ? 'Agent added' : done.kind === 'saved' ? 'Changes saved'
    : done.sent ? 'Invitation sent' : 'Invitation not sent'
  return <SuccessModal open title={title} onClose={() => { setProblem(null); onClose() }}
    action={unsent && memberId ? <Button loading={busy} disabled={busy} onClick={() => void resend()}>Resend invitation</Button> : undefined}>
    {done.kind === 'added' && done.sent && <p>We sent an invitation to {done.email}. {done.name} can sign in once they accept it.</p>}
    {done.kind === 'added' && !done.sent && <p>{done.name} is added, but the invitation email could not be sent. Use Resend invitation to try again.</p>}
    {done.kind === 'saved' && <p>{done.name}’s details are saved.</p>}
    {done.kind === 'resent' && done.sent && <p>We sent a new invitation to {done.email}. The earlier one no longer works.</p>}
    {done.kind === 'resent' && !done.sent && <p>The invitation email to {done.email} could not be sent. Try again later from {done.name}’s page.</p>}
    {problem && <Alert intent="error" size="sm">{problem}</Alert>}
  </SuccessModal>
}

/**
 * A master's team (contract section 9, functions 12 and 14): the direct field agents, with how far each has got
 * (invitation and agreement) and what they have done; Add agent sends an invitation. Field agents have no team.
 */
export function TeamPage() {
  useDocumentTitle(`Team · ${PARTNER_PRODUCT_NAME}`)
  const { me, can } = usePartner()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [adding, setAdding] = useState(false)
  const [done, setDone] = useState<TeamDone | null>(null)
  const writeKey = useWriteKey()
  const load = useCallback(() => partnerApi.members({ page, pageSize: 50, q, status }), [page, q, status])
  const members = usePartnerRead(load, 'your team')
  if (!can('partner.team.read')) return <NotFoundPage />
  const agents = members.data?.items.filter(member => member.id !== me.member.id) ?? []

  const find = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); setPage(1); setQ(search.trim()) }

  return <PartnerPage title="Team" description="Your field agents, their invitations and what they have done."
    actions={can('partner.team.invite') ? <Button variant="primary" icon={UserPlus} onClick={() => { writeKey.done(); setAdding(true) }}>Add agent</Button> : undefined}>
    <form className="flex flex-wrap items-end gap-2" onSubmit={find} role="search">
      <label className="sr-only" htmlFor="team-search">Search your team</label>
      <Input id="team-search" icon={Search} className="min-w-[12rem] flex-1" placeholder="Name, email or phone" value={search}
        onChange={event => setSearch(event.target.value)} />
      <label className="sr-only" htmlFor="team-status">Access</label>
      <Select id="team-status" value={status} onChange={event => { setPage(1); setStatus(event.target.value) }}>
        <option value="">Everyone</option><option value="active">Active</option><option value="inactive">Not active</option>
      </Select>
      <Button type="submit">Search</Button>
    </form>
    {members.loading && !members.data ? <LoadingRows label="Loading your team" />
      : members.error ? <Alert intent="error" title="Couldn’t load your team" action={<Button size="sm" onClick={members.reload}>Try again</Button>}>{members.error}</Alert>
        : agents.length === 0 ? <Card><EmptyState title={q || status ? 'No one matches' : 'No agents yet'}
          description={q || status ? 'Try another search.' : 'Add a field agent to send them an invitation.'} /></Card>
          : <DataTable label="Your team" headings={['Name', 'Contact', 'Where', 'Facilities', 'Earned', 'Progress']}>
            {agents.map(agent => <tr key={agent.id}>
              <Cell><Link to={`/team/${encodeURIComponent(agent.id)}`} className="font-medium text-ink">{agent.fullName}</Link>
                {agent.status === 'inactive' && <div className="mt-1"><Badge size="sm" tone="neutral">Not active</Badge></div>}</Cell>
              <Cell><div>{agent.email}</div><div className="text-ink-3">{agent.phone}</div></Cell>
              <Cell>{[agent.city, agent.state].filter(Boolean).join(', ')}</Cell>
              <Cell>{agent.facilities} registered<div className="text-ink-3">{agent.onboarded} onboarded</div></Cell>
              <Cell>{money(agent.earnedKobo)}</Cell>
              <Cell><div>{INVITATION_WORDS[agent.invitationStatus]}</div>
                <div className="text-ink-3">{agent.agreementAccepted ? 'Agreement accepted' : 'Agreement not accepted yet'}</div></Cell>
            </tr>)}
          </DataTable>}
    {members.data && <Pager page={members.data.page} pageSize={members.data.pageSize} total={members.data.total} onPage={setPage} />}
    {adding && <MemberFormDialog open title="Add a field agent" initial={EMPTY_MEMBER} withEmail submitLabel="Add and invite"
      note={<p className="m-0 text-sm text-ink-2">We email them an invitation to set up their account.</p>}
      onClose={() => setAdding(false)}
      onSubmit={async values => {
        const answer = await partnerApi.inviteAgent(values, writeKey.key())
        writeKey.done()
        setAdding(false)
        setDone({ kind: 'added', name: values.fullName, email: values.email, memberId: answer.id, sent: answer.invitationSent })
        members.reload()
      }} />}
    <TeamSuccess done={done} onClose={() => setDone(null)} onResent={setDone} />
  </PartnerPage>
}

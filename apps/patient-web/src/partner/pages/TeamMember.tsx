import { useCallback, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Pencil, Send } from 'lucide-react'
import { useDocumentTitle } from '../../authSteps'
import { Alert, Button, Card, DescriptionList } from '../../kasuwa/ui'
import { LoadingRows } from '../../kasuwa/parts'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { MemberFormDialog } from '../MemberForm'
import { usePartner } from '../session'
import { day, money, PartnerPage, usePartnerRead, useWriteKey } from '../ui'
import { INVITATION_WORDS, partnerProblem } from '../words'
import { NotFoundPage } from './NotFound'
import { TeamSuccess, type TeamDone } from './Team'

/**
 * One of a master's agents (contract section 9, functions 13, 15 and 16): their details, invitation and agreement,
 * what they have registered; Edit details (If-Match the row's version) and Resend invitation, each confirmed in a
 * dialog once done (defect 13). An agent who has joined has no invitation to resend (409 `ALREADY_ACCEPTED`).
 */
export function TeamMemberPage() {
  const { memberId = '' } = useParams()
  const { me, can } = usePartner()
  const load = useCallback(() => partnerApi.member(memberId), [memberId])
  const member = usePartnerRead(load, 'this agent')
  const [editing, setEditing] = useState(false)
  const [done, setDone] = useState<TeamDone | null>(null)
  const [resending, setResending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const editKey = useWriteKey()
  const resendKey = useWriteKey()
  useDocumentTitle(`${member.data?.fullName ?? 'Agent'} · ${PARTNER_PRODUCT_NAME}`)
  if (!can('partner.team.read') || memberId === me.member.id) return <NotFoundPage />

  const agent = member.data
  async function resend() {
    if (!agent || resending) return
    setResending(true); setProblem(null)
    try {
      const answer = await partnerApi.resendInvitation(agent.id, resendKey.key())
      resendKey.done()
      setDone({ kind: 'resent', name: agent.fullName, email: agent.email, sent: answer.invitationSent })
      member.reload()
    } catch (caught) { setProblem(partnerProblem(caught, 'We couldn’t resend the invitation. Try again.')) }
    finally { setResending(false) }
  }

  const back = { to: '/team', label: 'Back to team' }
  if (member.loading && !agent) return <PartnerPage title="Agent" back={back}><LoadingRows label="Loading this agent" /></PartnerPage>
  if (!agent) {
    return <PartnerPage title="Agent" back={back}>
      <Alert intent="error" title="Couldn’t load this agent" action={<Button size="sm" onClick={member.reload}>Try again</Button>}>{member.error}</Alert>
    </PartnerPage>
  }
  const canResend = can('partner.team.invite') && agent.invitationStatus !== 'accepted'
  return <PartnerPage title={agent.fullName} back={back}
    actions={<>
      {canResend && <Button icon={Send} loading={resending} disabled={resending} onClick={() => void resend()}>Resend invitation</Button>}
      {can('partner.team.write') && <Button variant="primary" icon={Pencil} onClick={() => { editKey.done(); setEditing(true) }}>Edit details</Button>}
    </>}>
    {problem && <Alert intent="error" size="sm">{problem}</Alert>}
    <Card>
      <DescriptionList items={[
        ['Email', agent.email], ['Phone number', agent.phone],
        ['Where', [agent.address, agent.city, agent.state].filter(Boolean).join(', ') || 'Not given'],
        ['Joined', day(agent.joinedOn)],
        ['Access', agent.status === 'active' ? 'Active' : 'Not active'],
        ['Invitation', INVITATION_WORDS[agent.invitationStatus]],
        ['Agreement', agent.agreementAccepted ? 'Accepted' : 'Not accepted yet'],
        ['Facilities registered', String(agent.facilities)], ['Facilities onboarded', String(agent.onboarded)],
        ['Earned', money(agent.earnedKobo)],
      ]} />
    </Card>
    {editing && <MemberFormDialog open title="Edit agent details" withEmail={false} submitLabel="Save changes"
      initial={{ fullName: agent.fullName, email: agent.email, phone: agent.phone, state: agent.state, city: agent.city, address: agent.address }}
      onClose={() => setEditing(false)}
      onSubmit={async values => {
        await partnerApi.updateMember(agent.id, { fullName: values.fullName, phone: values.phone, state: values.state, city: values.city,
          address: values.address }, { key: editKey.key(), version: agent.rowVersion })
        editKey.done()
        setEditing(false)
        setDone({ kind: 'saved', name: values.fullName })
        member.reload()
      }} />}
    <TeamSuccess done={done} onClose={() => setDone(null)} onResent={setDone} />
  </PartnerPage>
}

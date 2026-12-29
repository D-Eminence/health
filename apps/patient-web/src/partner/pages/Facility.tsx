import { useCallback, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Pencil } from 'lucide-react'
import { useDocumentTitle } from '../../authSteps'
import { Badge, Button, Card, CardHeader, DescriptionList, Timeline } from '../../kasuwa/ui'
import { SuccessModal } from '../../kasuwa/parts'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { LeadFormDialog } from '../LeadForm'
import { usePartner } from '../session'
import type { LeadInput } from '../types'
import { Cell, DataTable, day, moment, money, PartnerPage, ReadState, usePartnerRead, useWriteKey } from '../ui'
import { EARNING_KIND_WORDS, eventWords, ONBOARDING_WORDS, PAYMENT_STATUS_WORDS, rateWords } from '../words'

/**
 * One facility (contract section 9, functions 18 and 20): its details, how its progress changed, the partner's own
 * commissions on it and the team's activity on it; Edit (If-Match the row's version), confirmed in a dialog once
 * saved. Whose facility it is cannot change here.
 */
export function FacilityPage() {
  const { leadId = '' } = useParams()
  const { me, can } = usePartner()
  const load = useCallback(() => partnerApi.lead(leadId), [leadId])
  const lead = usePartnerRead(load, 'this facility')
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const writeKey = useWriteKey()
  useDocumentTitle(`${lead.data?.name ?? 'Facility'} · ${PARTNER_PRODUCT_NAME}`)
  const back = { to: '/facilities', label: 'Back to facilities' }
  const facility = lead.data

  return <PartnerPage title={facility?.name ?? 'Facility'} back={back}
    actions={facility && can('partner.lead.write') ? <Button variant="primary" icon={Pencil} onClick={() => { writeKey.done(); setEditing(true) }}>Edit</Button> : undefined}>
    <ReadState read={lead} what="this facility">{data => <>
      <Card>
        <DescriptionList items={[
          ['Kind of facility', data.categoryName],
          ['Progress', <Badge key="progress" size="sm" tone={data.onboardingStatus === 'onboarded' ? 'success' : 'info'}>{ONBOARDING_WORDS[data.onboardingStatus]}</Badge>],
          ['Contact person', data.contactPerson], ['Contact phone', data.contactPhone],
          ['Contact email', data.contactEmail ?? 'Not given'],
          ['Where', [data.address, data.city, data.state].filter(Boolean).join(', ') || 'Not given'],
          ['Registered by', data.memberId === me.member.id ? 'You' : data.memberName],
          ['Registered', day(data.registeredOn)],
          ['Health ID account', data.linkedToCustomer ? 'Linked by Health ID' : 'Not linked yet'],
          data.notes ? ['Notes', data.notes] : null,
        ]} />
      </Card>
      <Card>
        <CardHeader title="Progress" />
        <Timeline empty="No changes yet." items={data.statusHistory.map((change, index) => ({
          id: String(index),
          text: change.fromStatus ? `${ONBOARDING_WORDS[change.fromStatus]} to ${ONBOARDING_WORDS[change.toStatus]}` : ONBOARDING_WORDS[change.toStatus],
          when: moment(change.changedAt),
        }))} />
      </Card>
      {data.commissions.length > 0 && <section className="flex flex-col gap-3" aria-labelledby="facility-commissions">
        <h2 id="facility-commissions" className="m-0 text-title-3 text-ink">Your commissions</h2>
        <DataTable label="Your commissions" headings={['Date', 'Service', 'Kind', 'Rate', 'Earned', 'Status']}>
          {data.commissions.map(row => <tr key={row.commissionId}>
            <Cell>{day(row.transactionDate)}</Cell><Cell>{row.serviceName}</Cell><Cell>{EARNING_KIND_WORDS[row.earningKind]}</Cell>
            <Cell>{rateWords(row.rate)}</Cell><Cell>{money(row.earnedKobo)}</Cell><Cell>{PAYMENT_STATUS_WORDS[row.paymentStatus]}</Cell>
          </tr>)}
        </DataTable>
      </section>}
      <Card>
        <CardHeader title="Activity" />
        <Timeline empty="Nothing yet." items={data.activity.map(event => ({ id: event.id, who: event.actorLabel, text: eventWords(event), when: moment(event.createdAt) }))} />
      </Card>
    </>}</ReadState>
    {editing && facility && <LeadFormDialog title="Edit facility" submitLabel="Save changes" agentsOf={false} selfId={me.member.id}
      initial={{ name: facility.name, categoryId: facility.categoryId, contactPerson: facility.contactPerson, contactEmail: facility.contactEmail ?? '',
        contactPhone: facility.contactPhone, state: facility.state, city: facility.city, address: facility.address,
        onboardingStatus: facility.onboardingStatus, registeredOn: facility.registeredOn, notes: facility.notes, serviceIds: facility.serviceIds }}
      onClose={() => setEditing(false)}
      onSubmit={async values => {
        // Whose facility it is cannot change here (the route takes no memberId).
        const changes: Partial<LeadInput> = { ...values }
        delete changes.memberId
        await partnerApi.updateLead(facility.id, changes, { key: writeKey.key(), version: facility.rowVersion })
        writeKey.done()
        setEditing(false)
        setSaved(values.name)
        lead.reload()
      }} />}
    <SuccessModal open={saved !== null} title="Changes saved" onClose={() => setSaved(null)}>
      <p>{saved}’s details are saved.</p>
    </SuccessModal>
  </PartnerPage>
}

import { useCallback, useState } from 'react'
import { Pencil } from 'lucide-react'
import { useDocumentTitle } from '../../authSteps'
import { Button, Card, CardHeader, DescriptionList } from '../../kasuwa/ui'
import { SuccessModal } from '../../kasuwa/parts'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { MemberFormDialog } from '../MemberForm'
import { usePartner } from '../session'
import { day, money, PartnerPage, ReadState, usePartnerRead, useWriteKey } from '../ui'
import { MEMBER_TYPE_WORDS } from '../words'

/**
 * The partner's own details (contract section 9, functions 13 and 15): who they are, whose team they are in (a field
 * agent sees the master's name: the original hub's defect 9), what they have earned and been paid; Edit details
 * (If-Match the member's version), confirmed in a dialog once saved. The email is the sign-in's and is not changed here.
 */
export function ProfilePage() {
  useDocumentTitle(`Profile · ${PARTNER_PRODUCT_NAME}`)
  const { me, can, reload } = usePartner()
  const load = useCallback(() => partnerApi.member(me.member.id), [me.member.id])
  const member = usePartnerRead(load, 'your details')
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(false)
  const writeKey = useWriteKey()
  const self = member.data

  return <PartnerPage title="Profile"
    actions={self && can('partner.self.write') ? <Button variant="primary" icon={Pencil} onClick={() => { writeKey.done(); setEditing(true) }}>Edit details</Button> : undefined}>
    <ReadState read={member} what="your details">{data => <>
      <Card>
        <DescriptionList items={[
          ['Name', data.fullName], ['Email', data.email], ['Phone number', data.phone],
          ['Where', [data.address, data.city, data.state].filter(Boolean).join(', ') || 'Not given'],
          ['Role', MEMBER_TYPE_WORDS[data.memberType]],
          me.reportingMaster ? ['Your master partner', me.reportingMaster.name] : null,
          ['Joined', day(data.joinedOn)],
          ['Agreement', me.agreement.acceptedVersion ? `Version ${me.agreement.acceptedVersion} accepted` : 'Not accepted yet'],
        ]} />
      </Card>
      {data.finance && <Card>
        <CardHeader title="Your money" />
        <div className="px-5 pb-5"><DescriptionList items={[
          ['Earned', money(data.finance.earnedKobo)], ['Paid to you', money(data.finance.paidKobo)],
          ['Still to be paid', money(data.finance.outstandingKobo)],
        ]} /></div>
      </Card>}
    </>}</ReadState>
    {editing && self && <MemberFormDialog open title="Edit your details" withEmail={false} submitLabel="Save changes"
      initial={{ fullName: self.fullName, email: self.email, phone: self.phone, state: self.state, city: self.city, address: self.address }}
      onClose={() => setEditing(false)}
      onSubmit={async values => {
        await partnerApi.updateMember(self.id, { fullName: values.fullName, phone: values.phone, state: values.state, city: values.city,
          address: values.address }, { key: writeKey.key(), version: self.rowVersion })
        writeKey.done()
        setEditing(false)
        setSaved(true)
        member.reload()
      }} />}
    <SuccessModal open={saved} title="Changes saved" onClose={() => { setSaved(false); void reload() }}>
      <p>Your details are saved.</p>
    </SuccessModal>
  </PartnerPage>
}

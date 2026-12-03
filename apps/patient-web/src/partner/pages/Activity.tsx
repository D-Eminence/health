import { useCallback, useState } from 'react'
import { useDocumentTitle } from '../../authSteps'
import { Card, Timeline } from '../../kasuwa/ui'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { moment, Pager, PartnerPage, ReadState, usePartnerRead } from '../ui'
import { eventWords } from '../words'

/** What happened in the partner's part of the hub (contract section 9, function 28), newest first. */
export function ActivityPage() {
  useDocumentTitle(`Activity · ${PARTNER_PRODUCT_NAME}`)
  const [page, setPage] = useState(1)
  const load = useCallback(() => partnerApi.activity({ page, pageSize: 25 }), [page])
  const activity = usePartnerRead(load, 'your activity')
  return <PartnerPage title="Activity" description="Facilities registered, invitations, payments and other changes, newest first.">
    <ReadState read={activity} what="your activity">{data => <>
      <Card><Timeline empty="Nothing yet. Registered facilities and payments show here."
        items={data.items.map(event => ({ id: event.id, who: event.actorLabel, text: eventWords(event), when: moment(event.createdAt) }))} /></Card>
      <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
    </>}</ReadState>
  </PartnerPage>
}

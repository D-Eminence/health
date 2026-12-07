import { useCallback, useState } from 'react'
import { useDocumentTitle } from '../../authSteps'
import { Card, EmptyState } from '../../kasuwa/ui'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import { Cell, DataTable, DateRange, day, money, Pager, PartnerPage, ReadState, usePartnerRead } from '../ui'
import { facilityName } from '../words'

const PAGE_SIZE = 25

/**
 * What the partner's facilities paid Health ID for its services (contract section 9, function 24), as Health ID
 * recorded it: the transactions commissions are worked out from. A sale at a facility whose field agent has since moved
 * to another network stays listed, with its amount, shown as moved, without the facility's name.
 */
export function TransactionsPage() {
  useDocumentTitle(`Facility transactions · ${PARTNER_PRODUCT_NAME}`)
  const [page, setPage] = useState(1)
  const [range, setRange] = useState({ from: '', to: '' })
  const load = useCallback(() => partnerApi.transactions({ page, pageSize: PAGE_SIZE, ...range }), [page, range])
  const transactions = usePartnerRead(load, 'facility transactions')

  return <PartnerPage title="Facility transactions" description="What your facilities paid for Health ID services, as Health ID recorded it.">
    <DateRange id="transactions" from={range.from} to={range.to} onChange={next => { setPage(1); setRange(next) }} />
    <ReadState read={transactions} what="facility transactions">{data => data.items.length === 0
      ? <Card><EmptyState title="No transactions yet" description="Transactions show here once your facilities use Health ID services." /></Card>
      : <>
        <DataTable label="Facility transactions" headings={['Date', 'Facility', 'Service', 'Description', 'Amount']}>
          {data.items.map(row => <tr key={row.id}>
            <Cell>{day(row.transactionDate)}</Cell><Cell>{facilityName(row.leadName)}</Cell><Cell>{row.serviceName}</Cell>
            <Cell>{row.description || 'Not given'}</Cell><Cell>{money(row.amountKobo)}</Cell>
          </tr>)}
        </DataTable>
        <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </>}</ReadState>
  </PartnerPage>
}

import { useCallback, useState } from 'react'
import { useDocumentTitle } from '../../authSteps'
import { Card, EmptyState, Field, Select } from '../../kasuwa/ui'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import type { PaymentStatus } from '../types'
import { Cell, DataTable, DateRange, day, money, Pager, PartnerPage, ReadState, usePartnerRead } from '../ui'
import { EARNING_KIND_WORDS, facilityName, PAYMENT_STATUS_WORDS, rateWords } from '../words'

const PAGE_SIZE = 25

/**
 * The partner's own commissions (contract section 9, function 23): each one from a facility's transaction, from the
 * partner's own facility or the team's, its rate, what it earned after any adjustment, what is paid and what is still
 * to be paid. Others' commissions are never shown here. A facility whose field agent moved to another network keeps
 * its commissions here, shown as moved, without its name.
 */
export function EarningsPage() {
  useDocumentTitle(`Earnings · ${PARTNER_PRODUCT_NAME}`)
  const [page, setPage] = useState(1)
  const [kind, setKind] = useState<'' | 'direct' | 'override'>('')
  const [status, setStatus] = useState<PaymentStatus | ''>('')
  const [range, setRange] = useState({ from: '', to: '' })
  const load = useCallback(() => partnerApi.earnings({ page, pageSize: PAGE_SIZE, earningKind: kind, paymentStatus: status, ...range }),
    [page, kind, status, range])
  const earnings = usePartnerRead(load, 'your earnings')
  const filtered = Boolean(kind || status || range.from || range.to)

  return <PartnerPage title="Earnings" description="Your commissions, what has been paid and what is still to be paid.">
    <div className="flex flex-wrap items-end gap-2">
      <Field label="Whose facility" htmlFor="earnings-kind">
        <Select id="earnings-kind" value={kind} onChange={event => { setPage(1); setKind(event.target.value as typeof kind) }}>
          <option value="">All facilities</option>
          <option value="direct">{EARNING_KIND_WORDS.direct}</option>
          <option value="override">{EARNING_KIND_WORDS.override}</option>
        </Select>
      </Field>
      <Field label="Paid" htmlFor="earnings-status">
        <Select id="earnings-status" value={status} onChange={event => { setPage(1); setStatus(event.target.value as PaymentStatus | '') }}>
          <option value="">Any</option>
          {(Object.keys(PAYMENT_STATUS_WORDS) as PaymentStatus[]).map(value => <option key={value} value={value}>{PAYMENT_STATUS_WORDS[value]}</option>)}
        </Select>
      </Field>
      <DateRange id="earnings" from={range.from} to={range.to} onChange={next => { setPage(1); setRange(next) }} />
    </div>
    <ReadState read={earnings} what="your earnings">{data => data.items.length === 0
      ? <Card><EmptyState title={filtered ? 'No earnings match' : 'No earnings yet'}
        description={filtered ? 'Try other filters.' : 'Commissions show here once your facilities use Health ID services.'} /></Card>
      : <>
        <DataTable label="Your earnings" headings={['Date', 'Facility', 'Service', 'From', 'Rate', 'Earned', 'Paid', 'Still to be paid', 'Status']}>
          {data.items.map(row => <tr key={row.commissionId}>
            <Cell>{day(row.transactionDate)}</Cell><Cell>{facilityName(row.leadName)}</Cell><Cell>{row.serviceName}</Cell>
            <Cell>{EARNING_KIND_WORDS[row.earningKind]}</Cell><Cell>{rateWords(row.rate)}</Cell>
            <Cell>{money(row.earnedKobo)}{row.adjustmentsKobo !== 0 && <div className="text-ink-3">Adjusted by {money(row.adjustmentsKobo)}</div>}</Cell>
            <Cell>{money(row.allocatedKobo)}</Cell><Cell>{money(row.outstandingKobo)}</Cell>
            <Cell>{PAYMENT_STATUS_WORDS[row.paymentStatus]}</Cell>
          </tr>)}
        </DataTable>
        <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </>}</ReadState>
  </PartnerPage>
}

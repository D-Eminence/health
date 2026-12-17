import { useCallback, useState } from 'react'
import { useDocumentTitle } from '../../authSteps'
import { Badge, Button, Card, DescriptionList, EmptyState } from '../../kasuwa/ui'
import { Modal } from '../../kasuwa/interactive'
import { PARTNER_PRODUCT_NAME } from '../../productHostname'
import { partnerApi } from '../api'
import type { PaymentRow } from '../types'
import { Cell, DataTable, DateRange, day, money, Pager, PartnerPage, ReadState, usePartnerRead } from '../ui'
import { EARNING_KIND_WORDS, facilityName, methodWords } from '../words'

const PAGE_SIZE = 25

/** Which commissions one payment paid, in a dialog (the original hub's allocation details). */
function PaymentDetails({ payment, onClose }: { payment: PaymentRow; onClose: () => void }) {
  return <Modal open size="lg" title={`Payment of ${money(payment.amountKobo)}`} onClose={onClose}
    footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
    <div className="flex flex-col gap-4">
      <DescriptionList items={[
        ['Paid on', day(payment.paymentDate)], ['How', methodWords(payment.paymentMethod)],
        ['Reference', payment.reference || 'Not given'],
        payment.reversed ? ['Status', 'Reversed by Health ID'] : null,
      ]} />
      {payment.allocations.length === 0
        ? <p className="m-0 text-sm text-ink-2">This payment has not been applied to any commission.</p>
        : <DataTable label="What this payment paid" headings={['Date', 'Facility', 'Service', 'From', 'Amount']}>
          {payment.allocations.map(row => <tr key={row.commissionId}>
            <Cell>{day(row.transactionDate)}</Cell><Cell>{facilityName(row.leadName)}</Cell><Cell>{row.serviceName}</Cell>
            <Cell>{EARNING_KIND_WORDS[row.earningKind]}</Cell><Cell>{money(row.amountKobo)}</Cell>
          </tr>)}
        </DataTable>}
    </div>
  </Modal>
}

/** Payments Health ID recorded to the partner (contract section 9, functions 25 and 26), each with what it paid. */
export function PaymentsPage() {
  useDocumentTitle(`Payments · ${PARTNER_PRODUCT_NAME}`)
  const [page, setPage] = useState(1)
  const [range, setRange] = useState({ from: '', to: '' })
  const [open, setOpen] = useState<PaymentRow | null>(null)
  const load = useCallback(() => partnerApi.payments({ page, pageSize: PAGE_SIZE, ...range }), [page, range])
  const payments = usePartnerRead(load, 'your payments')

  return <PartnerPage title="Payments" description="Payments Health ID made to you, and the commissions each one paid.">
    <DateRange id="payments" from={range.from} to={range.to} onChange={next => { setPage(1); setRange(next) }} />
    <ReadState read={payments} what="your payments">{data => data.items.length === 0
      ? <Card><EmptyState title="No payments yet" description="Payments Health ID makes to you show here." /></Card>
      : <>
        <DataTable label="Your payments" headings={['Paid on', 'Amount', 'How', 'Reference', '']}>
          {data.items.map(row => <tr key={row.id}>
            <Cell>{day(row.paymentDate)}{row.reversed && <div className="mt-1"><Badge size="sm" tone="neutral">Reversed</Badge></div>}</Cell>
            <Cell>{money(row.amountKobo)}</Cell><Cell>{methodWords(row.paymentMethod)}</Cell><Cell>{row.reference || 'Not given'}</Cell>
            <Cell><Button size="sm" variant="ghost" onClick={() => setOpen(row)}>See details</Button></Cell>
          </tr>)}
        </DataTable>
        <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </>}</ReadState>
    {open && <PaymentDetails payment={open} onClose={() => setOpen(null)} />}
  </PartnerPage>
}

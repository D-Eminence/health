import { useState } from 'react'
import { Wallet } from 'lucide-react'
import { Button } from '../../../kasuwa/ui'
import { useFocusById } from '../../../staff/focus'
import type { WalkInRequest } from '../../../staff/labWalkIns'
import type { WorkItemBill } from '../commerce/api'
import { naira } from '../commerce/money'
import { usePointOfCareOpen } from '../commerce/served'
import { TakePayment } from '../commerce/TakePayment'
import { counterTakesPayment } from '../pharmacy/pocFields'
import { usePaymentSettings } from '../pharmacy/pointOfCare'
import { owed } from './walkInRequest'

/** What is still to pay, or to give back, on the request. It never holds the result. */
export function Owing({ facilityId, request, permissions, onPaid }: { readonly facilityId: string; readonly request: WalkInRequest; readonly permissions: readonly string[]; readonly onPaid: () => void }) {
  const { bill } = request
  const settings = usePaymentSettings(usePointOfCareOpen(facilityId) && permissions.includes('billing.bill.read') ? facilityId : undefined)
  const takes = counterTakesPayment(settings.status === 'ready' ? settings.data : null, permissions)
  const focus = useFocusById()
  /** The bill as it was when its payment was begun: one read meanwhile changes nothing under it. */
  const [paying, setPaying] = useState<NonNullable<WorkItemBill> | null>(null)
  const back = bill?.refundDueKobo ?? 0
  const due: NonNullable<WorkItemBill> | null = bill ? { billId: bill.id, status: bill.status, dueKobo: bill.dueKobo } : null
  const owing = due ? owed(due) : ''
  return <>
    {owing ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><p className="m-0 text-[15px] font-medium text-ink tabular">{owing}</p>
      {takes ? <Button size="sm" icon={Wallet} onClick={() => setPaying(due)}>Take payment</Button> : null}</div> : null}
    {back > 0 ? <p className="m-0 text-[15px] text-ink"><span className="font-medium tabular">Money to give back: {naira(back)}.</span> It’s given back in Payments, by somebody other than who took it.</p> : null}
    <TakePayment open={paying !== null} bill={paying} onClose={() => { setPaying(null); onPaid(); focus('lab-record-title', true) }} />
  </>
}

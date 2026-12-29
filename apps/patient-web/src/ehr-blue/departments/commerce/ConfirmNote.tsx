import type { ReactNode } from 'react'
import { Alert } from '../../../kasuwa/ui'
import { DONT_ASK_AGAIN, KEEP_THE_ITEMS, waitingForCheckKobo, WHO_CONFIRMS } from './billState'
import type { Bill } from './api'
import { naira } from './money'

/**
 * A bill with a transfer nobody has confirmed: how much waits, who confirms it, and at a counter sale to keep the items.
 * `canConfirm` tells someone who may confirm transfers how, on the page that has the button.
 */
export function WaitingNote({ bill, canConfirm = false, action }: { readonly bill: Bill; readonly canConfirm?: boolean; readonly action?: ReactNode }) {
  const waiting = waitingForCheckKobo(bill)
  if (waiting <= 0) return null
  return <Alert size="sm" intent="info" live={false} title={<><span className="tabular">{naira(waiting)}</span> is waiting for check</>} action={action}>
    {canConfirm ? 'Check the facility’s bank account, then choose Confirm transfer. The person who recorded it can’t confirm it.' : WHO_CONFIRMS}
    {bill.counter && !bill.handedOverAt ? ` ${KEEP_THE_ITEMS}` : ''}
  </Alert>
}

/** A counter sale whose payment was given back: nobody pays it again, and Cancel bill takes it off what is owed. */
export function RefundedNote({ here = false, canCancel = false, action }: {
  /** Whether Cancel bill is on this page. */
  readonly here?: boolean
  readonly canCancel?: boolean
  readonly action?: ReactNode
}) {
  return <Alert size="sm" intent="info" live={false} title="Refunded" action={action}>
    {DONT_ASK_AGAIN}{' '}
    {canCancel ? <>Choose Cancel bill{here ? '' : ' in Payments'} so that it no longer shows as owed. If the customer kept some of the items, cancel only the lines that came back.</>
      : 'An administrator or a billing officer can choose Cancel bill in Payments so that it no longer shows as owed.'}
  </Alert>
}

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

/** A bill that was cancelled: nobody pays it. */
export function CancelledNote() {
  return <Alert size="sm" intent="info" live={false} title="Nothing to pay">This bill was cancelled. Don’t take payment for it.</Alert>
}

/**
 * Behind a payment drawer closed while nobody knows if the payment was saved: the page still shows what was due before.
 * Take payment reads the bill first (unanswered.ts).
 */
export function NotKnownNote({ newSale = false }: { /** The page also starts a new sale. */ readonly newSale?: boolean }) {
  return <Alert size="sm" intent="warning" title="We don’t know yet if the last payment was saved">
    Don’t take the money again{newSale ? ' and don’t start again' : ''}. Choose Take payment: it checks the bill first.
  </Alert>
}

/** In its place once the bill was read and doesn't hold that payment, for as long as it could still land. */
export function NotThereNote() {
  return <p className="m-0 text-[0.875rem] font-medium text-warn-ink">The last payment is not on the bill yet. It may still arrive.</p>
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

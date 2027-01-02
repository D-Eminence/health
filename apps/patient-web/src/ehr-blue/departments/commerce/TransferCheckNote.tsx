import { Alert } from '../../../kasuwa/ui'
import type { FacilityStaffMember } from '../../../staff/api'
import { useLiveStaff } from '../hr/liveCredentials'
import { useDeptAccess } from '../parts/access'

/**
 * Whether a member may confirm a transfer, and refund or cancel a payment: billing.payment.confirm and
 * billing.payment.void are an administrator's and a billing officer's (hid-system 0157).
 */
const canConfirm = (member: FacilityStaffMember) =>
  member.isAdministrator || member.roles.some(role => role === 'org_admin' || role === 'admin' || role === 'billing_officer')

/**
 * Who confirms transfers here, in Payment setup. The person who records a payment can't confirm, refund or cancel it, so
 * at a facility with only one person who can, the transfers they record themselves stay "Waiting for check" for good and
 * the payments they take can't be given back. Said by name where this facility's staff can be read, else in general
 * words. A billing officer is suggested only where the staff list offers that role: a pharmacy or a lab can't have one.
 */
export function TransferCheckNote({ transfers }: { /** Whether transfers are switched on. */ readonly transfers: boolean }) {
  const { facility } = useDeptAccess()
  const staff = useLiveStaff(facility)
  const rule = 'An administrator or a billing officer confirms that each transfer arrived, never the person who recorded it.'
  const confirmers = staff.kind === 'ready' ? staff.staff.members.filter(canConfirm) : null
  const only = confirmers?.length === 1 ? confirmers[0]! : null
  if (staff.kind === 'ready' && only) {
    const officer = staff.staff.inviteOptions.roles.some(role => role.code === 'billing_officer')
    const who = only.isSelf ? 'you' : only.name
    const ownRefund = only.isSelf ? 'can’t refund or cancel a payment you took yourself' : `can’t refund or cancel a payment ${only.name} took`
    if (!transfers) {
      return <Alert intent="info" size="sm" live={false} title={`Only ${who} can refund payments here`}>
        {only.isSelf ? 'You' : 'They'} {ownRefund}.{' '}
        {officer ? 'Make another member of staff a billing officer in Staff & access, or let a cashier take payments.' : `Let a cashier take payments, so ${who} can refund them.`}
      </Alert>
    }
    return <Alert intent="warning" size="sm" live={false} title={`Only ${who} can confirm transfers here`}>
      Transfers {only.isSelf ? 'you record yourself' : `${only.name} records`} can’t be confirmed: they stay “Waiting for check”, and the items can’t be handed over.
      {' '}{officer ? 'Make another member of staff a billing officer in Staff & access, or let someone else record the transfer.'
        : `Let a cashier record transfers, so ${who} can confirm them.${only.isSelf ? ' If you work alone, switch Transfer off.' : ''}`}
      {' '}{only.isSelf ? 'You' : 'They'} also {ownRefund}.
    </Alert>
  }
  if (!transfers) return null
  return <p className="m-0 text-[0.8125rem] text-ink-2">{rule}{staff.kind === 'loading' || (confirmers && confirmers.length > 1) ? null
    : ' If only one person here can confirm, transfers they record themselves can’t be confirmed, and payments they take can’t be refunded: let someone else record them, or switch Transfer off if you work alone.'}</p>
}

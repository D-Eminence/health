import { Alert } from '../../../kasuwa/ui'
import type { FacilityStaffMember } from '../../../staff/api'
import { useLiveStaff } from '../hr/liveCredentials'
import { useDeptAccess } from '../parts/access'

/** Whether a member may confirm a transfer: billing.payment.confirm is an administrator's and a billing officer's (hid-system 0157). */
const canConfirm = (member: FacilityStaffMember) =>
  member.isAdministrator || member.roles.some(role => role === 'org_admin' || role === 'admin' || role === 'billing_officer')

/**
 * Who confirms transfers here, in Payment setup where transfers are switched on. The person who records a transfer can't
 * confirm it, so at a facility with only one person who can, the transfers they record themselves stay "Waiting for
 * check" for good. Said by name where this facility's staff can be read, else in general words.
 */
export function TransferCheckNote() {
  const { facility } = useDeptAccess()
  const staff = useLiveStaff(facility)
  const rule = 'An administrator or a billing officer confirms that each transfer arrived, never the person who recorded it.'
  if (staff.kind === 'loading') return <p className="m-0 text-[13px] text-ink-2">{rule}</p>
  const confirmers = staff.kind === 'ready' ? staff.staff.members.filter(canConfirm) : null
  const only = confirmers?.length === 1 ? confirmers[0]! : null
  if (only) {
    return <Alert intent="warning" size="sm" live={false} title={`Only ${only.isSelf ? 'you' : only.name} can confirm transfers here`}>
      Transfers {only.isSelf ? 'you record yourself' : `${only.name} records`} can’t be confirmed: they stay “Waiting for check”, and the items can’t be handed over.
      {' '}Make another member of staff a billing officer in Staff &amp; access, or let someone else record the transfer.
    </Alert>
  }
  return <p className="m-0 text-[13px] text-ink-2">{rule}{confirmers && confirmers.length > 1 ? null
    : ' If only one person here can confirm, transfers they record themselves can’t be confirmed: make a second person a billing officer.'}</p>
}

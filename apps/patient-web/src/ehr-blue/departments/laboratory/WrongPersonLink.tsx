import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { buttonClass } from '../../../kasuwa/ui'
import { WITHDRAW_PERMISSION } from '../../../staff/labWithdrawal'
import { fromHere } from '../../clinical/parts/cameFrom'
import { labCounterOpen } from '../commerce/served'
import { useDeptAccess } from '../parts/access'
import { wrongPersonHref } from './requestSearch'

/** What it takes to end a request that was made for the wrong person: who makes requests, and who may take results back (Ola, 1 Jan 2027). */
const WRONG_PERSON_PERMISSIONS = ['lab.walk-in.create', WITHDRAW_PERMISSION]
export const WRONG_PERSON = 'Wrong person'
/** For who can't. */
export const ASK_WHO_ENDS = 'Ask a colleague in the laboratory who can.'

export function useEndsForWrongPerson(): boolean {
  const { facilityId, permissions } = useDeptAccess()
  return labCounterOpen(facilityId) && WRONG_PERSON_PERMISSIONS.every(permission => permissions.includes(permission))
}

/** The page where the whole request is ended, as a button. `from`: what Back says there, where it isn't the request. Who can't do it is sent to a colleague. */
export function WrongPersonLink({ requestId, from, variant, children }: {
  readonly requestId: string; readonly from?: string; readonly variant?: 'danger'; readonly children?: ReactNode
}) {
  const { pathname, search } = useLocation()
  return useEndsForWrongPerson()
    ? <Link to={wrongPersonHref(requestId)} state={from ? fromHere(`${pathname}${search}`, from) : undefined} className={buttonClass({ size: 'sm', variant })}>{children}{WRONG_PERSON}</Link>
    : <span className="text-[0.875rem] text-ink-2">{ASK_WHO_ENDS}</span>
}

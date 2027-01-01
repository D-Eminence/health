import type { ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Alert, buttonClass } from '../../../kasuwa/ui'
import { fromHere } from '../../clinical/parts/cameFrom'
import { labCounterOpen } from '../commerce/served'
import { useDeptAccess } from '../parts/access'
import { whoseSampleHref } from './requestSearch'

/** Who may say whose sample it is: who makes the requests (Ola, 1 Jan 2027). */
export const SWAP_PERMISSION = 'lab.walk-in.create'
export const WHOSE_SAMPLE = 'Whose sample is it?'
/** For who can't. */
export const ASK_WHO_SETTLES = 'Ask a colleague in the laboratory who can.'

/** Whether it can be settled here, by whoever is signed in: only where the counter is open. */
export function useSettlesSwaps(): boolean {
  const { facilityId, permissions } = useDeptAccess()
  return labCounterOpen(facilityId) && permissions.includes(SWAP_PERMISSION)
}

/** The page where it is settled whose sample it is, as a button; `from`, where that isn't the request itself: what Back there says. Nothing for who can't settle it. */
export function WhoseSampleLink({ requestId, from, variant, size = 'sm', children }: {
  readonly requestId: string; readonly from?: string; readonly variant?: 'primary'; readonly size?: 'sm' | 'md'; readonly children?: ReactNode
}) {
  const { pathname, search } = useLocation()
  return useSettlesSwaps()
    ? <Link to={whoseSampleHref(requestId)} state={from ? fromHere(`${pathname}${search}`, from) : undefined} className={buttonClass({ size, variant })}>{WHOSE_SAMPLE}{children}</Link> : null
}

/** Goes there at once, from a test's page, where that is the next thing to do: answers false, and goes nowhere, for who can't settle it. */
export function useWhoseSample() {
  const { pathname, search } = useLocation(), navigate = useNavigate(), settles = useSettlesSwaps()
  return (requestId: string): boolean => {
    if (settles) void navigate(whoseSampleHref(requestId), { state: fromHere(`${pathname}${search}`, 'Back to the test') })
    return settles
  }
}

/** Said on each page of a request whose sample may be someone else's. */
export function MaySwapped({ requestId, from }: { readonly requestId: string; readonly from?: string }) {
  const settles = useSettlesSwaps()
  return <Alert intent="warning" live={false} title="The sample may be someone else’s" action={<WhoseSampleLink requestId={requestId} from={from} />}>
    Nothing of this request is given out until that is settled.{settles ? '' : ` ${ASK_WHO_SETTLES}`}</Alert>
}

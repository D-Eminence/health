import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Alert, buttonClass } from '../../../kasuwa/ui'
import { fromHere } from '../../clinical/parts/cameFrom'
import { useDeptAccess } from '../parts/access'
import { whoseSampleHref } from './requestSearch'

/** Who may say whose sample it is: the same who mark one as no good. */
export const SWAP_PERMISSION = 'lab.specimen.reject'
export const WHOSE_SAMPLE = 'Whose sample is it?'

/** The page where it is settled whose sample it is, as a button; `from`, where that isn't the request itself: what Back there says. Nothing for who can't settle it. */
export function WhoseSampleLink({ requestId, from }: { readonly requestId: string; readonly from?: string }) {
  const { pathname, search } = useLocation()
  const { permissions } = useDeptAccess()
  return permissions.includes(SWAP_PERMISSION)
    ? <Link to={whoseSampleHref(requestId)} state={from ? fromHere(`${pathname}${search}`, from) : undefined} className={buttonClass({ size: 'sm' })}>{WHOSE_SAMPLE}</Link> : null
}

/** Goes there at once, from a test's page, where that is the next thing to do. */
export function useWhoseSample() {
  const { pathname, search } = useLocation(), navigate = useNavigate()
  return (requestId: string) => navigate(whoseSampleHref(requestId), { state: fromHere(`${pathname}${search}`, 'Back to the test') })
}

/** Said on each page of a request whose sample may be someone else's. */
export function MaySwapped({ requestId, from }: { readonly requestId: string; readonly from?: string }) {
  return <Alert intent="warning" live={false} title="The sample may be someone else’s" action={<WhoseSampleLink requestId={requestId} from={from} />}>
    Nothing of this request is given out until that is settled.</Alert>
}

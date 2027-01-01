import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { Button } from '../../../kasuwa/ui'
import { fromHere } from '../../clinical/parts/cameFrom'
import { labCounterOpen } from '../commerce/served'
import { keepSearch, requestHref, REQUESTS_HREF } from './requestSearch'

/** A request's number, which opens the whole request; from there, Back leads here again. */
export function RequestLink({ requestId, number }: { readonly requestId: string; readonly number: string }) {
  const { pathname, search } = useLocation()
  return <Link to={requestHref(requestId)} state={fromHere(`${pathname}${search}`, 'Back to the test')} className="inline-flex min-h-6 items-center font-medium text-brand-ink underline underline-offset-2 tabular">{number}</Link>
}

/** Beside the search of a list that holds the last requests only: what was typed there, if anything, is looked for among all of them. */
export function SearchAll({ facilityId, typed }: { readonly facilityId: string; readonly typed: string }) {
  const navigate = useNavigate()
  return labCounterOpen(facilityId)
    ? <Button icon={Search} className="shrink-0" onClick={() => { if (typed.trim()) keepSearch(facilityId, typed); navigate(REQUESTS_HREF) }}>Search all requests</Button> : null
}

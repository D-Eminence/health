import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { Button } from '../../../kasuwa/ui'
import { fromHere } from '../../clinical/parts/cameFrom'
import { labCounterOpen } from '../commerce/served'
import { asRequest, keepSearch, requestHref, REQUESTS_HREF } from './requestSearch'

/** A request's number, which opens the whole request; from there, Back leads here again. */
export function RequestLink({ requestId, number }: { readonly requestId: string; readonly number: string }) {
  const { pathname, search } = useLocation()
  return <Link to={requestHref(requestId)} state={fromHere(`${pathname}${search}`, 'Back to the test')} className="inline-flex min-h-6 items-center font-medium text-brand-ink underline underline-offset-2 tabular">{number}</Link>
}

/** On a list that holds the last requests only, to the page that finds any: with what was typed in the list's own search, if anything. */
export function FindRequest({ facilityId, typed, children }: { readonly facilityId: string; readonly typed: string; readonly children: string }) {
  const navigate = useNavigate()
  return labCounterOpen(facilityId)
    ? <Button icon={Search} onClick={() => { if (asRequest(typed).trim()) keepSearch(facilityId, asRequest(typed)); navigate(REQUESTS_HREF) }}>{children}</Button> : null
}
/** The same where the list's own search finds nothing: nothing at all where there is no such page, or nothing to look for there. */
export const findAll = (facilityId: string, typed: string) => labCounterOpen(facilityId) && asRequest(typed).trim()
  ? <FindRequest facilityId={facilityId} typed={typed}>Search all requests</FindRequest> : undefined

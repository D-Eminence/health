import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { formatDate } from '@hid/ui/display'
import { ChevronRight, RotateCcw, Search } from 'lucide-react'
import { Alert, Badge, Button, Input, PageHeader } from '../../../kasuwa/ui'
import { staffApi } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import type { FoundRequest, WalkInRequest } from '../../../staff/labWalkIns'
import { focusLost } from '../../../pageFocus'
import { useDeptAccess } from '../parts/access'
import { CorrectDetails } from './CorrectDetails'
import { OneRequest } from './OneRequest'
import { keepSearch, keptSearch, requestHref, searchedFor, SEARCH_BY, SEARCH_MAX } from './requestSearch'
import { ageWords, ENDED, sexWord } from './stage'
import { walkInAnswer } from './walkInAnswer'

/** The request that is open by its address, and whether its details are being corrected. */
function opened(pathname: string): { readonly id: string | null; readonly correcting: boolean } {
  const match = /\/laboratory\/requests\/([^/]+)(\/details)?\/?$/.exec(pathname)
  return { id: match ? decodeURIComponent(match[1]!) : null, correcting: Boolean(match?.[2]) }
}

/** A search as it stands: `shown` is what was typed for it, and `next` the page that comes next. */
interface Found {
  readonly q: string; readonly shown: string
  readonly items: readonly FoundRequest[]; readonly next: number | null
  readonly busy: boolean; readonly problem: string
}

/**
 * Find a request (laboratory/requests): one made at the counter, by its number, a phone number or a name, however old. The work list
 * and Results hold the last ones only. One opens below the search (laboratory/requests/:id), which stays as it was for the way back.
 */
export function Requests() {
  const { facilityId, permissions } = useDeptAccess()
  return facilityId ? <Find key={facilityId} facilityId={facilityId} permissions={permissions} /> : null
}

function Find({ facilityId, permissions }: { readonly facilityId: string; readonly permissions: readonly string[] }) {
  const { id, correcting } = opened(useLocation().pathname)
  const focus = useFocusById()
  const [typed, setTyped] = useState(() => keptSearch(facilityId))
  const [wrong, setWrong] = useState(false)
  const [found, setFound] = useState<Found | null>(null)
  /** The last search asked for: an answer to one before it is dropped. */
  const turn = useRef(0)

  async function look(q: string, shown: string, page: number, before: readonly FoundRequest[]) {
    const mine = turn.current += 1
    setFound({ q, shown, items: before, next: page, busy: true, problem: '' })
    const came = await walkInAnswer(staffApi.findLabWalkIns(facilityId, q, page))
    if (turn.current !== mine) return
    const news = came.ok ? came.data.items.filter(item => !before.some(({ id: had }) => had === item.id)) : []
    // Those it had may say something else by now: one was opened meanwhile, and its tests cancelled.
    setFound(current => {
      const items = current?.items ?? before
      return came.ok ? { q, shown, items: [...items, ...news], next: came.data.nextPage, busy: false, problem: '' }
        : { q, shown, items, next: page, busy: false, problem: came.notAvailable ? 'Requests can’t be searched here yet.' : came.error }
    })
    // The button for older ones goes with the last of them, and where none came.
    if (page > 1) focus(came.ok ? [...news.slice(0, 1).map(item => `lab-found-${item.id}`), 'lab-find-title'] : 'lab-find-again', true)
  }
  /** The button goes with the words it stands beside. */
  function again({ q, shown, next, items }: Found) { void look(q, shown, next ?? 1, items); focus(['lab-find-more', 'lab-find-title'], true) }
  function search(text: string) {
    const q = searchedFor(text)
    setWrong(q === null)
    keepSearch(facilityId, text)
    if (q === null) { document.getElementById('lab-find')?.focus(); return }
    void look(q, text.trim(), 1, [])
  }
  // What was typed on the page they come from is looked for at once, and what was searched for here last is found again.
  const arrive = useRef(search)
  useEffect(() => {
    const text = keptSearch(facilityId)
    if (text) arrive.current(text)
  }, [facilityId])

  const last = useRef({ id, correcting })
  useLayoutEffect(() => {
    const was = last.current
    last.current = { id, correcting }
    // Lost with the page they leave: the frame gives it to the heading before this does.
    if (was.id && !id) focus([`lab-found-${was.id}`, 'lab-find-title'], !focusLost())
    else if (id && (id !== was.id || correcting !== was.correcting)) focus(correcting ? 'lab-details-title' : 'lab-record-title')
  }, [id, correcting, focus])
  /** The list says what the request itself says by now. */
  const [readNow] = useState(() => ({ request: { id: requestId }, details, tests }: WalkInRequest) => setFound(current => current && { ...current,
    items: current.items.map(item => item.id !== requestId ? item : { ...item, name: details.name, sex: details.sex ?? null, dateOfBirth: details.dateOfBirth ?? null, age: details.age ?? null,
      ended: tests.every(({ ended }) => ended) }) }))

  const count = found?.items.length ?? 0
  const more = found !== null && found.next !== null
  return <div>
    {id && correcting ? <CorrectDetails key={id} facilityId={facilityId} requestId={id} /> : id ? <OneRequest key={id} facilityId={facilityId} requestId={id} permissions={permissions} onRead={readNow} /> : null}
    <div hidden={id !== null} className="flex flex-col gap-5">
      <PageHeader title={<span id="lab-find-title" tabIndex={-1} className="outline-none">Find a request</span>} description="One made at the counter, however old." />
      <form role="search" noValidate className="flex flex-col gap-2" onSubmit={(event: FormEvent) => { event.preventDefault(); search(typed) }}>
        <div className="flex flex-wrap items-center gap-2">
          <Input id="lab-find" icon={Search} type="search" aria-label="Request number, phone number or name" placeholder="Number, phone or name" value={typed} maxLength={SEARCH_MAX} autoComplete="off"
            aria-invalid={wrong || undefined} aria-describedby={wrong ? 'lab-find-wrong' : undefined} onChange={event => { setTyped(event.target.value); setWrong(false) }} className="min-w-0 flex-[1_1_14rem] @3xl:max-w-md" />
          <Button type="submit" variant="primary">Search</Button>
        </div>
        {wrong ? <p id="lab-find-wrong" className="m-0 text-[14px] font-medium text-danger-ink">{SEARCH_BY}</p> : null}
      </form>
      <p role="status" className="m-0 text-[15px] text-ink-2 empty:hidden [overflow-wrap:anywhere]">{!found ? '' : found.busy && count === 0 ? 'Searching…' : found.problem && count === 0 ? ''
        : count === 0 ? `No request found for “${found.shown}”. Check the spelling, or search by another name or number.`
          : `${count === 1 ? '1 request' : more ? `The ${count} newest requests` : `${count} requests`} for “${found.shown}”.`}</p>
      {found && count > 0 ? <ul aria-label="Requests found" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
        {found.items.map(item => <li key={item.id} className="min-w-0">
          <Link id={`lab-found-${item.id}`} to={requestHref(item.id)} className="flex h-full min-h-11 items-center gap-3 rounded-xl bg-surface p-4 text-ink no-underline shadow-[var(--shadow-card)] ring-1 ring-line hover:bg-subtle">
            <span className="min-w-0 flex-1">
              <span className="block text-title-3 text-ink break-words">{item.name}</span>
              <span className="block text-caption text-ink-2">{[ageWords(item.age, item.dateOfBirth), sexWord(item.sex)].filter(Boolean).join(' · ')}</span>
              <span className="mt-1 block text-[15px] text-ink break-words">{item.tests.join(', ')}</span>
              <span className="block text-caption text-ink-3 tabular">{item.number} · {formatDate(item.takenAt)}</span>
              {item.ended ? <Badge size="sm" tone="neutral" className="mt-1">{ENDED}</Badge> : null}
            </span>
            <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />
          </Link>
        </li>)}
      </ul> : null}
      {found?.problem ? <Alert intent="error" title="Couldn’t search" action={<Button id="lab-find-again" size="sm" icon={RotateCcw} onClick={() => again(found)}>Try again</Button>}>{found.problem}</Alert> : null}
      {found && more && count > 0 && !found.problem ? <div><Button id="lab-find-more" aria-busy={found.busy || undefined} aria-disabled={found.busy || undefined}
        onClick={() => { if (!found.busy) void look(found.q, found.shown, found.next!, found.items) }}>{found.busy ? 'Loading…' : 'Show older ones'}</Button></div> : null}
    </div>
  </div>
}

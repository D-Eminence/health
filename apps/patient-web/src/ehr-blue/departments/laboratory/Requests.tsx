import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { formatDate } from '@hid/ui/display'
import { ChevronRight, RotateCcw, Search } from 'lucide-react'
import { Alert, Badge, Button, Input, PageHeader } from '../../../kasuwa/ui'
import { useFocusById } from '../../../staff/focus'
import { ageOf, type WalkInRequest } from '../../../staff/labWalkIns'
import { focusLost } from '../../../pageFocus'
import { useDeptAccess } from '../parts/access'
import { CorrectDetails } from './CorrectDetails'
import { OneRequest } from './OneRequest'
import { foundWords, useRequestFinder } from './requestFinder'
import { keepSearch, keptSearch, requestHref, searchedFor, SEARCH_BY, SEARCH_MAX } from './requestSearch'
import { ageWords, ENDED, sexWord } from './stage'
import { WhoseSample } from './WhoseSample'
import { WrongPerson } from './WrongPerson'

/** What is open by its address: a request, and of its own pages the one where its details are corrected, whose sample it is, or where it is ended. */
type Part = 'details' | 'whose-sample' | 'wrong-person' | ''
function opened(pathname: string): { readonly id: string | null; readonly part: Part } {
  const match = /\/laboratory\/requests\/([^/]+)(?:\/(details|whose-sample|wrong-person))?\/?$/.exec(pathname)
  return { id: match ? decodeURIComponent(match[1]!) : null, part: (match?.[2] ?? '') as Part }
}
const TITLES = { details: 'lab-details-title', 'whose-sample': 'lab-whose-title', 'wrong-person': 'lab-wrong-title', '': 'lab-record-title' } as const

/**
 * Find a request (laboratory/requests): one made at the counter, by its number, a phone number or a name, however old. The work list
 * and Results hold the last ones only. One opens below the search (laboratory/requests/:id), which stays as it was for the way back.
 */
export function Requests() {
  const { facilityId, permissions } = useDeptAccess()
  return facilityId ? <Find key={facilityId} facilityId={facilityId} permissions={permissions} /> : null
}

function Find({ facilityId, permissions }: { readonly facilityId: string; readonly permissions: readonly string[] }) {
  const { id, part } = opened(useLocation().pathname)
  const focus = useFocusById()
  const [typed, setTyped] = useState(() => keptSearch(facilityId))
  const [wrong, setWrong] = useState(false)
  const { found, setFound, look, again } = useRequestFinder(facilityId, { top: 'lab-find-title', again: 'lab-find-again', more: 'lab-find-more', item: requestId => `lab-found-${requestId}` })

  function search(text: string) {
    const q = searchedFor(text)
    setWrong(q === null)
    keepSearch(facilityId, text)
    if (q === null) { document.getElementById('lab-find')?.focus(); return }
    void look(q, text.trim())
  }
  // What was typed on the page they come from is looked for at once, and what was searched for here last is found again.
  const arrive = useRef(search)
  useEffect(() => {
    const text = keptSearch(facilityId)
    if (text) arrive.current(text)
  }, [facilityId])

  const last = useRef({ id, part })
  useLayoutEffect(() => {
    const was = last.current
    last.current = { id, part }
    // Lost with the page they leave: the frame gives it to the heading before this does.
    if (was.id && !id) focus([`lab-found-${was.id}`, 'lab-find-title'], !focusLost())
    else if (id && (id !== was.id || part !== was.part)) focus(TITLES[part])
  }, [id, part, focus])
  /** The list says what the request itself says by now. */
  const [readNow] = useState(() => ({ request: { id: requestId }, details, tests }: WalkInRequest) => setFound(current => current && { ...current,
    items: current.items.map(item => item.id !== requestId ? item : { ...item, name: details.name, sex: details.sex ?? null, dateOfBirth: details.dateOfBirth ?? null, age: ageOf(details),
      ended: tests.every(({ ended }) => ended) }) }))

  const count = found?.items.length ?? 0
  const more = found !== null && found.next !== null
  return <div>
    {id && part === 'details' ? <CorrectDetails key={id} facilityId={facilityId} requestId={id} /> : id && part === 'wrong-person' ? <WrongPerson key={id} facilityId={facilityId} requestId={id} />
      : id && part ? <WhoseSample key={id} facilityId={facilityId} requestId={id} /> : id ? <OneRequest key={id} facilityId={facilityId} requestId={id} permissions={permissions} onRead={readNow} /> : null}
    <div hidden={id !== null} className="flex flex-col gap-5">
      <PageHeader title={<span id="lab-find-title" tabIndex={-1} className="outline-none">Find a request</span>} description="One made at the counter, however old." />
      <form role="search" noValidate className="flex flex-col gap-2" onSubmit={(event: FormEvent) => { event.preventDefault(); search(typed) }}>
        <div className="flex flex-wrap items-center gap-2">
          <Input id="lab-find" icon={Search} type="search" aria-label="Request number, phone number or name" placeholder="Number, phone or name" value={typed} maxLength={SEARCH_MAX} autoComplete="off"
            aria-invalid={wrong || undefined} aria-describedby={wrong ? 'lab-find-wrong' : undefined} onChange={event => { setTyped(event.target.value); setWrong(false) }} className="min-w-0 flex-[1_1_14rem] @3xl:max-w-md" />
          <Button type="submit" variant="primary">Search</Button>
        </div>
        {wrong ? <p id="lab-find-wrong" className="m-0 text-[0.875rem] font-medium text-danger-ink">{SEARCH_BY}</p> : null}
      </form>
      <p role="status" className="m-0 text-[0.9375rem] text-ink-2 empty:hidden [overflow-wrap:anywhere]">{foundWords(found)}</p>
      {found && count > 0 ? <ul aria-label="Requests found" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
        {found.items.map(item => <li key={item.id} className="min-w-0">
          <Link id={`lab-found-${item.id}`} to={requestHref(item.id)} className="flex h-full min-h-11 items-center gap-3 rounded-xl bg-surface p-4 text-ink no-underline shadow-[var(--shadow-card)] ring-1 ring-line hover:bg-subtle">
            <span className="min-w-0 flex-1">
              <span className="block text-title-3 text-ink break-words">{item.name}</span>
              <span className="block text-caption text-ink-2">{[ageWords(item.age, item.dateOfBirth), sexWord(item.sex)].filter(Boolean).join(' · ')}</span>
              <span className="mt-1 block text-[0.9375rem] text-ink break-words">{item.tests.join(', ')}</span>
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

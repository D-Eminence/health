import { useState, type FormEvent } from 'react'
import { formatDate } from '@hid/ui/display'
import { RotateCcw, Search } from 'lucide-react'
import { Alert, Button, Input } from '../../../kasuwa/ui'
import type { FoundRequest } from '../../../staff/labWalkIns'
import { foundWords, useRequestFinder } from './requestFinder'
import { SEARCH_BY, SEARCH_MAX, searchedFor } from './requestSearch'
import { ageWords, ENDED, sexWord } from './stage'
import { Tick } from './Tick'

/**
 * Other requests to tick, found as on "Find a request". One that is ticked stays here while another is looked for, and one
 * that is unticked until the next search. `own` is the request
 * they belong to, which is none of them.
 */
export function PickRequests({ facilityId, own, picked, onPick, problem }: {
  readonly facilityId: string; readonly own: string
  readonly picked: readonly FoundRequest[]; readonly onPick: (picked: readonly FoundRequest[]) => void
  /** Said where one is missing, with its id for what it describes. */
  readonly problem: { readonly id: string; readonly text: string } | null
}) {
  const { found, look, again } = useRequestFinder(facilityId, { top: 'lab-pick-title', again: 'lab-pick-again', more: 'lab-pick-more', item: requestId => `lab-pick-${requestId}` })
  const [typed, setTyped] = useState('')
  const [wrong, setWrong] = useState(false)
  const [kept, setKept] = useState(picked)
  const isPicked = ({ id }: FoundRequest) => picked.some(of => of.id === id)
  const others = found?.items.filter(({ id }) => id !== own) ?? []
  const shown = [...kept.filter(({ id }) => !others.some(of => of.id === id)), ...others]

  function search(event: FormEvent) {
    event.preventDefault()
    const q = searchedFor(typed)
    setWrong(q === null)
    if (q === null) { document.getElementById('lab-pick')?.focus(); return }
    setKept(picked)
    void look(q, typed.trim())
  }
  function tick(item: FoundRequest, on: boolean) {
    setKept(before => before.some(({ id }) => id === item.id) ? before : [...before, item])
    onPick(on ? [...picked, item] : picked.filter(({ id }) => id !== item.id))
  }
  return <section aria-labelledby="lab-pick-title" className="flex flex-col gap-3">
    <h3 id="lab-pick-title" tabIndex={-1} className="m-0 text-[15px] font-semibold text-ink outline-none">Whose could it be?</h3>
    <form role="search" noValidate className="flex flex-col gap-2" onSubmit={search}>
      <div className="flex flex-wrap items-center gap-2">
        <Input id="lab-pick" icon={Search} type="search" aria-label="The other request’s number, phone number or name" placeholder="Number, phone or name" value={typed} maxLength={SEARCH_MAX} autoComplete="off"
          aria-invalid={wrong || undefined} aria-describedby={wrong ? 'lab-pick-wrong' : problem?.id} onChange={event => { setTyped(event.target.value); setWrong(false) }} className="min-w-0 flex-[1_1_14rem] @3xl:max-w-md" />
        <Button type="submit">Search</Button>
      </div>
      {wrong ? <p id="lab-pick-wrong" className="m-0 text-[14px] font-medium text-danger-ink">{SEARCH_BY}</p> : null}
    </form>
    <p role="status" className="m-0 text-[15px] text-ink-2 empty:hidden [overflow-wrap:anywhere]">{foundWords(found && { ...found, items: others }, 'other ')}</p>
    {shown.length > 0 ? <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="sr-only">Tick each request it could belong to</legend>
      {shown.map(item => <Tick key={item.id} id={`lab-pick-${item.id}`} on={isPicked(item)} describedBy={problem?.id} onTick={on => tick(item, on)}>
        <span className="block font-medium">{item.name}</span>
        <span className="block text-[14px] text-ink-2">{[ageWords(item.age, item.dateOfBirth), sexWord(item.sex), item.tests.join(', ')].filter(Boolean).join(' · ')}</span>
        <span className="block text-caption text-ink-3 tabular">{[item.number, formatDate(item.takenAt), item.ended ? ENDED : ''].filter(Boolean).join(' · ')}</span>
      </Tick>)}
    </fieldset> : null}
    {found?.problem ? <Alert intent="error" title="Couldn’t search" action={<Button id="lab-pick-again" size="sm" icon={RotateCcw} onClick={() => again(found)}>Try again</Button>}>{found.problem}</Alert> : null}
    {found && found.next !== null && found.items.length > 0 && !found.problem ? <div><Button id="lab-pick-more" aria-busy={found.busy || undefined} aria-disabled={found.busy || undefined}
      onClick={() => { if (!found.busy) void look(found.q, found.shown, found.next!, found.items) }}>{found.busy ? 'Loading…' : 'Show older ones'}</Button></div> : null}
  </section>
}

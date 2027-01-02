import { formatDate, formatTime, sameLagosDay } from '@hid/ui/display'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../../../kasuwa/ui'
import { staffApi, type RegistrationCaseListItem } from '../../../staff/api'
import { REGISTRATION_UNDECIDED } from '../../../staff/registrationFlow'
import { useAnswers } from '../parts/answers'
import { birthDateText } from '../parts/format'

/*
 * The registrations a member started at this facility that nobody has decided yet, for the "Create Health ID" form (newHealthId.tsx).
 * One that has a Health ID isn't listed: Identity's list doesn't say whether it was sent, so it can't be told from a finished one, and
 * its Registration ID opens it. Identity lists them to whoever started them, and keeps a record of each read with the people it shows: so they are read only
 * when staff ask for them, once for each state they wait in, and never on a timer or as the form opens.
 */

/** One without a name is left out: staff must see whose it is before they open it. */
const isUnfinished = ({ status, fullName }: RegistrationCaseListItem) => REGISTRATION_UNDECIDED.has(status) && fullName.trim() !== ''

export interface OwnUnfinished { readonly cases: readonly RegistrationCaseListItem[]; /** Whether there are older ones, not read. */ readonly more: boolean }
/**
 * The newest page of each state one waits in, newest first: ones decided since don't push an older one that still waits out of it.
 * Matches can be found for one meanwhile, which moves it from the first state to the second: so one is read after the other, and
 * one that both show is as the second says.
 */
export async function readOwnUnfinished(facilityId: string, signal?: AbortSignal): Promise<OwnUnfinished> {
  const read = (status: RegistrationCaseListItem['status']) => staffApi.listRegistrationCases(facilityId, { view: 'mine', status, limit: 100 }, signal)
  const waiting = await read('pending_new_identity_approval')
  const matched = await read('review_required')
  const seen = new Set(matched.cases.map(one => one.caseId))
  const cases = [...matched.cases, ...waiting.cases.filter(one => !seen.has(one.caseId))].filter(isUnfinished)
  return { cases: cases.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), more: waiting.nextCursor !== null || matched.nextCursor !== null }
}

/** "today, 10:15" or "5 Jan 2026, 10:15": when it was started, with its time where there is room for it. */
export function startedOn(createdAt: string, withTime: boolean): string {
  const today = sameLagosDay(createdAt, Date.now())
  const day = today ? 'today' : `${withTime ? '' : 'on '}${formatDate(createdAt)}`
  return withTime ? `${day}, ${formatTime(createdAt)}` : day
}

/** Their list, read as it is shown. `onOpen`: one of them was chosen. */
export function OwnRegistrations({ facilityId, titleId, busy, onOpen }: {
  readonly facilityId: string; readonly titleId: string; readonly busy: boolean; readonly onOpen: (one: RegistrationCaseListItem) => void
}) {
  const [own, setOwn] = useState<OwnUnfinished | 'reading' | 'failed'>('reading')
  const [round, setRound] = useState(0)
  const title = useRef<HTMLHeadingElement>(null)
  const answerOf = useAnswers()
  useEffect(() => {
    const stop = new AbortController()
    setOwn('reading')
    answerOf(readOwnUnfinished(facilityId, stop.signal))
      .then(read => { if (!stop.signal.aborted) setOwn(read) }, () => { if (!stop.signal.aborted) setOwn('failed') })
    return () => stop.abort()
  }, [facilityId, round, answerOf])
  return <section aria-labelledby={titleId} className="flex flex-col gap-3 border-t border-line pt-4">
    <h5 id={titleId} ref={title} tabIndex={-1} className="m-0 text-[0.9375rem] font-semibold text-ink outline-none">Started by you, waiting for a decision</h5>
    <p role="status" className="m-0 text-[0.875rem] text-ink-2 empty:hidden">{own === 'reading' ? 'Looking for the ones you started…'
      : own === 'failed' ? 'We couldn’t show the ones you started. You can still open one by its Registration ID.'
        : own.more ? 'Some older ones, and ones already decided, aren’t shown. Open them by their Registration ID.'
          : `${own.cases.length ? '' : 'None of the ones you started here is waiting for a decision. '}Ones already decided aren’t shown. Open them by their Registration ID.`}</p>
    {own === 'failed' ? <Button size="sm" className="self-start" onClick={() => { title.current?.focus(); setRound(round + 1) }}>Try again</Button> : null}
    {typeof own === 'object' && own.cases.length ? <ul aria-labelledby={titleId} className="m-0 flex list-none flex-col gap-2 p-0">
      {own.cases.map(one => <li key={one.caseId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 ring-1 ring-inset ring-line">
        <span className="min-w-0">
          <span className="block text-[0.9375rem] font-medium text-ink [overflow-wrap:anywhere]">{one.fullName}</span>
          <span className="block text-[0.8125rem] text-ink-3">{one.dateOfBirth ? `Born ${birthDateText(one.dateOfBirth)} · ` : ''}Started {startedOn(one.createdAt, true)}</span>
        </span>
        <Button aria-disabled={busy || undefined} aria-label={`Open the registration of ${one.fullName}${one.dateOfBirth ? `, born ${birthDateText(one.dateOfBirth)}` : ''}, started ${startedOn(one.createdAt, true)}`} onClick={() => onOpen(one)}>Open</Button>
      </li>)}
    </ul> : null}
  </section>
}

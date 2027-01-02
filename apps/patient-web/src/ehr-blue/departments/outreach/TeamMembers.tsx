import { useLayoutEffect, useRef, useState } from 'react'
import { isHidApiError, plainErrorText } from '@hid/http'
import { Alert, Badge, Button } from '../../../kasuwa/ui'
import { staffApi, type OutreachTeamMember } from '../../../staff/api'
import { outreachProblemText } from '../../../outreachProblems'
import { dateText } from '../parts/format'
import { ErrorBox } from './outreachParts'
import { healthIdUnavailable, noConnection, waitsForSignIn } from './offlineQueue'

/*
 * Who has joined an outreach group, and "Remove" (owner, 29 December 2026): the organiser ends a helper's access when
 * they leave the group. Identity decides every request, and nobody is shown as removed unless it said so.
 */

const ROLE_WORDS: Readonly<Record<string, string>> = { outreach_organiser: 'Organiser', outreach_volunteer: 'Helper' }

/** What removing does, said before it is done. */
export const REMOVE_EFFECT = 'They will no longer be able to open this group’s campaigns or the people registered in them. '
  + 'Everyone they registered stays. You can invite them again.'

/**
 * What it does to work still on their phone. Once the membership has ended, Health ID answers 401
 * OUTREACH_MEMBERSHIP_ENDED: the work was not judged, so it goes on waiting there (offlineQueue.ts waitsForSignIn) and
 * goes by itself after they accept a new invitation. The helper reads OUTREACH_ACCESS_ENDED (staff/outreachAccess.ts).
 */
export const REMOVE_UNSENT = 'Before you remove them, ask them to open Outreach where there is signal, and to wait until nothing '
  + 'is waiting to be sent. Work still on their phone can’t be sent after you remove them. If you invite them again and they accept, '
  + 'it is sent by itself. After 14 days it can be deleted from their phone. Then it is gone.'

const NOT_IN_TEAM = 'This person is not in your team any more. The list has been read again.'
const IS_ORGANISER = 'This person is an organiser of the group. An organiser can’t be removed here.'
const NOT_ALLOWED = 'You can’t remove people from this group right now. Only its organiser can, and not while Health ID has paused the group.'
const NOT_SERVED = 'Removing people can’t be done right now. Nobody was removed. Please try again later.'

/** What a removal that did not go through says. `settled`: asking again would change nothing, so the question closes. `unsure`: it may have been done. */
function removalProblem(caught: unknown, name: string): { readonly text: string; readonly settled: boolean; readonly unsure?: true } {
  if (isHidApiError(caught)) {
    if (caught.code === 'OUTREACH_TEAM_MEMBER_NOT_FOUND') return { text: NOT_IN_TEAM, settled: true }
    if (caught.code === 'OUTREACH_TEAM_MEMBER_ORGANISER') return { text: IS_ORGANISER, settled: true }
    // An Identity without the route.
    if (caught.status === 404) return { text: NOT_SERVED, settled: false }
    if (caught.status === 429) return { text: plainErrorText(caught, NOT_SERVED), settled: false }
    if (caught.status === 403 && !waitsForSignIn(caught)) return { text: NOT_ALLOWED, settled: false }
  }
  // No answer came, or a fault on the way: it may have been done. Asking again is safe.
  if (noConnection(caught) || healthIdUnavailable(caught)) return { text: unsureText(name), settled: false, unsure: true }
  return { text: outreachProblemText(caught, `${name} could not be removed. Please try again.`), settled: false }
}

const unsureText = (name: string) => `We couldn’t check whether ${name} was removed. When you have signal, press Remove again. It is safe to press it twice.`

/** `unsure`: an earlier try got no answer. It may have been the one that removed them, and asked again Health ID counts no campaigns. */
function removedText(name: string, group: string, handedOver: number, unsure: boolean): string {
  const said = `${name} was removed from ${group}.`
  if (!(handedOver > 0)) return unsure ? `${said} If they were the only admin of a campaign that isn’t finished, you are now its admin.` : said
  return `${said} You are now an admin of ${handedOver} ${handedOver === 1 ? 'campaign' : 'campaigns'} they were running.`
}

const nameOf = (member: OutreachTeamMember) => member.name || member.email || 'Team member'

export function TeamMembers({ facilityId, groupName, members, ownMembershipId, onRefresh, onRemoved }: {
  readonly facilityId: string
  readonly groupName: string
  readonly members: readonly OutreachTeamMember[]
  /** The organiser's own membership, never offered. */
  readonly ownMembershipId?: string
  /** Reads the team again. */
  readonly onRefresh: () => Promise<void>
  /** The organiser may have just become an admin of campaigns: what the page read of who is in them is out of date. */
  readonly onRemoved?: () => void
}) {
  const [asked, setAsked] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  // Removed, as Identity answered, while the list still shown is the one from before (it is being read, or couldn't be).
  const [ended, setEnded] = useState<{ readonly list: readonly OutreachTeamMember[]; readonly ids: readonly string[] } | null>(null)
  // A try with no answer: who, and the list shown then. Said until the list is read again, which tells.
  const [unsure, setUnsure] = useState<{ readonly list: readonly OutreachTeamMember[]; readonly id: string; readonly name: string } | null>(null)
  // The list shown when an answer comes, which may not be the one the button was pressed on (an invitation reads it again).
  const latest = useRef(members)
  useLayoutEffect(() => { latest.current = members }, [members])
  // Set at once, so a second tap before the page draws again sends nothing.
  const sending = useRef(false)
  // Moved in the commit that shows its target. Not staff/focus.ts, which brings the whole staff app into every module that
  // only wants outreachGroup.tsx's words.
  const [focusOn, focus] = useState('')
  useLayoutEffect(() => {
    if (!focusOn) return
    focus('')
    document.getElementById(focusOn)?.focus()
  }, [focusOn])
  const ids = { said: 'outreach-team-said', row: (id: string) => `outreach-team-remove-${id}`, ask: (id: string) => `outreach-team-ask-${id}`,
    question: 'outreach-team-question' }
  /** To what was said, unless they went on to something else on the page while the answer was on its way. */
  const focusSaid = () => {
    const here = document.activeElement
    if (!here || here === document.body || document.getElementById(ids.question)?.contains(here)) focus(ids.said)
  }

  const statusOf = (member: OutreachTeamMember) => (ended?.list === members && ended.ids.includes(member.membershipId) ? 'ended' : member.status)
  // Who has left goes under who is still here.
  const shown = [...members.filter(member => statusOf(member) === 'active'), ...members.filter(member => statusOf(member) !== 'active')]
  const removable = (member: OutreachTeamMember) => statusOf(member) === 'active' && member.roleCode === 'outreach_volunteer'
    && member.membershipId !== ownMembershipId
  const asking = members.some(member => member.membershipId === asked && removable(member))

  function choose(member: OutreachTeamMember | null) {
    if (sending.current) return
    setError('')
    if (member) {
      setDone('')
      setAsked(member.membershipId)
      focus(ids.ask(member.membershipId))
    } else {
      setAsked('')
      // It may have been done: the list read again tells, and then their Remove button may be gone.
      if (unsure?.id === asked) { focus(ids.said); void onRefresh() } else focus(ids.row(asked))
    }
  }

  async function remove(member: OutreachTeamMember) {
    if (sending.current) return
    sending.current = true
    setError('')
    setBusy(true)
    const name = nameOf(member)
    const noAnswer = () => setUnsure({ list: latest.current, id: member.membershipId, name })
    try {
      const answer = await staffApi.removeOutreachTeamMember(facilityId, member.membershipId)
      if (answer?.status !== 'ended') { setError(unsureText(name)); noAnswer(); return }
      const list = latest.current
      setEnded(previous => ({ list, ids: [...(previous?.list === list ? previous.ids : []), member.membershipId] }))
      setAsked('')
      setUnsure(null)
      setDone(removedText(name, groupName, answer.campaignsHandedOver, unsure?.id === member.membershipId))
      focusSaid()
      void onRefresh()
      onRemoved?.()
    } catch (caught) {
      const problem = removalProblem(caught, name)
      setError(problem.text)
      if (problem.unsure) noAnswer()
      if (problem.settled) {
        setAsked('')
        setUnsure(null)
        focusSaid()
        void onRefresh()
      }
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return (
    <>
      {/* Out of sight while empty, never display: none, which would drop the focus once what was said goes. */}
      <div id={ids.said} tabIndex={-1} className="outline-none empty:sr-only">
        {done ? <Alert intent="success" title="Removed">{done}</Alert> : null}
        {error && !asking ? <ErrorBox message={error} /> : null}
        {unsure?.list === members && !asking && !error ? <ErrorBox message={unsureText(unsure.name)} /> : null}
      </div>
      {members.length > 0 ? (
        <ul aria-label="Team members" className="m-0 list-none divide-y divide-line p-0">
          {shown.map(member => {
            const status = statusOf(member)
            const id = member.membershipId
            const name = nameOf(member)
            // Someone who left has no role any more: the list gives none.
            const about = [status === 'ended' ? '' : ROLE_WORDS[member.roleCode] ?? 'Team member', member.name ? member.email : ''].filter(Boolean).join(' · ')
            return (
              <li key={id} className="flex flex-col gap-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 flex-col">
                    <span className="font-semibold break-words">{name}</span>
                    {about ? <span className="text-[0.8125rem] text-ink-3 break-all">{about}</span> : null}
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-3">
                    {member.joinedAt ? <span>Joined {dateText(member.joinedAt)}</span> : null}
                    {status === 'active' ? <Badge size="sm" tone="success">Joined</Badge>
                      : <Badge size="sm" tone="neutral">{status === 'ended' ? 'Removed' : 'Not active'}</Badge>}
                    {removable(member) && asked !== id ? <Button id={ids.row(id)} aria-label={`Remove ${name}`} className="hid-ehr-dept-outreach-unavailable"
                      aria-disabled={busy || undefined} onClick={() => choose(member)}>Remove</Button> : null}
                  </span>
                </div>
                {removable(member) && asked === id ? (
                  <div id={ids.question} role="group" aria-labelledby={ids.ask(id)} className="flex flex-col gap-3 rounded-lg border border-line p-4">
                    <p id={ids.ask(id)} tabIndex={-1} className="m-0 text-title-3 break-words text-ink outline-none">Remove {name} from {groupName}?</p>
                    <p className="m-0 text-body text-ink-2">{REMOVE_EFFECT}</p>
                    <Alert intent="warning" live={false}>{REMOVE_UNSENT}</Alert>
                    <ErrorBox message={error} />
                    <div className="flex flex-wrap gap-2">
                      <Button variant="destructive" className="hid-ehr-dept-outreach-unavailable" aria-busy={busy || undefined} aria-disabled={busy || undefined}
                        onClick={() => void remove(member)}>{busy ? 'Removing…' : 'Remove'}</Button>
                      <Button className="hid-ehr-dept-outreach-unavailable" aria-disabled={busy || undefined} onClick={() => choose(null)}>Keep</Button>
                    </div>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </>
  )
}

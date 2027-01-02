import { useLayoutEffect, useRef, useState } from 'react'
import { isHidApiError, isStoppedRequest, plainErrorText } from '@hid/http'
import { Alert, Badge, Button } from '../../../kasuwa/ui'
import { staffApi, type OutreachInvitation } from '../../../staff/api'
import { outreachProblemText } from '../../../outreachProblems'
import { dateText } from '../parts/format'
import { ErrorBox } from './outreachParts'
import { healthIdUnavailable, noConnection, waitsForSignIn } from './offlineQueue'

/*
 * The invitations of an outreach group still waiting to be accepted, and "Cancel invitation" (owner, 30 December 2026):
 * one sent to the wrong person or email. Identity decides every request, and none is shown as cancelled unless it said so.
 */

const INVITATION_STATUS: Readonly<Record<string, { label: string; tone: 'success' | 'warn' | 'neutral' }>> = {
  pending: { label: 'Waiting to accept', tone: 'warn' },
  accepted: { label: 'Joined', tone: 'success' },
  expired: { label: 'Expired', tone: 'neutral' },
  revoked: { label: 'Cancelled', tone: 'neutral' },
  superseded: { label: 'Replaced by a newer invitation', tone: 'neutral' },
}

/** What cancelling does, said before it is done. */
export const CANCEL_EFFECT = 'The link in their email will stop working, so they can’t join with it. You can invite them again.'

const NOT_ALLOWED = 'You can’t cancel invitations right now. Only the group’s organiser can, and not while Health ID has paused the group.'
const NOT_SERVED = 'Invitations can’t be cancelled right now. Nothing was cancelled. Please try again later.'
const notWaiting = (name: string) => `The invitation to ${name} isn’t waiting any more. It may already have been cancelled, or they may have joined: look for their name in the list above.`
const unsureText = (name: string) => `We couldn’t check whether the invitation to ${name} was cancelled. When you have signal, look at the list again. If it is still there, press Cancel invitation again.`

/** What a cancellation that did not go through says. `settled`: asking again would change nothing, so the question closes. */
function cancelProblem(caught: unknown, name: string): { readonly text: string; readonly settled: boolean } {
  if (isHidApiError(caught)) {
    if (caught.code === 'OUTREACH_INVITATION_NOT_FOUND') return { text: notWaiting(name), settled: true }
    // An Identity without the route.
    if (caught.status === 404) return { text: NOT_SERVED, settled: false }
    if (caught.status === 429) return { text: plainErrorText(caught, NOT_SERVED), settled: false }
    if (caught.status === 403 && !waitsForSignIn(caught)) return { text: NOT_ALLOWED, settled: false }
  }
  // No answer came, a fault on the way, or stopped before the answer: it may have been done. Asking again is safe.
  if (noConnection(caught) || healthIdUnavailable(caught) || isStoppedRequest(caught)) return { text: unsureText(name), settled: false }
  return { text: outreachProblemText(caught, `The invitation to ${name} could not be cancelled. Please try again.`), settled: false }
}

const IDS = { said: 'outreach-invitations-said', question: 'outreach-invitation-question', ask: 'outreach-invitation-ask', row: (id: string) => `outreach-invitation-cancel-${id}` }

export function TeamInvitations({ facilityId, invitations, sent, onRefresh, onAsked }: {
  readonly facilityId: string
  readonly invitations: readonly OutreachInvitation[]
  /** How many were sent from this page: what was said about cancelling one is out of date with each. */
  readonly sent: number
  /** Reads the team again. */
  readonly onRefresh: () => Promise<void>
  /** An invitation is about to be cancelled: what was said about sending one is out of date. */
  readonly onAsked?: () => void
}) {
  const [asked, setAsked] = useState('')
  const [askedName, setAskedName] = useState('')
  const [sentBefore, setSentBefore] = useState(sent)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  // Cancelled, as Identity answered, while the list still shown is the one from before.
  const [cancelled, setCancelled] = useState<readonly string[]>([])
  // Set at once, so a second tap before the page draws again sends nothing.
  const sending = useRef(false)
  // Moved in the commit that shows its target (as TeamMembers.tsx will: not staff/focus.ts, which brings the whole staff app in).
  const [focusOn, focus] = useState('')
  useLayoutEffect(() => {
    if (!focusOn) return
    focus('')
    document.getElementById(focusOn)?.focus()
  }, [focusOn])
  if (sent !== sentBefore) {
    setSentBefore(sent)
    setDone('')
    if (!asked) setError('')
  }
  /** To what was said, unless they went on to something else on the page while the answer was on its way. */
  const focusSaid = () => {
    const here = document.activeElement
    if (!here || here === document.body || document.getElementById(IDS.question)?.contains(here)) focus(IDS.said)
  }

  const shown = invitations.filter(({ invitationId }) => !cancelled.includes(invitationId))
  const asking = shown.some(({ invitationId, status }) => invitationId === asked && status === 'pending')

  // The one asked about left the list as it was read again (accepted, or cancelled elsewhere): said, never just gone.
  useLayoutEffect(() => {
    if (!asked || asking || busy) return
    setAsked('')
    setError(notWaiting(askedName))
    if (!document.activeElement || document.activeElement === document.body) focus(IDS.said)
  }, [asked, asking, busy, askedName])

  function choose(invitation: OutreachInvitation | null) {
    if (sending.current) return
    setError('')
    if (invitation) {
      setDone('')
      onAsked?.()
      setAsked(invitation.invitationId)
      setAskedName(invitation.name)
      focus(IDS.ask)
    } else {
      setAsked('')
      focus(IDS.row(asked))
      // It may have been done after all: the list read again tells.
      if (error) void onRefresh()
    }
  }

  async function cancel({ invitationId, name }: OutreachInvitation) {
    if (sending.current) return
    sending.current = true
    setError('')
    setBusy(true)
    try {
      const answer = await staffApi.cancelOutreachInvitation(facilityId, invitationId)
      if (answer?.revoked !== true) { setError(unsureText(name)); return }
      setCancelled(before => [...before, invitationId])
      setAsked('')
      setDone(`The invitation to ${name} was cancelled.`)
      focusSaid()
      void onRefresh()
    } catch (caught) {
      const problem = cancelProblem(caught, name)
      setError(problem.text)
      if (problem.settled) {
        setAsked('')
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
      <div id={IDS.said} tabIndex={-1} className="outline-none empty:sr-only">
        {done ? <Alert intent="success" title="Cancelled">{done}</Alert> : null}
        {error && !asking ? <ErrorBox message={error} /> : null}
      </div>
      {shown.length > 0 ? (
        <ul aria-label="Team invitations" className="m-0 list-none divide-y divide-line p-0">
          {shown.map(invitation => {
            const { invitationId: id, name } = invitation
            const status = INVITATION_STATUS[invitation.status] ?? { label: 'Status not known', tone: 'neutral' as const }
            const waiting = invitation.status === 'pending'
            return (
              <li key={id} className="flex flex-col gap-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 flex-col">
                    <span className="font-semibold break-words">{name}</span>
                    <span className="text-[0.8125rem] text-ink-3 break-all">{invitation.email}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-3">
                    {waiting && invitation.expiresAt ? <span>Expires {dateText(invitation.expiresAt)}</span> : null}
                    <Badge size="sm" tone={status.tone}>{status.label}</Badge>
                    {waiting && asked !== id ? <Button id={IDS.row(id)} aria-label={`Cancel invitation to ${name}`} className="hid-ehr-dept-outreach-unavailable"
                      aria-disabled={busy || undefined} onClick={() => choose(invitation)}>Cancel invitation</Button> : null}
                  </span>
                </div>
                {waiting && asked === id ? (
                  <div id={IDS.question} role="group" aria-labelledby={IDS.ask} className="flex flex-col gap-3 rounded-lg border border-line p-4">
                    <p id={IDS.ask} tabIndex={-1} className="m-0 text-title-3 break-words text-ink outline-none">Cancel the invitation to {name}?</p>
                    <p className="m-0 text-body text-ink-2">{CANCEL_EFFECT}</p>
                    <ErrorBox message={error} />
                    <div className="flex flex-wrap gap-2">
                      <Button variant="destructive" className="hid-ehr-dept-outreach-unavailable" aria-busy={busy || undefined} aria-disabled={busy || undefined}
                        onClick={() => void cancel(invitation)}>{busy ? 'Cancelling…' : 'Cancel invitation'}</Button>
                      <Button className="hid-ehr-dept-outreach-unavailable" aria-disabled={busy || undefined} onClick={() => choose(null)}>Keep it</Button>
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

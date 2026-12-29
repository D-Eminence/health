import { useCallback, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { EhrButton, EhrInput } from '@hid/ui/ehr'
import { CloudOff, UserPlus } from 'lucide-react'
import { Alert, Badge, Button, Card, CardHeader } from '../../../kasuwa/ui'
import { staffApi, type Facility, type OutreachInvitation, type OutreachOrganiserStatus, type OutreachTeamMember } from '../../../staff/api'
import { invitationSendProblemText, isOutreachProblem } from '../../../outreachProblems'
import { dateText } from '../parts/format'
import { useFacilityRead } from '../parts/useFacilityRead'
import { controlProps, ErrorBox, OutreachField } from './outreachParts'
import { checksSendable, sensitiveSendable, type PendingHealthChecks, type PendingRegistration, type QueueSyncResult, type WaitReason } from './offlineQueue'
import { moreResultsText, oldestTypedAt, sensitiveWaitingText, type PendingSensitiveTests } from './sensitiveQueue'
import type { ClearedCounts } from './tabMemory'
import { CHECKS_BADGE } from './screening'

/*
 * An outreach group (open sign-up on outreach., owner decisions of 11 November 2026): a volunteer, NGO or community
 * group's own private Outreach space. Its people hold only the roles outreach_organiser and outreach_volunteer there,
 * which the database keeps at outreach groups only; a hospital's outreach team never holds them. The same login may
 * work at a hospital too (decision 5): what a page shows depends on the facility it is working at.
 */

// The roles that exist only at an outreach group's own facility, and whether a membership is a group's: in
// outreachRoles.ts, which offlineStart.ts uses too.
export { isOutreachGroup, OUTREACH_GROUP_ROLES } from './outreachRoles'

/** Whether this membership runs the group: only its organiser invites the team. */
export function isOrganiser(facility: Pick<Facility, 'roles'> | undefined): boolean {
  return facility?.roles.includes('outreach_organiser') ?? false
}

/** What a waiting registration says at an outreach group, which can't link anyone to a Health ID. */
export const LINKS_LATER = 'The person links their own Health ID to this registration later, from their own Health ID account. '
  + 'Outreach groups can’t link people to a Health ID.'

/**
 * Whether Health ID has paused the group. Health ID does not check a group before its campaigns go live (owner decision
 * Q38), so a group that is not paused, a hospital, or an Outreach that could not say shows nothing.
 */
export function OutreachGroupBanner({ status }: { readonly status: OutreachOrganiserStatus | undefined }) {
  if (status === 'suspended') {
    return (
      <Alert intent="error" title="This outreach group is paused">
        Health ID has paused this group. Nobody in it can register people or change campaigns. Contact Health ID support.
      </Alert>
    )
  }
  return null
}

const INVITATION_STATUS: Readonly<Record<string, { label: string; tone: 'success' | 'warn' | 'neutral' }>> = {
  pending: { label: 'Waiting to accept', tone: 'warn' },
  accepted: { label: 'Joined', tone: 'success' },
  expired: { label: 'Expired', tone: 'neutral' },
  revoked: { label: 'Withdrawn', tone: 'neutral' },
  superseded: { label: 'Replaced by a newer invitation', tone: 'neutral' },
}

/** The team as Identity answers it: who has joined, then the invitations still waiting. */
interface Team { readonly members: readonly OutreachTeamMember[]; readonly invitations: readonly OutreachInvitation[] }

const ROLE_WORDS: Readonly<Record<string, string>> = { outreach_organiser: 'Organiser', outreach_volunteer: 'Helper' }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const NAME = /^[\p{L}\p{M}0-9][\p{L}\p{M}0-9 .,'&()/-]*$/u

/**
 * "Your team" (the organiser's): invite helpers by email, each as an outreach volunteer, and see who has joined. Helpers
 * register people at the group's campaigns; they can't see any hospital's records.
 */
export function OutreachTeam({ facilityId }: { readonly facilityId: string }) {
  const load = useCallback((id: string) => staffApi.outreachInvitations(id)
    .then((answer): Team => ({ members: answer?.members ?? [], invitations: answer?.invitations ?? [] })), [])
  const team = useFacilityRead<Team>(facilityId, true, load, 'Your team could not be loaded. Try again.')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [errors, setErrors] = useState<{ name?: string; email?: string }>({})
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  // The same helper sent again keeps its key. Identity itself refuses a second invitation to someone who has one waiting.
  const attempt = useRef<{ signature: string; key: string } | null>(null)

  async function invite(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    setNotice('')
    const found: { name?: string; email?: string } = {}
    const trimmed = name.trim()
    if (trimmed.length < 2 || trimmed.length > 80 || !NAME.test(trimmed)) found.name = 'Enter their name: letters and simple punctuation, 2 to 80 characters.'
    if (!EMAIL.test(email.trim())) found.email = 'Enter their email address, like name@example.com.'
    setErrors(found)
    if (found.name || found.email) return
    const signature = JSON.stringify([facilityId, trimmed, email.trim().toLowerCase()])
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    setBusy(true)
    try {
      const sent = await staffApi.createOutreachInvitation(facilityId, { name: trimmed, email: email.trim() }, attempt.current.key)
      attempt.current = null
      setName('')
      setEmail('')
      setNotice(sent.deliveryOutcome === 'definitive_failure'
        ? `The invitation to ${trimmed} was made, but the email could not be delivered. Check the address.`
        : `Invitation sent to ${trimmed}. They join when they open the link in the email.`)
      void team.refresh()
    } catch (caught) {
      // Already waiting (say, the first answer was lost): the list read again shows it.
      if (isOutreachProblem(caught, 'OUTREACH_INVITATION_ALREADY_SENT')) { attempt.current = null; void team.refresh() }
      setError(invitationSendProblemText(caught, 'The invitation could not be sent. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="outreach-team-heading">
      <Card>
        <CardHeader as="h2" icon={UserPlus} iconTone="brand" title="Your team" titleId="outreach-team-heading"
          description="Invite helpers by email. They register people at your campaigns, and can’t see any hospital’s records." />
        <div className="flex flex-col gap-4 p-5">
          <form className="grid gap-3 @xl:grid-cols-[1fr_1fr_auto] @xl:items-end" noValidate aria-label="Invite a helper" onSubmit={event => void invite(event)}>
            <OutreachField id="outreach-team-name" label="Their name" required error={errors.name}>
              <EhrInput maxLength={80} autoComplete="off" value={name} onChange={event => setName(event.target.value)}
                {...controlProps('outreach-team-name', errors.name)} />
            </OutreachField>
            <OutreachField id="outreach-team-email" label="Their email" required error={errors.email}>
              <EhrInput type="email" maxLength={254} autoComplete="off" value={email} onChange={event => setEmail(event.target.value)}
                {...controlProps('outreach-team-email', errors.email)} />
            </OutreachField>
            <EhrButton type="submit" busy={busy}>{busy ? 'Sending…' : 'Send invitation'}</EhrButton>
          </form>
          <ErrorBox message={error} />
          <div role="status">{notice ? <p className="m-0 text-body text-ink-2">{notice}</p> : null}</div>
          {team.error ? <ErrorBox message={team.error} /> : null}
          {team.value && team.value.members.length === 0 && team.value.invitations.length === 0
            ? <p className="m-0 text-caption text-ink-3">No one invited yet.</p> : null}
          {team.value && team.value.members.length > 0 ? (
            <ul aria-label="Team members" className="m-0 list-none divide-y divide-line p-0">
              {team.value.members.map(member => (
                <li key={member.membershipId} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span className="flex min-w-0 flex-col">
                    <span className="font-semibold break-words">{member.name || member.email || 'Team member'}</span>
                    <span className="text-[13px] text-ink-3 break-all">{ROLE_WORDS[member.roleCode] ?? 'Team member'}{member.email && member.name ? ` · ${member.email}` : ''}</span>
                  </span>
                  <span className="flex items-center gap-2 text-[13px] text-ink-3">
                    {member.joinedAt ? <span>Joined {dateText(member.joinedAt)}</span> : null}
                    {member.status === 'active' ? <Badge size="sm" tone="success">Joined</Badge> : <Badge size="sm" tone="neutral">Not active</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {/* Joining the group adds no one to a campaign: until a campaign admin adds them, a helper has none to register into. */}
          {team.value?.members.some(member => member.status === 'active' && member.roleCode === 'outreach_volunteer') ? (
            <p className="m-0 text-caption text-ink-3">Helpers who have joined must be added to a campaign before they can register people: open the campaign and press Add everyone who has joined.</p>
          ) : null}
          {team.value && team.value.invitations.length > 0 ? (
            <ul aria-label="Team invitations" className="m-0 list-none divide-y divide-line p-0">
              {team.value.invitations.map(invitation => {
                const status = INVITATION_STATUS[invitation.status] ?? { label: 'Status not known', tone: 'neutral' as const }
                return (
                  <li key={invitation.invitationId} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <span className="flex min-w-0 flex-col">
                      <span className="font-semibold break-words">{invitation.name}</span>
                      <span className="text-[13px] text-ink-3 break-all">{invitation.email}</span>
                    </span>
                    <span className="flex items-center gap-2 text-[13px] text-ink-3">
                      {invitation.status === 'pending' && invitation.expiresAt ? <span>Expires {dateText(invitation.expiresAt)}</span> : null}
                      <Badge size="sm" tone={status.tone}>{status.label}</Badge>
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : null}
        </div>
      </Card>
    </section>
  )
}

/**
 * What the page says as a registration is kept on this device: no connection, Health ID unavailable just now, or the
 * session ended before it could be sent. `durable`: whether it outlives this page; else only this page has it, and says so.
 */
export function queuedText(fullName: string, reason: WaitReason | 'session', durable = true): string {
  return `${queuedWhy(fullName, reason, durable)} ${CHECKS_AFTER_SENT}`
}

/** A registration kept on this device: its health checks can be recorded now, and go straight after it. */
export const CHECKS_AFTER_SENT = 'You can add their health checks now. They are sent after the registration.'

function queuedWhy(fullName: string, reason: WaitReason | 'session', durable: boolean): string {
  const saved = `${fullName}’s registration is saved on this ${durable ? 'device' : 'page only'}`
  const said = reason === 'session' ? `${saved}. It is sent once you are signed in again.`
    : reason === 'unavailable' ? `Health ID isn’t available right now. ${saved} and will be sent automatically.`
      : `No connection: ${saved}. It is sent when you are back online.`
  return durable ? said : `${said} Keep this page open until then.`
}

const registrations = (count: number) => `${count} registration${count === 1 ? '' : 's'}`
const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`

/**
 * What "Send now" did, in plain words: how many were sent, how many still wait and why, and how many Health ID refused.
 * `durable`: whether what waits outlives this page.
 */
export function queueSyncText({ sent, waiting, refused, reason, checksSent = 0, checksWaiting = 0, checksNotSent = 0, sensitiveSent = 0, sensitiveWaiting = 0, sensitiveNotSent = 0, sensitivePassed = 0 }:
Pick<QueueSyncResult, 'sent' | 'waiting' | 'refused' | 'reason'>
  & Partial<Pick<QueueSyncResult, 'checksSent' | 'checksWaiting' | 'checksNotSent' | 'sensitiveSent' | 'sensitiveWaiting' | 'sensitiveNotSent' | 'sensitivePassed'>>, durable = true): string {
  const said: string[] = []
  const why = reason === 'unavailable' ? ' because Health ID isn’t available right now'
    : reason === 'connection' ? ' because there is no connection' : reason === 'paused' ? ' because Outreach is paused right now' : ''
  if (sent > 0) said.push(`Sent ${registrations(sent)} to Health ID.`)
  if (waiting > 0 && reason === 'session') {
    said.push(`${registrations(waiting)} couldn’t be sent yet. Sign in again to send ${waiting === 1 ? 'it: it stays' : 'them: they stay'} on this device until then.`)
  } else if (waiting > 0) {
    said.push(`${registrations(waiting)} couldn’t be sent yet${why}. ${waiting === 1 ? 'It stays' : 'They stay'} on this device and will be tried again.`)
  }
  if (refused > 0) said.push(`${registrations(refused)} ${refused === 1 ? 'wasn’t' : 'weren’t'} accepted by Health ID: see below.`)
  if (checksSent > 0) said.push(`Sent health checks for ${people(checksSent)}.`)
  if (checksWaiting > 0 && reason === 'session') {
    said.push(`Health checks for ${people(checksWaiting)} couldn’t be sent yet. Sign in again to send them: they stay on this device until then.`)
  } else if (checksWaiting > 0) {
    said.push(`Health checks for ${people(checksWaiting)} couldn’t be sent yet${why}. They stay on this device and will be tried again.`)
  }
  if (checksNotSent > 0) said.push(`Health checks for ${people(checksNotSent)} couldn’t be sent: see below.`)
  if (sensitiveSent > 0) said.push(`Sent sensitive results for ${people(sensitiveSent)}.`)
  if (sensitiveWaiting > 0) {
    said.push(`Sensitive results for ${people(sensitiveWaiting)} couldn’t be sent yet${reason === 'session' ? '. Sign in again to send them: they stay on this device until then.'
      : `${why}. They stay on this device and will be tried again.`}`)
  }
  if (sensitiveNotSent > 0) said.push(`Sensitive results for ${people(sensitiveNotSent)} couldn’t be sent: see below.`)
  if (sensitivePassed > 0) said.push(`What you added to ${people(sensitivePassed)}’s sensitive results wasn’t saved: someone else has recorded another result since.`)
  const text = said.length > 0 ? said.join(' ') : NOTHING_WAITING
  return durable ? text : text.replaceAll('on this device', 'on this page')
}
/** Said only where all that is kept here could be read. */
export const NOTHING_WAITING = 'Nothing was waiting to be sent.'

/** What was cleared from this device past its 14 days: counts only, never whose. */
export function clearedText({ registrations: many, checks, sensitive }: ClearedCounts): string {
  const what = [many > 0 ? registrations(many) : '', checks > 0 ? `health checks for ${people(checks)}` : '', sensitive > 0 ? `sensitive results for ${people(sensitive)}` : ''].filter(Boolean)
  return `Health ID never took these in the 14 days they can stay on this device: ${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0]}. If you have them on paper, record them again.`
}

/** The same, on the page until it is read. */
export function OutreachClearedNote({ cleared, onRead }: { readonly cleared: ClearedCounts | null; readonly onRead: () => void }) {
  return cleared ? <div className="flex flex-col items-start gap-2">
    <Alert intent="warning" title="Removed from this device">{clearedText(cleared)}</Alert>
    <Button size="sm" onClick={onRead}>OK, I’ve read this</Button>
  </div> : null
}

/** Under a registration Health ID did not accept: its other results kept here can't go with it. */
export const MORE_RESULTS_NOT_SENT_REFUSED = 'More results: not sent (registration not accepted)'

/** What "Remove from this device" takes with a registration that was not accepted. */
export function removeText(checks: boolean, more: boolean): string {
  const its = [checks ? 'health checks' : '', more ? 'other results' : ''].filter(Boolean).join(' and ')
  return `Remove from this device${its ? `, with their ${its}` : ''}`
}

/** Asked before a registration takes what else was recorded with it. */
export function removeAskText(name: string, checks: boolean, more: boolean): string {
  return `${name}’s ${[checks ? 'health checks' : '', more ? 'other results' : ''].filter(Boolean).join(' and ')} on this device will be deleted too. This can’t be undone. Write them down first if you need them.`
}

/** The registration that health checks kept on this device are waiting for, when it is still on it. */
const waitingFor = (entry: PendingHealthChecks) => ('localCommandId' in entry.target ? entry.target.localCommandId : null)

/**
 * At a hospital's outreach team, what waits on this device is sent by the open page with signal. Where this member's
 * offline facts are not kept on this browser (no campaign list read, no offline app shell), the EHR can't open again
 * with no signal, and if its workspace locks while there is none, what is kept stays here until it opens again
 * (staff/App.tsx: SessionCheck's Try again).
 */
export const HOSPITAL_KEEP_OPEN = 'They are sent while this page is open and has signal. Keep this page open: with no signal, the EHR can’t be opened again until signal is back. If the workspace locks, what is saved here stays on this device: press Try again once you have signal.'

/**
 * The same, once this member's facts are kept on this browser and the offline app shell runs (Outreach.tsx
 * `opensOffline`): with no signal the EHR opens Outreach alone in "No signal" mode, for 24 hours after the session was
 * last checked here (offlineStart.ts, OfflineOutreach.tsx; owner, 14 December 2026).
 */
export const HOSPITAL_OPENS_OFFLINE = 'They are sent while the EHR is open and has signal. With no signal, opening the EHR on this browser opens Outreach only, for 24 hours after your session was last checked here, so you can keep registering. If the workspace locks, what is saved here stays on this device: press Try again once you have signal.'

/** Under a registration Health ID did not accept: its health checks kept here can't go with it. */
export const CHECKS_NOT_SENT_REFUSED = 'Health checks: not sent (registration not accepted)'

/** Health checks someone else's beat to Health ID, whose registration isn't in the list loaded on the page. */
export function openFromListText(name: string): string {
  return `To check them, open ${name || 'this person'}’s registration from the list below. Search for their name if it isn’t shown.`
}

/**
 * The registrations kept on this device, waiting for the network, or refused by Health ID once sent: "Send now", and
 * for a refused one what Health ID said and "Remove from this device". With them, the health checks kept on this device:
 * under their registration while it waits here, else on their own row ("{name}: health checks"), each with its badge.
 * Health checks that can't be sent where they are (their registration not accepted, or gone; refused; someone else's
 * first) can be shown, read only, to write down or move to the person's new registration (`onShowChecks`).
 */
export function OutreachQueuePanel({ entries, durable, syncing, offline = false, hospital = false, opensOffline = false, onSync, onDiscard, checks = [], onAddChecks, onOpenChecks,
  canOpenChecks, onShowChecks, onDiscardChecks, sensitive = [], showResults, unread, onPage = false }: {
  readonly entries: readonly PendingRegistration[]
  readonly durable: boolean
  /** Some of these are held by this page alone: never said to be saved on this device. */
  readonly onPage?: boolean
  readonly syncing: boolean
  /** "No signal" mode (OfflineOutreach.tsx): nothing can be sent until the session is read again, so no "Send now". */
  readonly offline?: boolean
  /**
   * A hospital's outreach team: what waits is sent by the open EHR, and its session check locks the open workspace when
   * it gets no answer. Said so.
   */
  readonly hospital?: boolean
  /**
   * With `hospital`: this member's offline facts are kept on this browser and the offline app shell runs, so with no
   * signal the EHR opens Outreach alone in "No signal" mode (for 24 hours after the session was last checked here).
   * Said so only then (HOSPITAL_OPENS_OFFLINE); otherwise that the EHR can't open again with no signal (HOSPITAL_KEEP_OPEN).
   */
  readonly opensOffline?: boolean
  readonly onSync: () => void
  /** Takes a registration off this device, with its health checks. */
  readonly onDiscard: (localCommandId: string) => void
  /** Health checks kept on this device. */
  readonly checks?: readonly PendingHealthChecks[]
  /** Opens Health checks for a registration still waiting here. */
  readonly onAddChecks?: (entry: PendingRegistration) => void
  /** Opens the registration whose health checks someone else's beat to Health ID, to check them (with signal only). */
  readonly onOpenChecks?: (entry: PendingHealthChecks) => void
  /** Whether that registration can be opened from here (it is in the list loaded); otherwise how to find it is said. */
  readonly canOpenChecks?: (entry: PendingHealthChecks) => boolean
  /** Shows health checks that can't be sent where they are, read only. */
  readonly onShowChecks?: (entry: PendingHealthChecks) => void
  readonly onDiscardChecks?: (entryId: string) => void
  /**
   * Sensitive results kept on this device (Health ID Outreach's own site), never values: under a registration's name only
   * "More results waiting to send"; counted only in their own list, which names nobody (the clinical lead's final check of
   * #399). Under one that was not accepted they can be shown, when asked for (clinical check of 28 December 2026).
   */
  readonly sensitive?: readonly PendingSensitiveTests[]
  /** Them, read only (SensitiveTests.tsx KeptResults). */
  readonly showResults?: (entry: PendingSensitiveTests) => ReactNode
  /** Some of what is kept here can't be read just now: a registration isn't removed then, as what else goes with it can't be said. */
  readonly unread?: boolean
}) {
  // Of the registrations not accepted: the one whose other results are shown, and the one asked about before it goes.
  const [shown, setShown] = useState('')
  const [asked, setAsked] = useState('')
  if (entries.length === 0 && checks.length === 0 && sensitive.length === 0) return null
  const queued = new Set(entries.map(entry => entry.localCommandId))
  const under = (entry: PendingRegistration) => checks.find(item => waitingFor(item) === entry.localCommandId)
  const own = checks.filter(item => !queued.has(waitingFor(item) ?? ''))
  const sensitiveUnder = (entry: PendingRegistration) => sensitive.find(item => 'localCommandId' in item.target && item.target.localCommandId === entry.localCommandId)
  const sensitiveOwn = sensitive.filter(item => !('localCommandId' in item.target && queued.has(item.target.localCommandId)))
  const waiting = entries.filter(entry => entry.state === 'waiting').length + checks.filter(item => checksSendable(item, entries)).length
    + sensitive.filter(item => sensitiveSendable(item, entries)).length
  const kinds = [entries.length > 0 ? 'registrations' : '', checks.length > 0 ? 'health checks' : '', sensitive.length > 0 ? 'results' : ''].filter(Boolean)
  const where = onPage ? 'not sent yet' : 'saved on this device'
  const what = `These ${kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}` : kinds[0]} haven’t`
  return (
    <section aria-labelledby="outreach-queue-heading">
      <Card>
        <CardHeader as="h2" icon={CloudOff} iconTone="warn" title={onPage ? 'Not sent yet' : 'Saved on this device'} titleId="outreach-queue-heading"
          description={durable
            ? `${what} reached Health ID yet. ${hospital ? (opensOffline ? HOSPITAL_OPENS_OFFLINE : HOSPITAL_KEEP_OPEN) : 'They are sent when you are back online, even after a reload.'} Send them within 14 days: after that they are deleted from this device. Signing out deletes them too, so send them before you sign out.`
            : `${what} reached Health ID yet. This browser can’t keep them after a reload: stay on this page until they are sent.`} />
        <div className="flex flex-col gap-3 p-5">
          {entries.length > 0 ? (
            <ul aria-label={`Registrations ${where}`} className="m-0 list-none divide-y divide-line p-0">
              {entries.map(entry => {
                const itsChecks = under(entry)
                const itsResults = sensitiveUnder(entry)
                const [isShown, isAsked] = [shown === entry.localCommandId, asked === entry.localCommandId]
                return (
                  <li key={entry.localCommandId} className="flex flex-col gap-1 py-2.5">
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold break-words">{entry.input.fullName}</span>
                      <Badge size="sm" tone={entry.state === 'refused' ? 'danger' : 'warn'}>{entry.state === 'refused' ? 'Not accepted' : 'Waiting to send'}</Badge>
                    </span>
                    <span className="text-[13px] text-ink-3">Saved {dateText(entry.savedAt)}</span>
                    {itsChecks ? <span className="text-[13px] text-ink-2">{entry.state === 'refused' ? CHECKS_NOT_SENT_REFUSED
                      : `Health checks: ${CHECKS_BADGE[itsChecks.state].label.toLowerCase()}`}</span> : null}
                    {itsResults ? <span className="text-[13px] text-ink-2">{entry.state === 'refused' ? MORE_RESULTS_NOT_SENT_REFUSED : moreResultsText(itsResults)}</span> : null}
                    {entry.state === 'refused' ? <>
                      <p role="alert" className="m-0 text-[13px] text-ink-2">{entry.refusal}</p>
                      <span className="flex flex-wrap gap-2">
                        {itsChecks && onShowChecks ? <Button size="sm" onClick={() => onShowChecks(itsChecks)}>Show health checks</Button> : null}
                        {itsResults && showResults ? <Button size="sm" aria-expanded={isShown} onClick={() => setShown(isShown ? '' : entry.localCommandId)}>
                          {isShown ? 'Hide other results' : 'Show other results'}</Button> : null}
                        {unread ? null : <Button size="sm" className="max-w-full !h-auto min-h-8 !shrink py-1.5 text-left !whitespace-normal" {...(itsChecks || itsResults ? { 'aria-expanded': isAsked } : {})}
                          onClick={() => { if (itsChecks || itsResults) setAsked(isAsked ? '' : entry.localCommandId); else onDiscard(entry.localCommandId) }}>
                          {removeText(Boolean(itsChecks), Boolean(itsResults))}</Button>}
                      </span>
                      {itsResults && isShown ? showResults?.(itsResults) : null}
                      {(itsChecks || itsResults) && isAsked && !unread ? <div className="flex flex-col items-start gap-2">
                        <Alert intent="warning">{removeAskText(entry.input.fullName, Boolean(itsChecks), Boolean(itsResults))}</Alert>
                        <span className="flex flex-wrap gap-2">
                          <Button size="sm" onClick={() => { setAsked(''); onDiscard(entry.localCommandId) }}>Yes, remove them</Button>
                          <Button size="sm" onClick={() => setAsked('')}>Keep them</Button>
                        </span>
                      </div> : null}
                    </> : null}
                    {onAddChecks && entry.state === 'waiting' ? <Button size="sm" className="self-start" onClick={() => onAddChecks(entry)}>
                      {itsChecks ? 'Open health checks' : 'Add health checks'}</Button> : null}
                  </li>
                )
              })}
            </ul>
          ) : null}
          {own.length > 0 ? (
            <ul aria-label={`Health checks ${where}`} className="m-0 list-none divide-y divide-line p-0">
              {own.map(item => (
                <li key={item.entryId} className="flex flex-col gap-1 py-2.5">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold break-words">{`${item.personName || 'Someone registered'}: health checks`}</span>
                    <Badge size="sm" tone={CHECKS_BADGE[item.state].tone}>{CHECKS_BADGE[item.state].label}</Badge>
                  </span>
                  <span className="text-[13px] text-ink-3">Saved {dateText(item.savedAt)}</span>
                  {item.state === 'clash' ? <>
                    <p className="m-0 text-[13px] text-ink-2">{checksClashText(item.personName)}</p>
                    {offline || !onOpenChecks
                      ? <p className="m-0 text-[13px] text-ink-2">Needs signal to check. Your typing stays on this device.</p>
                      : canOpenChecks && !canOpenChecks(item) ? <p className="m-0 text-[13px] text-ink-2">{openFromListText(item.personName)}</p>
                        : <Button size="sm" className="self-start" onClick={() => onOpenChecks(item)}>Open them</Button>}
                    {onShowChecks ? <Button size="sm" className="self-start" onClick={() => onShowChecks(item)}>Show health checks</Button> : null}
                  </> : null}
                  {item.state === 'refused' ? <>
                    <p role="alert" className="m-0 text-[13px] text-ink-2">{item.refusal}</p>
                    <span className="flex flex-wrap gap-2">
                      {onShowChecks ? <Button size="sm" onClick={() => onShowChecks(item)}>Show health checks</Button> : null}
                      {onDiscardChecks ? <Button size="sm" onClick={() => onDiscardChecks(item.entryId)}>Remove from this device</Button> : null}
                    </span>
                  </> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {sensitiveOwn.length > 0 ? (
            <ul aria-label={`Sensitive results ${where}`} className="m-0 list-none divide-y divide-line p-0">
              {sensitiveOwn.map(item => (
                <li key={item.entryId} className="flex flex-col gap-1 py-2.5">
                  <span className="font-semibold break-words">{sensitiveWaitingText(item)}</span>
                  <span className="text-[13px] text-ink-3">Saved {dateText(oldestTypedAt(item))}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {waiting > 0 && offline ? <p className="m-0 text-body text-ink-2">Needs signal to send. They are sent by themselves once you have signal.</p> : null}
          {waiting > 0 && !offline ? <EhrButton variant="secondary" busy={syncing} onClick={() => { if (!syncing) onSync() }}>{syncing ? 'Sending…' : 'Send now'}</EhrButton> : null}
        </div>
      </Card>
    </section>
  )
}

/**
 * For health checks shown read only: whether they were kept for a registration Health ID did not accept, and the
 * registrations still waiting on this device they can be moved to (none with health checks kept already, nor their own).
 */
export function keptChecksProps(entry: PendingHealthChecks, registrations: readonly PendingRegistration[], checks: readonly PendingHealthChecks[]): {
  registrationRefused: boolean
  moveTo: PendingRegistration[]
} {
  const own = waitingFor(entry)
  const withChecks = new Set(checks.map(waitingFor).filter((id): id is string => id !== null))
  return {
    registrationRefused: own !== null && registrations.some(registration => registration.localCommandId === own && registration.state === 'refused'),
    moveTo: registrations.filter(registration => registration.state === 'waiting' && registration.localCommandId !== own
      && !withChecks.has(registration.localCommandId)),
  }
}

/** Health checks kept on this device that someone else's beat to Health ID. */
export function checksClashText(name: string): string {
  return `Someone else saved health checks for ${name || 'this person'} before yours were sent. Open them to check, then save. Nothing was saved over theirs.`
}

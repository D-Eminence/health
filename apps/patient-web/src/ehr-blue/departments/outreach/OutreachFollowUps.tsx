import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { isHidApiError } from '@hid/http'
import { EhrSelect } from '@hid/ui/ehr'
import { ArrowLeft, ChevronDown, ChevronRight, CircleCheck, ClipboardList, RotateCcw } from 'lucide-react'
import { PageState } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader } from '../../../kasuwa/ui'
import { SAFEGUARDING_AGE } from '../../../outreachTerms'
import { staffApi, type OutreachCampaign, type OutreachFollowUp } from '../../../staff/api'
import { foundTarget, useRetryFocus } from '../../../routes/actionFocus'
import { useFocusById } from '../../../staff/focus'
import { DeptPage } from '../parts/DeptPage'
import { DeptFacts } from '../parts/DeptRecord'
import { countText, dateText } from '../parts/format'
import { FollowUpTests } from './FollowUpTests'
import { FOLLOW_UP_NOT_RECORDED, FOLLOW_UP_RECORDED, followUpMissing, followUpText, type FollowUpStanding } from './followUpWords'
import { noConnection, noConnectionAtAll } from './offlineQueue'
import { useLeaveGuard, type LeaveGuard } from './outreachHistory'
import { ErrorBox, OutreachField, phoneText } from './outreachParts'
import { campaignHasEnded, knownEndedCampaign, noteFollowUpsNotServed, noteFollowUpsServed } from './outreachServed'
import { keepsSensitiveHere, moreResultsText, type PendingSensitiveTests } from './sensitiveQueue'
import { SENSITIVE_NOT_OPENED } from './SensitiveTests'
import { unsavedSensitiveTests } from './tabMemory'

/*
 * "Follow-up needed" (hid-system#447): the people whose reactive or positive result is saved with its follow-up not
 * recorded yet (the result given in person, post-test counselling, where they were referred). Nothing left empty stops a
 * save (the owner's decision of 17 Dec 2026), so this list is what keeps such a result from being forgotten.
 *
 * The rules agreed with the backend (hid-system docs/INTERFACE_CONTRACT.md 48.8.1):
 * - The list never says which test, the result, or how many: it may be open on a phone in a crowd. The person's own page
 *   shows that, to those who may read it. "Follow-up not recorded" is said only here, never on a card or beside a name in
 *   the registrations, where it would say a result was reactive.
 * - Online only: read when a person opens the list or asks for it again, never on a timer or after a save, and never tried
 *   again by itself. It stays in this page's memory while the list, or someone opened from it, is on screen, and is let go
 *   when they leave it. Never on the device, in telemetry or in an export, and not in "No signal" mode.
 * - Offered only to a membership that may read sensitive results, and not for a while once Outreach has answered 404 (an
 *   Outreach before it; outreachServed.ts).
 * - A person recorded here leaves the list at once by what the save answered, with no read of the list.
 * - Results still on this phone aren't on Health ID's list yet, so while there are any, or the phone can't be read, it
 *   never says that no one is waiting.
 * - Outreach lists the people in campaigns this membership is in, and the people in no campaign. The page says so, and
 *   offers no campaign the membership isn't in: it would answer that no one is waiting when it can't say.
 */

export const FOLLOW_UPS_TITLE = 'Follow-up needed'
/** The list's first line (Lane D, 28 December 2026), as every sentence of hers below. */
export const FOLLOW_UPS_ABOUT = 'Open each person, do what is missing, then record it.'
/** Under it (Lane D, 1 January 2027): who waits longest comes first. */
export const FOLLOW_UPS_TODAY = 'Some people need care the same day. Look at the newest ones too: they are at the end.'
export const FOLLOW_UPS_SCOPE = 'It shows people in the campaigns you are in, and people in no campaign.'
export const FOLLOW_UPS_ALL = 'Everyone you can see'
/** Never "No one is waiting": someone in a campaign this membership isn't in may be. */
export const FOLLOW_UPS_NO_ONE = 'No one you can see is waiting'
export const FOLLOW_UPS_NONE = 'Everyone this list can show you has their follow-up recorded.'
/** With one campaign chosen: others may be waiting in another. */
export const FOLLOW_UPS_NO_ONE_HERE = 'No one you can see in this campaign is waiting'
/** Everyone left the list by what was recorded here since it was read: others may have been added, and only a new read can say. */
export const FOLLOW_UPS_NONE_LEFT = 'No one is left on this list'
export const FOLLOW_UPS_NONE_LEFT_HERE = 'No one in this campaign is left on this list'
export const FOLLOW_UPS_CHECK_AGAIN = 'Press Refresh to see if anyone else is waiting.'
/** While this phone holds sensitive results not sent yet: whose they are, and what they say, isn't said. */
export const FOLLOW_UPS_ON_PHONE = 'Results still on this phone aren’t on this list yet. Send them, then press Refresh.'
/** The phone's own storage can't be read, or hasn't answered yet. */
export const FOLLOW_UPS_PHONE_UNREAD = 'We couldn’t check this phone for results that aren’t sent yet.'
/** Never while this phone holds results not sent yet or can't be read, or has held some since the list was read: someone may be missing then. */
export const FOLLOW_UPS_END = 'Everyone you can see who is waiting is shown.'
export const FOLLOW_UPS_END_HERE = 'Everyone you can see who is waiting in this campaign is shown.'
export const FOLLOW_UPS_PRIVATE = 'Keep this list private. Don’t leave it open where other people can see your screen.'
export const FOLLOW_UPS_BUSY = 'Many people are opening this list right now. Try again in a moment.'
/**
 * Any other 503. The gateway answers Outreach's own OUTREACH_FOLLOW_UPS_BUSY as 503 UPSTREAM_UNAVAILABLE, the same as when
 * Outreach is down, so both reasons are allowed for.
 */
export const FOLLOW_UPS_UNAVAILABLE = 'This list can’t be opened right now. Many people may be opening it at once. Try again in a moment.'
/** An answer that took too long, on signal that may be fine: never called "needs signal". */
export const FOLLOW_UPS_SLOW = 'This list is taking too long to load. Try again in a moment.'
export const FOLLOW_UPS_NEED_SIGNAL = 'This list needs signal. It is never kept on this device. Try again when there is signal.'
export const FOLLOW_UPS_NOT_SERVED = 'This list isn’t available yet.'
export const FOLLOW_UPS_NOT_ALLOWED = 'Your role can’t open this list. Ask your clinical lead.'
export const FOLLOW_UPS_CHANGED = 'This list has changed. Press Refresh to read it again.'
export const FOLLOW_UPS_FAILED = 'This list could not be loaded. Please try again.'
/** A person whose registration is gone, or whose details were deleted, while they were open. */
export const FOLLOW_UP_GONE = 'Registration not available'
/** Their results can't be opened (403): this membership can't open the list any more either. */
export const FOLLOW_UP_NOT_ALLOWED = 'Results not available'
export const FOLLOW_UP_LEAVE = 'You have a follow-up that isn’t saved. Leave anyway?'
export const FOLLOW_UP_SCREEN = 'Check that no one else can see your screen.'
export const FOLLOW_UP_CALL = 'If you call, don’t mention a test or a result: someone else may be listening. Ask to meet them, and give the result in person and in private.'
export const FOLLOW_UP_UNDER_18 = 'They are under 18. Follow your facility’s safeguarding policy before anyone is told.'
/** Under it: the parent or guardian saved with the result. */
export const agreedByText = (name: string) => `Who agreed: ${name}, their parent or legal guardian.`

/** Why the list could not be read, in fixed words. */
export function followUpsProblem(caught: unknown): string {
  if (noConnectionAtAll(caught)) return FOLLOW_UPS_NEED_SIGNAL
  if (noConnection(caught)) return FOLLOW_UPS_SLOW
  if (!isHidApiError(caught)) return FOLLOW_UPS_FAILED
  if (caught.status === 404) return FOLLOW_UPS_NOT_SERVED
  if (caught.status === 403) return FOLLOW_UPS_NOT_ALLOWED
  if (caught.status === 503) return caught.code === 'OUTREACH_FOLLOW_UPS_BUSY' ? FOLLOW_UPS_BUSY : FOLLOW_UPS_UNAVAILABLE
  if (caught.code === 'OUTREACH_LIST_CURSOR_INVALID') return FOLLOW_UPS_CHANGED
  return FOLLOW_UPS_FAILED
}

/** The list as read: in this page's memory only. */
interface FollowUpsRead {
  /** The campaign it was read for ('': everyone). */
  readonly campaignId: string
  /** Null until read. */
  readonly items: readonly OutreachFollowUp[] | null
  /** Everyone waiting, not only those read so far. */
  readonly total: number
  readonly nextCursor: string | null
  /** Whether anyone left the list by what was recorded here since it was read. */
  readonly recorded: boolean
  /** Whether this phone held results not sent when it was read, or has since: they may be missing from it, once sent too. */
  readonly behind: boolean
  readonly loading: 'list' | 'more' | null
  /** Why the last read failed, and which one. */
  readonly problem: { readonly of: 'list' | 'more'; readonly text: string } | null
}
const NOTHING_READ: FollowUpsRead = { campaignId: '', items: null, total: 0, nextCursor: null, recorded: false, behind: false, loading: null, problem: null }

export interface FollowUpList extends FollowUpsRead {
  /** Reads the list from its start, everyone's or one campaign's. */
  readonly read: (campaignId: string) => Promise<void>
  /** Reads the next page: how many were added and whether that was the last, or null when it could not be read. */
  readonly more: () => Promise<{ readonly added: number; readonly end: boolean } | null>
  /** Where a person's own page just said their follow-up stands (nothing needed: they leave the list). */
  readonly settle: (item: OutreachFollowUp, standing: FollowUpStanding) => void
  /** Their results were refused (403), so the list isn't this membership's to see any more: no one's name stays. */
  readonly refuse: () => void
}

/**
 * The list for the working facility, kept while `open` (the list, or someone opened from it, is on screen) and then let go.
 * `unsent`: this phone holds sensitive results not sent yet.
 */
export function useFollowUpList(facilityId: string | undefined, open: boolean, unsent: boolean): FollowUpList {
  const [state, setState] = useState<FollowUpsRead>(NOTHING_READ)
  const heldHere = useRef(unsent)
  heldHere.current = unsent
  const latest = useRef(state)
  latest.current = state
  const request = useRef<AbortController | null>(null)
  // Who was settled while a read is on its way: its answer may be from before their save, and never puts them back.
  const meanwhile = useRef(new Map<string, FollowUpStanding>())
  // Who left the list as it is now, by what was recorded here: only they are put back when a slip is put right. A save
  // answered late, once another list is on screen, is never someone added to that one.
  const left = useRef(new Map<string, OutreachFollowUp>())
  const forget = useCallback(() => {
    request.current?.abort()
    request.current = null
    left.current = new Map()
    setState(NOTHING_READ)
  }, [])
  useEffect(() => (open ? forget : undefined), [open, facilityId, forget])
  const isRead = state.items !== null
  useEffect(() => { if (unsent && isRead) setState(current => (current.behind ? current : { ...current, behind: true })) }, [unsent, isRead])

  const ask = useCallback(async (campaignId: string, before: string | undefined) => {
    if (!facilityId) return null
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    meanwhile.current = new Map()
    try {
      const page = await staffApi.outreachFollowUps(facilityId, { ...(campaignId ? { campaignId } : {}), ...(before ? { before } : {}) }, controller.signal)
      if (controller.signal.aborted) return null
      noteFollowUpsServed()
      const items = page.items.flatMap(item => {
        const standing = meanwhile.current.get(item.caseId)
        if (!standing) return [item]
        if (standing.needed) return [{ ...item, missing: standing.missing }]
        left.current.set(item.caseId, item)
        return []
      })
      return { ...page, items, total: Math.max(items.length, page.total - (page.items.length - items.length)) }
    } catch (caught) {
      if (controller.signal.aborted) return null
      const status = isHidApiError(caught) ? caught.status : 0
      if (status === 404) noteFollowUpsNotServed()
      const problem = { of: before ? 'more' : 'list', text: followUpsProblem(caught) } as const
      // No longer allowed, or no longer served: no one's name stays on screen.
      if (status === 401 || status === 403 || status === 404) setState({ ...NOTHING_READ, campaignId, problem: { ...problem, of: 'list' } })
      else setState(current => ({ ...current, loading: null, problem }))
      return null
    }
  }, [facilityId])

  const read = useCallback(async (campaignId: string) => {
    // What was read stays on screen while it is read again, but never another campaign's.
    setState(current => ({ ...(current.campaignId === campaignId ? current : NOTHING_READ), campaignId, loading: 'list', problem: null }))
    if (latest.current.campaignId !== campaignId) left.current = new Map()
    const held = heldHere.current
    const page = await ask(campaignId, undefined)
    if (!page) return
    // The list is new: only those who left it while it was read have left this one.
    left.current = new Map([...left.current].filter(([caseId]) => meanwhile.current.has(caseId)))
    setState({ campaignId, items: page.items, total: page.total, nextCursor: page.nextCursor ?? null, recorded: left.current.size > 0, behind: held || heldHere.current, loading: null, problem: null })
  }, [ask])

  const more = useCallback(async () => {
    const { campaignId, nextCursor, loading } = latest.current
    if (!nextCursor || loading) return null
    setState(current => ({ ...current, loading: 'more', problem: null }))
    const page = await ask(campaignId, nextCursor)
    if (!page) return null
    const held = new Set((latest.current.items ?? []).map(item => item.caseId))
    const added = page.items.filter(item => !held.has(item.caseId))
    // A cursor that does not move on would offer the same page for ever.
    const next = page.nextCursor && page.nextCursor !== nextCursor ? page.nextCursor : null
    // Someone recorded while this was read may still be counted in it.
    const recorded = [...meanwhile.current.values()].some(standing => !standing.needed)
    setState(current => {
      const items = [...(current.items ?? []), ...added]
      return { ...current, items, total: Math.max(items.length, recorded ? Math.min(page.total, current.total) : page.total), loading: null, problem: null, nextCursor: next }
    })
    return { added: added.length, end: next === null }
  }, [ask])

  const settle = useCallback((item: OutreachFollowUp, standing: FollowUpStanding) => {
    const { caseId } = item
    meanwhile.current.set(caseId, standing)
    const listed = latest.current.items?.find(other => other.caseId === caseId)
    const back = left.current.get(caseId)
    if (!listed && !(standing.needed && back)) return
    if (standing.needed) left.current.delete(caseId)
    else left.current.set(caseId, listed!)
    const change = (current: FollowUpsRead): FollowUpsRead => {
      if (!current.items) return current
      const others = current.items.filter(other => other.caseId !== caseId)
      if (!standing.needed) return { ...current, items: others, total: Math.max(others.length, current.total - (current.items.length - others.length)), recorded: true }
      const items = [...others, { ...(listed ?? back)!, missing: standing.missing }].sort((one, other) => one.waitingSince.localeCompare(other.waitingSince))
      return { ...current, items, total: Math.max(items.length, current.total + items.length - current.items.length), recorded: left.current.size > 0 }
    }
    latest.current = change(latest.current)
    setState(change)
  }, [])

  const refuse = useCallback(() => {
    forget()
    setState(current => ({ ...current, problem: { of: 'list', text: FOLLOW_UPS_NOT_ALLOWED } }))
  }, [forget])

  return { ...state, read, more, settle, refuse }
}

/**
 * Whether this phone keeps sensitive results not sent yet for this account and group, asked of its own storage: null while
 * that hasn't answered, and where it can't be read. `waiting`: those the page knows of, a new list each time it is read.
 */
export function usePhoneResults(accountId: string | undefined, facilityId: string | undefined, open: boolean, waiting: readonly PendingSensitiveTests[]): { readonly held: boolean | null; readonly check: () => void } {
  // With whose it was: another account's or group's answer says nothing about this one.
  const [answered, setAnswered] = useState<{ readonly whose: string; readonly held: boolean | null } | null>(null)
  const whose = `${accountId ?? ''} ${facilityId ?? ''}`
  const asked = useRef(0)
  const check = useCallback(() => {
    asked.current += 1
    const turn = asked.current
    if (!accountId || !facilityId) return
    void keepsSensitiveHere(accountId, facilityId).then(held => { if (turn === asked.current) setAnswered({ whose, held }) })
  }, [accountId, facilityId, whose])
  useEffect(() => { if (open) check() }, [open, waiting, check])
  useEffect(() => () => { asked.current += 1 }, [])
  // Nothing is kept here for a membership that only reads.
  return { held: accountId && facilityId ? (answered?.whose === whose ? answered.held : null) : false, check }
}

/** The way in, on Outreach's own page: it says nothing about anyone, and how many wait is not read until it is opened. */
export function FollowUpsLink({ onOpen, className }: { readonly onOpen: () => void; readonly className?: string }) {
  return (
    <Card as="div" className={className}>
      <button type="button" id="outreach-follow-ups-open" onClick={onOpen}
        className="flex w-full cursor-pointer items-center gap-3 rounded-[inherit] border-0 bg-transparent px-5 py-3.5 text-left text-ink hover:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring-color)]">
        <ClipboardList className="size-5 shrink-0 text-brand-ink" aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-semibold">{FOLLOW_UPS_TITLE}</span>
          <span className="text-[0.8125rem] text-ink-2">See who still has something to be recorded after a test.</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-ink-3" aria-hidden />
      </button>
    </Card>
  )
}

const personOpenId = (caseId: string) => `outreach-follow-up-${caseId}-open`
const ageOf = (item: OutreachFollowUp) => (item.ageYears === null || item.ageYears === undefined ? 'Age not recorded' : countText(item.ageYears, 'year'))
const nameOf = (item: OutreachFollowUp) => item.fullName?.trim() || 'Name not recorded'

const COUNT_LINE_ID = 'outreach-follow-ups-count'
/** Where focus goes once "Try again" has read the list. */
const COUNT_LINE = foundTarget(() => document.getElementById(COUNT_LINE_ID))

/** The list: who is waiting, since when, and what is still to be recorded. Never a test, a result, how many, or a phone number. */
export function OutreachFollowUpsPage({ list, unsent, unread, onRead, onPhone, campaigns, onOpen, onBack }: {
  readonly list: FollowUpList
  /** This phone holds sensitive results not sent yet, whoever they are for. */
  readonly unsent: boolean
  /** Whether it does isn't known: its storage can't be read, or hasn't answered yet. */
  readonly unread: boolean
  /** Told each time the list is asked for again: the phone is looked at again then too. */
  readonly onRead: () => void
  /** Those it holds for a registration, by its id: said beside the name as on its card in the registrations. */
  readonly onPhone: ReadonlyMap<string, PendingSensitiveTests>
  /** The campaigns this membership is in (or may be: their members couldn't be read), to look at one campaign's people. */
  readonly campaigns: readonly OutreachCampaign[]
  /** Opens a person; focus comes back to the button named. */
  readonly onOpen: (item: OutreachFollowUp, returnFocus: string) => void
  readonly onBack: () => void
}) {
  const focus = useFocusById()
  const [said, setSaid] = useState('')
  // "Show more" was pressed until no one else was left.
  const [ended, setEnded] = useState(false)
  const { button, retry } = useRetryFocus(COUNT_LINE)
  const { items, total, loading, problem, campaignId } = list
  const read = (of: string) => { onRead(); setSaid(''); setEnded(false); return list.read(of) }
  const refresh = () => { if (!loading) void read(campaignId) }
  const none = items?.length === 0 && !list.nextCursor
  // Nobody was on it, and it is being read again or couldn't be: who is waiting now isn't known, so nothing is said of it.
  const unknown = items === null || (none && (loading === 'list' || problem?.of === 'list'))
  // With one campaign chosen, all of these are about its people only.
  const nobody = list.recorded ? (campaignId ? FOLLOW_UPS_NONE_LEFT_HERE : FOLLOW_UPS_NONE_LEFT) : campaignId ? FOLLOW_UPS_NO_ONE_HERE : FOLLOW_UPS_NO_ONE
  // What this phone holds, or may hold, and the list doesn't: with any of it, no one is said not to be waiting.
  const beside = unsent ? FOLLOW_UPS_ON_PHONE : unread ? FOLLOW_UPS_PHONE_UNREAD : list.behind ? FOLLOW_UPS_CHECK_AGAIN : null
  const noOne = beside ?? `${nobody}.`
  // Nothing more to show, but Outreach counts more than are shown: someone was added before where this list had got to.
  const short = items !== null && !none && !list.nextCursor && items.length < total
  const count = `${total === 1 ? '1 person is' : `${total} people are`} waiting${campaignId ? ' in this campaign' : ''}.`
  const more = async () => {
    if (loading) return
    setSaid('')
    const answer = await list.more()
    // "Show more" may be gone: with the whole list when it was refused, or with no one else left to show.
    if (!answer) { focus(['outreach-follow-ups-more', 'outreach-follow-ups-body'], true); return }
    if (answer.added > 0) setSaid(`${countText(answer.added, 'more person', 'more people')} added below.`)
    if (answer.end) { setEnded(true); focus(['outreach-follow-ups-end', COUNT_LINE_ID]) }
  }
  return (
    <DeptPage title={FOLLOW_UPS_TITLE} description={FOLLOW_UPS_ABOUT} onBack={onBack}
      primaryAction={<Button icon={RotateCcw} aria-busy={loading === 'list' || undefined} aria-disabled={loading !== null || undefined}
        className="hid-ehr-dept-outreach-unavailable" onClick={refresh}>Refresh</Button>}>
      <div className="flex flex-col gap-4">
        <p className="m-0 text-body font-medium text-ink">{FOLLOW_UPS_TODAY}</p>
        <p className="m-0 text-body text-ink-2">{FOLLOW_UPS_SCOPE} {FOLLOW_UPS_PRIVATE}</p>
        {campaigns.length > 1 || campaignId ? (
          <div className="@xl:max-w-sm">
            <OutreachField id="outreach-follow-ups-campaign" label="Campaign">
              <EhrSelect id="outreach-follow-ups-campaign" value={campaignId} onChange={event => void read(event.target.value)}>
                <option value="">{FOLLOW_UPS_ALL}</option>
                {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
              </EhrSelect>
            </OutreachField>
          </div>
        ) : null}
        {/* Mounted throughout, so how many wait, or that no one does (drawn below), is announced once read. */}
        <p role="status" id={COUNT_LINE_ID} tabIndex={-1} className={none ? 'sr-only' : 'm-0 text-body font-medium text-ink outline-none'}>
          {unknown || loading === 'list' ? '' : none ? noOne : count}</p>
        {!unknown && problem?.of === 'list' ? <Alert intent="error" title="Couldn’t refresh this list">{problem.text}</Alert> : null}
        {!unknown && !none && beside ? <Alert intent="info" live={false}>{beside}</Alert> : null}
        <div id="outreach-follow-ups-body" tabIndex={-1} className="outline-none">
        <PageState loading={loading === 'list'} error={unknown && problem ? problem.text : null} hasData={!unknown} what="this list"
          onRetry={() => retry(() => read(campaignId))} retryRef={button}
          empty={!none ? null : beside ? { icon: ClipboardList, title: noOne }
            : { icon: CircleCheck, title: nobody, description: list.recorded ? FOLLOW_UPS_CHECK_AGAIN : campaignId ? undefined : FOLLOW_UPS_NONE }}>
          <ul aria-label="People waiting for a follow-up" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
            {(items ?? []).map(item => {
              const campaign = campaigns.find(other => other.id === item.campaignId)
              const here = onPhone.get(item.caseId)
              return (
                <li key={item.caseId} className="flex min-w-0 overflow-hidden rounded-2xl bg-surface shadow-[var(--shadow-card)] ring-1 ring-line">
                  <button type="button" id={personOpenId(item.caseId)} onClick={() => onOpen(item, personOpenId(item.caseId))}
                    className="flex w-full cursor-pointer flex-col gap-1.5 border-0 bg-transparent p-4 text-left text-ink transition-colors hover:bg-subtle active:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring-color)] sm:p-5">
                    <span className="text-[1.125rem] font-semibold leading-tight break-words">{nameOf(item)}</span>
                    <span className="text-[0.875rem] text-ink-2">{ageOf(item)}{campaign ? ` · ${campaign.name}` : ''}</span>
                    <Badge size="sm" tone="warn" className="self-start">{FOLLOW_UP_NOT_RECORDED}</Badge>
                    <span className="text-[0.875rem] text-ink">{followUpText(followUpMissing(item.missing))}</span>
                    {here ? <span className="text-[0.8125rem] text-ink-2">{moreResultsText(here)}</span> : null}
                    <span className="mt-2 border-t border-line pt-2 text-[0.8125rem] text-ink-3 tabular">On this list since {dateText(item.waitingSince)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </PageState>
        </div>
        {items !== null && list.nextCursor ? (
          <div className="flex flex-col items-start gap-2">
            {items.length === 0 ? <p className="m-0 text-body text-ink-2">Everyone shown here has been recorded. Show more to see who else is waiting.</p> : null}
            <Button id="outreach-follow-ups-more" icon={ChevronDown} className="hid-ehr-dept-outreach-unavailable" aria-busy={loading === 'more' || undefined}
              aria-disabled={loading !== null || undefined} onClick={() => void more()}>
              {loading === 'more' ? 'Loading more…' : 'Show more'}</Button>
            {problem?.of === 'more' ? <Alert intent="error" live={false}>{problem.text}</Alert> : null}
          </div>
        ) : (short || (ended && !beside)) && !none && items !== null ? <p id="outreach-follow-ups-end" tabIndex={-1} className="m-0 text-body text-ink-2 outline-none">{short ? FOLLOW_UPS_CHANGED : campaignId ? FOLLOW_UPS_END_HERE : FOLLOW_UPS_END}</p> : null}
        <p role="status" className="sr-only">{said || (problem?.of === 'more' ? problem.text : '')}</p>
      </div>
    </DeptPage>
  )
}

/** How long after a tap on the phone number the page may be left for the call without being asked about it. */
const CALLING_MS = 2000

/**
 * One person opened from the list: who they are and how to reach them, and the follow-up still to be recorded. Opened by
 * their registration's id, so it works for anyone on the list, not only the registrations loaded on Outreach's page.
 */
export function OutreachFollowUpPerson({ facilityId, item, sex, campaign, canWrite, mayCorrectEnded, canOpenRegistration, unsent, unread, onStanding, onNotAllowed, onBack, leaveRef }: {
  readonly facilityId: string
  /** The person as the list answered them. */
  readonly item: OutreachFollowUp
  /** As registered, when Outreach's page holds their registration: the list doesn't say it. */
  readonly sex?: string
  readonly campaign: OutreachCampaign | undefined
  /** outreach.sensitive-test.write: otherwise the results are read only. */
  readonly canWrite: boolean
  /** outreach.campaign.write: saved results may be corrected after the campaign's end too (48.9). */
  readonly mayCorrectEnded: boolean
  /** Whether this membership can open their registration, where a wrong result is corrected. */
  readonly canOpenRegistration: boolean
  /** This phone holds results for them that were not sent. */
  readonly unsent: boolean
  /** Whether it does isn't known: its storage can't be read, or hasn't answered yet. */
  readonly unread: boolean
  readonly onStanding: (standing: FollowUpStanding) => void
  readonly onNotAllowed: () => void
  readonly onBack: () => void
  readonly leaveRef: MutableRefObject<LeaveGuard | null>
}) {
  const [unsaved, setUnsaved] = useState(false)
  const [guardians, setGuardians] = useState<readonly string[]>([])
  // Their registration is gone, or its details were deleted, since the list was read: they leave it, and this page too. So
  // they do when their results can't be opened any more: no name or number stays with someone who may not see them.
  const [gone, setGone] = useState<{ readonly title: string; readonly text: string } | null>(null)
  const goFrom = (title: string, text: string) => { setGone({ title, text }); focus('outreach-follow-up-gone') }
  const focus = useFocusById()
  // Signing out and closing the page ask first too; a tap on the phone number, which some phones take for leaving, doesn't.
  const calling = useRef(-Infinity)
  const asks = unsaved && !gone
  useEffect(() => {
    unsavedSensitiveTests.current = asks
    if (!asks) return undefined
    const warn = (event: BeforeUnloadEvent) => {
      if (performance.now() - calling.current < CALLING_MS) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => { window.removeEventListener('beforeunload', warn); unsavedSensitiveTests.current = false }
  }, [asks])
  const leave = (go: () => void) => { if (!asks || window.confirm(FOLLOW_UP_LEAVE)) go() }
  useLeaveGuard(leaveRef, leave)
  const back = () => leave(onBack)
  const backLabel = 'Back to Follow-up needed'
  if (gone) {
    return (
      <DeptPage title={gone.title} onBack={back} backLabel={backLabel}>
        <div id="outreach-follow-up-gone" tabIndex={-1} className="flex flex-col gap-4 outline-none">
          <ErrorBox message={gone.text} />
          <Button icon={ArrowLeft} className="self-start" onClick={back}>{backLabel}</Button>
        </div>
      </DeptPage>
    )
  }
  // A number a phone can call; one Outreach sends masked, or none, is only said.
  const calls = /^\+?\d{7,15}$/.test(item.phone ?? '')
  const ended = !mayCorrectEnded && (campaignHasEnded(campaign) || (item.campaignId !== null && item.campaignId !== undefined && knownEndedCampaign(item.campaignId)))
  return (
    <DeptPage title={nameOf(item)} description={FOLLOW_UP_SCREEN} onBack={back} backLabel={backLabel}>
      <div className="flex flex-col gap-4">
        {typeof item.ageYears === 'number' && item.ageYears < SAFEGUARDING_AGE ? (
          <Alert intent="warning" live={false} title={FOLLOW_UP_UNDER_18}>
            {guardians.length ? guardians.map(name => <p key={name} className="m-0">{agreedByText(name)}</p>) : null}</Alert>
        ) : null}
        <Card>
          <CardHeader as="h2" title="Registration" />
          <div className="flex flex-col gap-3 p-5">
            <DeptFacts facts={[
              { label: 'Age', value: ageOf(item) },
              { label: 'Campaign', value: item.campaignId ? campaign?.name ?? 'A campaign not listed here' : 'No campaign' },
              { label: 'On this list since', value: dateText(item.waitingSince) },
              { label: 'Phone number', value: calls ? <a href={`tel:${item.phone}`} onClick={() => { calling.current = performance.now() }} className="font-medium text-brand-ink underline underline-offset-2">{phoneText(item.phone)}</a> : phoneText(item.phone) },
            ]} />
            {item.phone ? <p className="m-0 text-body text-ink">{FOLLOW_UP_CALL}</p> : null}
          </div>
        </Card>
        <FollowUpTests facilityId={facilityId} caseId={item.caseId} campaignId={item.campaignId ?? undefined} sex={sex} ageYears={item.ageYears ?? undefined} canWrite={canWrite} ended={ended}
          canOpenRegistration={canOpenRegistration} unsent={unsent} unread={unread} onStanding={onStanding} onGuardians={setGuardians} onUnsaved={setUnsaved}
          onGone={text => { goFrom(FOLLOW_UP_GONE, text); onStanding(FOLLOW_UP_RECORDED) }}
          onNotAllowed={notSaved => { goFrom(FOLLOW_UP_NOT_ALLOWED, notSaved ? `${SENSITIVE_NOT_OPENED} ${notSaved}` : SENSITIVE_NOT_OPENED); onNotAllowed() }} />
        <Button icon={ArrowLeft} className="self-start" onClick={back}>{backLabel}</Button>
      </div>
    </DeptPage>
  )
}

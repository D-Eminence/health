import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { EhrButton } from '@hid/ui/ehr'
import { isHidApiError } from '@hid/http'
import { ChevronRight, CircleCheck, Megaphone, Plus, RotateCcw, Search, UserPlus, Users } from 'lucide-react'
import { PageState } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, cx, FilterTabs, Input } from '../../../kasuwa/ui'
import { staffApi, type OutreachCampaign, type OutreachCase, type OutreachFollowUp, type OutreachOrganiserStatus } from '../../../staff/api'
import { useStaff } from '../../../staff/App'
import { useFocusById } from '../../../staff/focus'
import { focusLost } from '../../../pageFocus'
import { NO_OUTREACH } from '../../../staff/refusedWork'
import { useDeptAccess } from '../parts/access'
import { DeptPage, DeptUnavailable } from '../parts/DeptPage'
import { dateText, matchesSearch } from '../parts/format'
import { useFacilityRead } from '../parts/useFacilityRead'
import { OutreachCampaignNew } from './OutreachCampaignNew'
import { CampaignMembersRead, OutreachCampaignView } from './OutreachCampaignView'
import { OutreachCaseView } from './OutreachCaseView'
import { CaseCard, ShowMore, useOutreachCases, type AgeNow, type CasesRead } from './OutreachCaseList'
import { OutreachNumbers, useOutreachTotals, type OutreachTotals } from './outreachNumbers'
import { GetHealthIdNow } from './GetHealthIdNow'
import { OutreachExport } from './OutreachExport'
import { FollowUpsLink, OutreachFollowUpPerson, OutreachFollowUpsPage, useFollowUpList, usePhoneResults } from './OutreachFollowUps'
import { ContinueRegistration, OutreachNew, type CaseAttempt, type OutreachDeviceQueue, type OutreachGroupForm } from './OutreachNew'
import { isOrganiser, isOutreachGroup, keptChecksProps, OutreachGroupBanner, OutreachQueuePanel, OutreachTeam, queuedText, queueSyncText } from './outreachGroup'
import { mayExportRegistrations } from './outreachRoles'
import { OutreachClearedNote } from './OutreachClearedNote'
import { checksSendable, claimSend, noConnection, useOutreachQueue, type PendingHealthChecks, type PendingRegistration, type QueueSyncResult } from './offlineQueue'
import type { PendingSensitiveTests } from './sensitiveQueue'
import { caseMadeFor } from './sentRegistrations'
import { showKeptResults } from './SensitiveTests'
import { checksMovedText, KeptHealthChecksPage, leaveHealthChecks, PendingHealthChecksPage, sensitiveKeptOnThisSite, sensitiveOfferedFor } from './HealthChecks'
import { keptCampaign, offlineStartFor, outreachSnapshotOf, readOutreachSnapshot, saveOutreachSnapshot } from './offlineStart'
import { savedPerson, type SavedPerson } from './nextPerson'
import { campaignHasEnded, noteOutreachRegistrations, outreachServed } from './outreachServed'
import { historyEntryOf, markHistoryEntry, newHistoryEntry, pushHistoryEntry, type LeaveGuard } from './outreachHistory'
import { NO_SIGNAL_DEVICE_TEXT, NoSignalBanner, readFailedForLackOfNetwork } from './noSignal'
import { offlineShellAtStart } from '../../../productHostname'
import {
  campaignOpenNow, CAMPAIGNS_NOT_LOADED, EMPTY_REFRESH, NO_CAMPAIGNS, NO_CASES, campaignStatusLabel, caseSearchText, caseWaiting, createdText, ErrorBox,
  NO_FACILITY, servicesText, type CampaignsUnread, type MembersRead,
} from './outreachParts'

/** The design's list shows this many records a page. */
const PAGE_SIZE = 50

/** How often the campaigns open now are judged again while the page is open. */
const CAMPAIGN_CLOCK_MS = 60_000

/** What is kept on this device as the page lists it, each with its state: what a note about a round was said of. */
const queueShape = (entries: readonly PendingRegistration[], checks: readonly PendingHealthChecks[], sensitive: readonly PendingSensitiveTests[]) =>
  [...entries.map(entry => `${entry.localCommandId}:${entry.state}`), ...checks.map(entry => `${entry.entryId}:${entry.state}`),
    ...sensitive.map(entry => `${entry.entryId}:${entry.state}:${entry.tests.length}`)].join(' ')

/**
 * Renders the page again every minute, and as it is shown again, while `enabled`: whether a campaign is open now is
 * judged against the clock, so one that starts (or ends) while the page is open is offered (or withdrawn) in time.
 */
function useMinuteClock(enabled: boolean) {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const tick = () => setTick(previous => previous + 1)
    const shown = () => { if (document.visibilityState === 'visible') tick() }
    const timer = window.setInterval(tick, CAMPAIGN_CLOCK_MS)
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [enabled])
}

/**
 * Where the page is: its lists (on a phone, one section of them), the create form, or one record. In memory only:
 * nothing about a record goes in the address or the history, which holds only a mark for each view opened over the list
 * (outreachHistory.ts), so the phone's Back closes it. `snapshot` is the record as it was opened, shown while the list
 * is read again; `created` marks a case the create form has just made.
 */
type View =
  | { kind: 'list'; section?: Section }
  /** `resume`: opened by "Continue the registration you started", so the registration kept for later goes back on it. */
  /** `saved`: opened with "Next person" from the person just saved, and the view to go back to them. */
  | { kind: 'new'; resume?: true; saved?: SavedPerson & { readonly back: View } }
  | { kind: 'case'; id: string; snapshot: OutreachCase; created: boolean; from?: { kind: 'campaign'; id: string; snapshot: OutreachCampaign } }
  | { kind: 'campaign'; id: string; snapshot: OutreachCampaign; created?: boolean }
  | { kind: 'newCampaign' }
  /** "Follow-up needed", and a person opened from it, as the list answered them (OutreachFollowUps.tsx). */
  | { kind: 'followUps' }
  | { kind: 'followUp'; item: OutreachFollowUp }
  /** Health checks for a registration still waiting on this device. */
  | { kind: 'checks'; localCommandId: string; temporaryPatientId: string; name: string; ageYears?: number; sex?: string; campaignId?: string }
  /** Health checks kept on this device that can't be sent where they are, read only. */
  | { kind: 'kept'; entryId: string }

type FocusRequest = { id?: string; ifLost: boolean }

/** What a view does before Back leaves it: its own say, else health checks not saved are asked about. */
function leaveGuard(view: View, own: LeaveGuard | null): LeaveGuard {
  if (own) return own
  return view.kind === 'checks' ? go => { if (leaveHealthChecks()) go() } : go => go()
}

/** The list's sections, one at a time on a phone (the switcher at the top); all of them on a wider screen. */
type Section = 'registrations' | 'campaigns' | 'team'

/**
 * One view in the way back: the view, the mark of its history entry, and where focus goes as Back leaves it (the button
 * that opened it), else the heading of the view shown.
 */
interface Opened {
  view: View
  readonly entry: string
  focus?: string
}

/**
 * Whether Outreach serves campaign management (hid-system#222, 0111: a campaign's own admins open, close and staff it).
 * An Outreach before it answers 404, and the page then keeps campaigns read only.
 */
async function campaignsManaged(facilityId: string): Promise<Governance> {
  try {
    const answer = await staffApi.outreachCampaignGovernance(facilityId)
    return { managed: answer?.rule === 'campaign_admins', organiserStatus: answer?.organiserStatus }
  } catch (caught) {
    if (isHidApiError(caught) && caught.status === 404) return { managed: false }
    throw caught
  }
}

/**
 * What the governance read says: whether a campaign's own admins manage it, and, with open sign-up on outreach., where
 * an outreach group stands with Health ID (an earlier Outreach says nothing of it).
 */
interface Governance {
  readonly managed: boolean
  readonly organiserStatus?: OutreachOrganiserStatus
}

/**
 * Outreach in the blue Hospital EHR: registration cases and campaigns as the design's
 * workspace (a list with search, Quick view and Open; a record view with "Saved record" and
 * "Available actions"; "Create record" for a new case), on today's staff API and its rules
 * (staff/routes/Operations.tsx Outreach, CampaignCard, OutreachCaseCard): registration cases
 * created and linked to a verified existing patient; campaigns read, and, where Outreach serves
 * campaign management to a membership that may write campaigns, created, and opened, closed and
 * staffed by their own admins.
 */
export function Outreach() {
  const { facility, facilityId, membershipId, permissions, actorId } = useDeptAccess()
  const { lock, state, noSignal } = useStaff()
  const displayName = state.status === 'ready' ? state.session.actor.displayName : undefined
  // An outreach group's own facility (open sign-up on outreach.), as its roles say; a hospital's outreach team is not one.
  const group = isOutreachGroup(facility)
  const organiser = group && isOrganiser(facility)
  const canReadCases = permissions.includes('outreach.registration.read')
  const canReadCampaigns = permissions.includes('outreach.campaign.read')
  const canWrite = permissions.includes('outreach.registration.write')
  const canReadSensitive = permissions.includes('outreach.sensitive-test.read')
  // Export puts every registration's personal and health details in a file: for the group's organiser or the hospital's
  // administrator only, as the session's roles say it.
  const canExport = canReadCases && mayExportRegistrations(facility)
  // Work kept on this device with no signal (offlineQueue.ts; owner, 14 Dec 2026: "outreach ... suppose to work 100%
  // offline"): at an outreach group, and at a hospital's outreach team for a membership that may register people. A
  // hospital membership that only reads opens nothing on the device.
  const keepsOnDevice = group || canWrite
  // Campaign management is offered only where Outreach says it serves it, and is never asked of anyone who may not use it.
  // At an outreach group every member reading campaigns asks too, for where the group stands with Health ID.
  const askGovernance = canReadCampaigns && (permissions.includes('outreach.campaign.write') || group)
  const governance = useFacilityRead(facilityId, askGovernance, campaignsManaged, '')
  const canManage = askGovernance && permissions.includes('outreach.campaign.write') && governance.value?.managed === true
  // The list's tab is kept while a person is open, so the vitals station working through "No health checks yet" comes
  // back to it after each person (rehearsal review, 14 Nov).
  const [listTab, setListTab] = useState<CaseTab>('waiting')
  const organiserStatus = group ? governance.value?.organiserStatus : undefined
  const campaigns = useFacilityRead(facilityId, canReadCampaigns, useCallback((id: string) => staffApi.outreachCampaigns(id), []), CAMPAIGNS_NOT_LOADED)
  // The newest 100 first, as before paging; "Show more" adds older ones where Outreach pages the list (hid-system#247).
  const cases = useOutreachCases(facilityId, canReadCases)
  // Every registration counted, read again each time the list reads its first page again (not only the newest 100 loaded).
  const totals = useOutreachTotals(facilityId, canReadCases, cases.firstPage)
  const caseAttempt = useRef<CaseAttempt>(null)
  // A read of the lists that failed for want of a network (phone round 2, M10): the No-signal line at the top, where work
  // is kept on this device, unless the staff app already shows it over the workspace (its session check got no answer).
  const offlineRead = keepsOnDevice && !noSignal
    && [canReadCases ? cases.caught : null, canReadCampaigns ? campaigns.caught : null].some(readFailedForLackOfNetwork)

  // Each campaign's members, as read for it, by campaign.
  const [members, setMembers] = useState<ReadonlyMap<string, MembersRead>>(() => new Map())
  const recordMembers = useCallback((campaignId: string, read: MembersRead | null) => {
    setMembers(previous => {
      if (!read && !previous.has(campaignId)) return previous
      const next = new Map(previous)
      if (read) next.set(campaignId, read)
      else next.delete(campaignId)
      return next
    })
  }, [])
  const [eligibleCampaigns, setEligibleCampaigns] = useState<{ facilityId: string; ids: Set<string> }>({ facilityId: '', ids: new Set() })
  const recordMembership = useCallback((campaignId: string, isMember: boolean) => {
    setEligibleCampaigns(previous => {
      const ids = previous.facilityId === facilityId ? new Set(previous.ids) : new Set<string>()
      if (isMember) ids.add(campaignId)
      else ids.delete(campaignId)
      if (previous.facilityId === facilityId && ids.size === previous.ids.size && ids.has(campaignId) === previous.ids.has(campaignId)) return previous
      return { facilityId: facilityId ?? '', ids }
    })
  }, [facilityId])
  // Only active registration campaigns containing this facility membership, inside their start and end times, and not known
  // from Health ID to have ended since the list was read, can take a case: judged at each render, and at least every minute.
  useMinuteClock(canReadCampaigns)
  const runningCampaigns = (campaigns.value ?? []).filter(campaign => campaign.status === 'active'
    && campaign.services.includes('registration') && campaignOpenNow(campaign) && !campaignHasEnded(campaign))
  const caseCampaigns = runningCampaigns.filter(campaign => eligibleCampaigns.facilityId === facilityId && eligibleCampaigns.ids.has(campaign.id))

  // Outreach with no signal (offlineStart.ts), on Health ID Outreach's own site at an outreach group, and on the hospital
  // EHR's site at a hospital's outreach team for a membership that may register people (offlineStartFor): the confirmed
  // session's few facts, kept for a reload or a start with no signal, with the campaigns this volunteer is in.
  // What Outreach serves, as its registrations show it, remembered for the session (outreachServed.ts): the day's first
  // registration, and a list that can't be read, keep what was seen before.
  noteOutreachRegistrations(cases.value)
  const served = outreachServed()
  const healthChecksServed = served.healthChecks
  const memberCampaigns = (campaigns.value ?? []).filter(campaign => eligibleCampaigns.facilityId === facilityId && eligibleCampaigns.ids.has(campaign.id))
  // Which campaigns this volunteer is in is known only once the members of every campaign the facts would keep (running or
  // coming) have been read at this group. Until then (a members read still on its way, or one that failed or timed out on
  // weak signal) the campaigns are given as not known (null), and saveOutreachSnapshot keeps the ones kept before instead
  // of an empty list: "No signal" mode must never lose a volunteer's campaigns to a read that hasn't answered.
  const membersAnswered = campaigns.value !== null && campaigns.value.filter(campaign => keptCampaign(campaign)).every(campaign => {
    const read = members.get(campaign.id)
    return read !== undefined && read.facilityId === facilityId && read.items !== null
  })
  // Campaigns whose members read has not answered: what the facts kept before for them stays, beside the ones confirmed now.
  const pendingCampaignIds = membersAnswered || campaigns.value === null ? [] : campaigns.value.filter(campaign => keptCampaign(campaign)
    && !(members.get(campaign.id)?.facilityId === facilityId && members.get(campaign.id)?.items != null)).map(campaign => campaign.id)
  const offlineFacts = facility && facilityId && actorId && state.status === 'ready' && campaigns.value !== null
    && offlineStartFor({ group, canWrite }, window.location.hostname)
    ? JSON.stringify({ actorId, displayName, facilityId, facilityName: facility.name, healthChecksServed, screeningOffers: served.screeningFields,
      // The sensitive tests offered (codes only), on Health ID Outreach's own site only, for an account that may record them.
      // (Not read this session: undefined, and the earlier copy's stay. Never on the hospital EHR's site.)
      sensitiveTests: !sensitiveKeptOnThisSite() ? undefined
        : permissions.includes('outreach.sensitive-test.write') ? sensitiveOfferedFor(actorId, facilityId) : [],
      campaigns: memberCampaigns, pendingCampaignIds })
    : null
  // The account and facility whose facts were kept here and whose offline app shell is running: only then does a hospital
  // outreach team's "Saved on this device" say the EHR opens Outreach with no signal (OutreachQueuePanel `opensOffline`).
  const [offlineReady, setOfflineReady] = useState<string | null>(null)
  useEffect(() => {
    if (!offlineFacts) return
    const facts = JSON.parse(offlineFacts) as Parameters<typeof outreachSnapshotOf>[0]
    saveOutreachSnapshot(outreachSnapshotOf(facts))
    const kept = readOutreachSnapshot()
    const keptHere = kept !== null && kept.actorId === facts.actorId && kept.facilityId === facts.facilityId
    // The "No signal" page and the build files this page loaded are kept by the offline app shell while there is signal.
    // On the hospital EHR's site the page starts the shell here, for this member only (productHostname.ts
    // offlineShellAtStart); on Outreach's own site it started as the page loaded.
    const startedAtLoad = offlineShellAtStart(window.location.hostname)
    void import('./OfflineOutreach').then(() => import('../../../outreachShell'))
      .then(shell => (startedAtLoad ? shell.keepOpenedApp().then(() => false) : shell.startOutreachShell().then(running => shell.keepOpenedApp().then(() => running))))
      .then(running => { if (running && keptHere) setOfflineReady(`${facts.actorId}:${facts.facilityId}`) }, () => undefined)
  }, [offlineFacts])
  const opensOffline = offlineFacts !== null && offlineReady === `${actorId}:${facilityId}`

  // The view belongs to the facility it was opened at; another facility opens on its lists.
  const [place, setPlace] = useState<{ facilityId: string | undefined; view: View }>({ facilityId, view: { kind: 'list' } })
  const view: View = place.facilityId === facilityId ? place.view : { kind: 'list' }
  const viewRef = useRef(view)
  viewRef.current = view

  // Focus moves with the view, in the commit that shows it: to the new view's heading, or back to the record opened.
  const root = useRef<HTMLDivElement>(null)
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null)
  useLayoutEffect(() => {
    if (!focusRequest || lock != null) return
    setFocusRequest(null)
    if (focusRequest.ifLost && !focusLost()) return
    const target = (focusRequest.id ? document.getElementById(focusRequest.id) : null) ?? root.current?.querySelector<HTMLElement>('h1') ?? null
    if (!target) return
    if (/^H[12]$/.test(target.tagName) && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
    target.focus()
  }, [focusRequest, lock])
  const show = useCallback((next: View, focusId?: string) => {
    setPlace({ facilityId, view: next })
    setFocusRequest({ id: focusId, ifLost: false })
  }, [facilityId])
  const focusHeadingIfLost = useCallback(() => setFocusRequest({ ifLost: true }), [])

  // The way back (phone round 2, M2): the list, then each view opened over it, each with its own history entry, so the
  // phone's Back (and the iPhone's edge swipe) closes the view shown and comes back to the one under it, through the same
  // checks as the page's own Back (a send under way, health checks not saved), instead of leaving Outreach.
  const [baseEntry] = useState(newHistoryEntry)
  const opened = useRef<Opened[]>([{ view: { kind: 'list' }, entry: baseEntry }])
  // The view shown says here what it does before it is left (outreachHistory.ts useLeaveGuard).
  const leaveRef = useRef<LeaveGuard | null>(null)
  // Where the page's own entry is: an entry Outreach did not mark there (the router replaced it) is the list's.
  const [address] = useState(() => window.location.pathname + window.location.search)
  /** Opens `next` over the view shown, as a new history entry; Back gives focus to `returnFocus` (else the heading). */
  const open = useCallback((next: View, focusId?: string, returnFocus?: string) => {
    const entry = newHistoryEntry()
    opened.current.push({ view: next, entry, focus: returnFocus })
    pushHistoryEntry(entry)
    show(next, focusId)
  }, [show])
  /** Shows `next` in place of the view shown (New registration becoming the case it made): Back goes where it went. */
  const swap = useCallback((next: View, returnFocus?: string, focusId?: string) => {
    const top = opened.current[opened.current.length - 1]!
    top.view = next
    if (returnFocus !== undefined) top.focus = returnFocus
    show(next, focusId)
  }, [show])
  /** Comes back to the view at `index` of the way back, its own Back having allowed it; the history follows. */
  const backTo = useCallback((index: number, focusId?: string) => {
    const stack = opened.current
    const target = Math.max(0, Math.min(index, stack.length - 1))
    const leaving = stack[target + 1]
    const steps = stack.length - 1 - target
    stack.length = target + 1
    show(stack[target]!.view, focusId ?? leaving?.focus)
    // Landing on the entry of the view now shown, which the popstate listener below lets be.
    if (steps > 0) window.history.go(-steps)
  }, [show])
  /** The view's own Back: to the view it was opened over (the list, a section of it, or a campaign). */
  const back = useCallback((focusId?: string) => backTo(opened.current.length - 2, focusId), [backTo])

  // The page's own entry carries its mark from the start; a facility changed opens on its lists, and the entries of the
  // views open at the other one go.
  useEffect(() => {
    if (historyEntryOf(window.history.state) !== baseEntry) markHistoryEntry(baseEntry)
  }, [baseEntry])
  const shownFacility = useRef(facilityId)
  useEffect(() => {
    if (shownFacility.current === facilityId) return
    shownFacility.current = facilityId
    const steps = opened.current.length - 1
    opened.current = [{ view: { kind: 'list' }, entry: baseEntry }]
    leaveRef.current = null
    // Back at the first facility, its lists show too, not the view left open there.
    setPlace({ facilityId, view: { kind: 'list' } })
    if (steps > 0) window.history.go(-steps)
  }, [facilityId, baseEntry])

  // The phone's Back: the entry it lands on says which view to come back to. One at or above the view shown (Forward, or
  // the history following the page's own Back) is let be. One of this address the page did not make (another visit's,
  // from before the page was opened again) now stands for the view shown, so the next Back works. Health checks not
  // saved, or a send under way, keep the view: its entry is put back.
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const stack = opened.current
      const depth = stack.length - 1
      const here = window.location.pathname + window.location.search === address
      const entry = historyEntryOf(event.state)
      const target = entry === null ? (here ? 0 : -1) : stack.findIndex(item => item.entry === entry)
      if (target < 0 && entry !== null && here) markHistoryEntry(stack[depth]!.entry)
      if (target < 0 || target >= depth) return
      const shown = stack[depth]!
      const guard = leaveGuard(shown.view, leaveRef.current)
      let asking = false
      let left = false
      guard(() => {
        if (left) return
        left = true
        const leaving = stack[target + 1]
        stack.length = target + 1
        show(stack[target]!.view, leaving?.focus)
        // Allowed after a question: the entry put back meanwhile goes too.
        if (asking) window.history.back()
      })
      asking = true
      if (!left) pushHistoryEntry(shown.entry)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [address, show])

  // The Outreach tab of the phone's bottom menu (or the sidebar's Outreach) chosen again while a view is open over the
  // list (M12): the router keeps the page and replaces its entry, marked as a move from the menu. It comes back to the
  // lists, through the view's own Back.
  const location = useLocation()
  const navigation = useNavigationType()
  const lastKey = useRef(location.key)
  useEffect(() => {
    if (lastKey.current === location.key) return
    lastKey.current = location.key
    const fromMenu = (location.state as { menu?: unknown } | null)?.menu === true
    if (navigation === 'POP') return
    // The router's new entry stands for the view shown.
    const stack = opened.current
    const shown = stack[stack.length - 1]!
    markHistoryEntry(shown.entry)
    if (fromMenu && stack.length > 1) leaveGuard(shown.view, leaveRef.current)(() => backTo(0))
  }, [location.key, location.state, navigation, backTo])

  // What the last create said, for the facility it was made at: written into a status region that stays mounted
  // across the views, so it is announced whatever view shows next. Cleared as the next case is sent.
  const [createdNote, setCreatedNote] = useState<{ facilityId: string; text: string } | null>(null)
  const clearCreatedNote = useCallback(() => setCreatedNote(null), [])
  const refreshCases = cases.refresh

  // An age corrected on a person's page, or found changed there: in the list, and in the view's own copy of the person
  // (one from an older page may not be in the list as it is read again). The view stays, with what is typed on it.
  const correctListedAge = cases.correctAge
  const onAge = useCallback((now: AgeNow) => {
    correctListedAge(now)
    const top = opened.current[opened.current.length - 1]!
    if (top.view.kind !== 'case' || top.view.id !== now.id) return
    top.view = { ...top.view, snapshot: { ...top.view.snapshot, ageYears: now.ageYears, rowVersion: now.rowVersion } }
    setPlace({ facilityId, view: top.view })
  }, [correctListedAge, facilityId])

  // A registration (or health checks) that could not be sent waits on this device and is sent again (offlineQueue.ts).
  const queue = useOutreachQueue(keepsOnDevice ? actorId : undefined, facilityId ?? '', useCallback((created: OutreachCase) => {
    noteOutreachRegistrations([created])
    if (facilityId) setCreatedNote({ facilityId, text: `${createdText(created)} It was sent from this device.` })
    void refreshCases()
  }, [facilityId, refreshCases]), { onChecksSent: useCallback(() => { void refreshCases() }, [refreshCases]),
    // Said on the list too where the phone sent by itself: the person's own page may be closed by then.
    onPassed: (result, at) => setSendNote({ facilityId: at, result }) })
  const syncQueue = queue.sync

  const onCreated = useCallback((created: OutreachCase) => {
    noteOutreachRegistrations([created])
    if (facilityId) setCreatedNote({ facilityId, text: createdText(created) })
    void refreshCases()
    // Health ID just took a registration: what waits on this device is sent too, without waiting for an online event.
    void syncQueue()
    // Open the case made, as the design opens a saved record. The form keeps the user on it until the answer comes.
    if (viewRef.current.kind === 'new' && created?.id) swap({ kind: 'case', id: created.id, snapshot: created, created: true }, `outreach-case-${created.id}-open`)
  }, [facilityId, refreshCases, swap, syncQueue])

  // The registration just kept on this device, and why: said until it is sent (or refused, which the queue then shows).
  const [queuedNote, setQueuedNote] = useState<{ facilityId: string; localCommandId: string; text: string; ageYears: number } | null>(null)
  const queuedShown = queuedNote !== null && queuedNote.facilityId === facilityId
    && queue.entries.some(entry => entry.localCommandId === queuedNote.localCommandId && entry.state === 'waiting')
  // What "Send now" did, while the list is as that round left it: once another round sends one (or one is kept, removed or
  // refused), its counts no longer hold and it goes. Also cleared as the next registration is sent.
  const [sendNote, setSendNote] = useState<{ facilityId: string; result: QueueSyncResult } | null>(null)
  const sendDone = sendNote ? sendNote.result.waiting === 0 && sendNote.result.refused === 0
    && sendNote.result.checksWaiting === 0 && sendNote.result.checksNotSent === 0 && sendNote.result.sensitiveWaiting === 0 && sendNote.result.sensitiveNotSent === 0
    && !sendNote.result.sensitivePassed : false
  const sendShown = sendNote !== null && sendNote.facilityId === facilityId
    && queueShape(sendNote.result.left, sendNote.result.checksLeft, sendNote.result.sensitiveLeft) === queueShape(queue.entries, queue.checks, queue.sensitive)
  const sendWaits = sendNote ? sendNote.result.waiting + sendNote.result.refused + sendNote.result.checksWaiting + sendNote.result.checksNotSent
    + sendNote.result.sensitiveWaiting + sendNote.result.sensitiveNotSent > 0 : false
  // It goes for good, never to come back once the list happens to look as it did: read, and the list has changed since, or
  // (what was added to a result wasn't saved, and waits nowhere) the person looking after it has moved on. That part stays by
  // itself, over the list as it is now, while it is unread or was said beside what waited and has gone since.
  const sendSaid = useRef<typeof sendNote>(null)
  useEffect(() => {
    if (!sendNote || sendNote.facilityId !== facilityId) return
    const { sensitivePassed } = sendNote.result
    if (sendShown && view.kind === 'list') sendSaid.current = sendNote
    else if (!sendShown && sensitivePassed && (sendSaid.current !== sendNote || sendWaits)) {
      setSendNote({ facilityId, result: { sent: 0, waiting: 0, refused: 0, checksSent: 0, checksWaiting: 0, checksNotSent: 0, sensitiveSent: 0, sensitiveWaiting: 0, sensitiveNotSent: 0,
        sensitivePassed, left: queue.entries, checksLeft: queue.checks, sensitiveLeft: queue.sensitive } })
    } else if (sendSaid.current === sendNote && (!sendShown || sensitivePassed)) setSendNote(null)
  }, [sendNote, sendShown, sendWaits, facilityId, view.kind, queue.entries, queue.checks, queue.sensitive])
  // Health checks can be recorded for a registration still on this device where Outreach takes them (outreachServed.ts).
  const addChecks = canWrite && healthChecksServed
    ? (entry: Pick<PendingRegistration, 'localCommandId' | 'temporaryPatientId' | 'input'>) => open({ kind: 'checks', localCommandId: entry.localCommandId,
      temporaryPatientId: entry.temporaryPatientId, name: entry.input.fullName, ageYears: entry.input.ageYears, sex: entry.input.sex, campaignId: entry.input.campaignId })
    : undefined
  // Health checks someone else's beat to Health ID: their registration is opened, to check them there. Only one in the
  // list loaded can be (Outreach reads no single registration): for any other the panel says how to find it.
  const listedCase = (entry: PendingHealthChecks) =>
    ('caseId' in entry.target ? cases.value?.find(other => other.id === (entry.target as { caseId: string }).caseId) : undefined)
  const openChecks = (entry: PendingHealthChecks) => {
    const item = listedCase(entry)
    if (item) open({ kind: 'case', id: item.id, snapshot: item, created: false })
  }
  // Health checks moved to a registration on this device: said until that registration is sent (or refused).
  const [movedNote, setMovedNote] = useState<{ facilityId: string; localCommandId: string; text: string } | null>(null)
  const movedShown = movedNote !== null && movedNote.facilityId === facilityId
    && queue.entries.some(entry => entry.localCommandId === movedNote.localCommandId && entry.state === 'waiting')
  // Each registration's health checks kept on this device, for its card in the list.
  const checksByCase = new Map(queue.checks.flatMap(entry => ('caseId' in entry.target ? [[entry.target.caseId, entry.state] as const] : [])))
  const checksWaiting = queue.checks.filter(entry => checksSendable(entry, queue.entries)).length
  // "Follow-up needed" is read as it is opened (OutreachFollowUps.tsx), and let go with it.
  const followUpsOpen = view.kind === 'followUps' || view.kind === 'followUp'
  const onThisPhone = usePhoneResults(keepsOnDevice ? actorId : undefined, facilityId, followUpsOpen, queue.sensitive)
  const unsentHere = queue.sensitive.length > 0 || onThisPhone.held === true
  const followUps = useFollowUpList(facilityId, followUpsOpen, unsentHere)
  // Each registration's sensitive results kept on this device: "More results waiting to send" on its card, no count, never which or their results.
  const sensitiveByCase = new Map(queue.sensitive.flatMap(entry => ('caseId' in entry.target ? [[entry.target.caseId, entry] as const] : [])))
  // A registration the list already holds (Health ID took it, and its answer was lost or is still on its way) is shown
  // once, as the list's row: not under "Saved on this device" too, while the queue sends it again (answered the same).
  const listedTemporary = new Set((cases.value ?? []).map(item => item.temporaryPatientId).filter(Boolean))
  const queueShown = queue.entries.filter(entry => !listedTemporary.has(entry.temporaryPatientId))
  // Counted in the numbers: always at an outreach group; at a hospital (staff desktops), only while any wait.
  const waitingHere = queueShown.filter(entry => entry.state === 'waiting').length
  const sendNow = () => {
    void syncQueue().then(result => { if (result && facilityId) setSendNote({ facilityId, result }) })
  }
  const deviceQueue: OutreachDeviceQueue | undefined = keepsOnDevice ? {
    queue: entry => queue.add(entry),
    // Taken: its health checks kept here go to the case made, then it goes. Refused: it goes, its health checks stay here.
    dequeue: (localCommandId, created) => queue.settle(localCommandId, created?.id),
    claim: claimSend,
    onQueued: ({ fullName, localCommandId, reason, ageYears }) => {
      if (facilityId) setQueuedNote({ facilityId, localCommandId, text: queuedText(fullName, reason), ageYears })
      back()
    },
  } : undefined
  const groupForm: OutreachGroupForm | undefined = group && facility && deviceQueue ? { ...deviceQueue, name: facility.name } : undefined

  if (!facilityId) {
    return (
      <DeptPage title="Outreach">
        <ErrorBox message={NO_FACILITY} />
      </DeptPage>
    )
  }
  if (!canReadCases && !canReadCampaigns) return <OutreachRefusal />

  const readers = canReadCampaigns ? campaigns.value?.map(campaign => (
    <CampaignMembersRead key={campaign.id} facilityId={facilityId} membershipId={membershipId} campaign={campaign}
      onMembershipChange={recordMembership} onRead={recordMembers} />
  )) : null
  const membersOf = (campaignId: string) => {
    const read = members.get(campaignId)
    return read?.facilityId === facilityId ? read : undefined
  }
  // Refresh reads each listed campaign's members again too: a read that failed is tried again, and someone just added to a
  // campaign is offered it.
  const refreshMembers = () => Promise.all([...members.values()].filter(read => read.facilityId === facilityId).map(read => read.refresh()))
  const campaignOf = (campaignId: string | undefined) => campaignId ? campaigns.value?.find(campaign => campaign.id === campaignId) : undefined
  // Why the form lists no campaign, when it may not be that the person is in none: the campaigns, or a running campaign's
  // members, are still being read, or couldn't be (opened with no signal, say).
  const unread = (read: { readonly error: string; readonly caught?: unknown }): CampaignsUnread => read.error ? (noConnection(read.caught) ? 'offline' : 'failed') : 'loading'
  const memberReads = runningCampaigns.map(campaign => membersOf(campaign.id))
  const failedMembers = memberReads.find(read => read?.items === null && read.error)
  const campaignsUnread: CampaignsUnread | undefined = !canReadCampaigns ? undefined
    : campaigns.value === null ? unread(campaigns)
      : failedMembers ? unread(failedMembers)
        : memberReads.some(read => !read || read.items === null) ? 'loading' : undefined

  // The list's sections, for the phone's switcher (M14): another than the first opens over it, so Back comes back to it.
  const sections: Section[] = [...(canReadCases ? ['registrations' as const] : []), ...(canReadCampaigns ? ['campaigns' as const] : []),
    ...(organiser ? ['team' as const] : [])]
  const section: Section = view.kind === 'list' && view.section && sections.includes(view.section) ? view.section : sections[0]!
  const chooseSection = (next: Section) => {
    if (next === section) return
    const focusId = `outreach-section-${next}`
    if (next === sections[0]) back(focusId)
    else if (opened.current.length > 1) swap({ kind: 'list', section: next }, undefined, focusId)
    else open({ kind: 'list', section: next }, focusId)
  }

  // To the list itself, at what waits on this device where anything does.
  const openList = () => backTo(0, 'outreach-queue-heading')
  // Back to the person saved before a "Next person". One registered with no signal may have been sent since (this page's
  // list of what waits is read again only once the whole round is over), or not accepted: they are opened where they are
  // now, else the list says what became of them.
  const backToSaved = (to: View) => {
    if (to.kind !== 'checks') { swap(to); return }
    const madeAs = caseMadeFor(to.localCommandId)
    if (!madeAs && queue.entries.some(entry => entry.localCommandId === to.localCommandId && entry.state === 'waiting')) { swap(to); return }
    const sent = cases.value?.find(item => item.id === madeAs || item.temporaryPatientId === to.temporaryPatientId)
    if (sent) swap({ kind: 'case', id: sent.id, snapshot: sent, created: false })
    else openList()
  }

  /** New registration in place of the person on screen (`person`, to go back to); nothing once they have been left, as a slow save lands. */
  const toNew = (person: View, saved?: SavedPerson) => {
    if (opened.current[opened.current.length - 1]!.view !== view) return
    swap({ kind: 'new', ...(saved && { saved: { ...saved, back: person } }) })
  }

  let content: ReactNode
  if (view.kind === 'new' && canWrite) {
    content = <OutreachNew facilityId={facilityId} accountId={actorId} showCampaign={canReadCampaigns} campaigns={caseCampaigns} campaignsUnread={campaignsUnread}
      attempt={caseAttempt} group={groupForm} keep={group ? undefined : deviceQueue} healthChecksServed={healthChecksServed} resume={view.resume}
      notAccepted={queueShown.some(({ state }) => state === 'refused') || queue.checks.some(({ state }) => state !== 'waiting') || queue.sensitive.some(({ state, stopped }) => state !== 'waiting' || Boolean(stopped))}
      saved={view.saved} onBackToSaved={view.saved && (() => backToSaved(view.saved!.back))}
      onOpenList={openList}
      onBack={() => back()} leaveRef={leaveRef} onSending={() => { clearCreatedNote(); setQueuedNote(null); setSendNote(null) }} onCreated={onCreated} />
  } else if (view.kind === 'case' && (canReadCases || view.created)) {
    const listed = cases.value?.find(item => item.id === view.id)
    // A record the list no longer holds is not shown from memory, unless the list cannot say (not read, being read,
    // or refused; or older registrations are left unread, as when it was opened after "Show more"), or it was opened
    // from a campaign's page (read on its own), or the create form has just made it.
    const settled = canReadCases && cases.value !== null && !cases.loading && !cases.error && !cases.more.available
    // Only the answer to the registration says that they may be registered already: the list, read again, doesn't.
    const item = listed ? view.created && view.snapshot.possibleDuplicate ? { ...listed, possibleDuplicate: true } : listed
      : view.created || view.from || !settled ? view.snapshot : null
    // Back to what it was opened from: the list, or the campaign whose registrations it was opened from.
    const caseBack = () => back(`outreach-case-${view.id}-open`)
    const caseBackLabel = view.from ? 'Back to campaign' : 'Back to list'
    content = item
      ? <OutreachCaseView key={item.id} facilityId={facilityId} item={item} campaign={campaignOf(item.campaignId)} canLink={canWrite && !group} canWrite={canWrite} group={group}
        keepOffline={keepsOnDevice} created={view.created} listError={cases.error} onBack={caseBack} backLabel={caseBackLabel} leaveRef={leaveRef}
        onNew={canWrite ? saved => toNew({ kind: 'case', id: item.id, snapshot: item, created: false, from: view.from }, saved) : undefined}
        onChanged={cases.refresh} onAge={onAge} onFocusHeading={focusHeadingIfLost} />
      : <RecordNotFound onBack={caseBack} backLabel={caseBackLabel} />
  } else if (view.kind === 'checks' && canWrite) {
    content = <PendingHealthChecksPage facilityId={facilityId} registration={view} onBack={() => back()} onNext={saved => {
      // Sent while their page was open, and not accepted: said on the new form, as the list is not passed on the way.
      const refused = queue.entries.some(entry => entry.localCommandId === view.localCommandId && entry.state === 'refused')
      const person = refused ? savedPerson(saved.name, 'stuck', saved) : saved
      toNew(view, campaignHasEnded(campaignOf(view.campaignId)) ? { ...person, campaignEnded: true } : person)
    }} />
  } else if (view.kind === 'kept' && keepsOnDevice && queue.checks.some(entry => entry.entryId === view.entryId)) {
    const entry = queue.checks.find(item => item.entryId === view.entryId)!
    content = <KeptHealthChecksPage entry={entry} {...keptChecksProps(entry, queue.entries, queue.checks)} onBack={() => back()}
      onMoved={to => {
        setMovedNote({ facilityId, localCommandId: to.localCommandId, text: checksMovedText(to.input.fullName) })
        back()
      }} />
  } else if (view.kind === 'followUps' && canReadSensitive) {
    // Outreach shows a campaign's people only to its members: one this membership isn't in is not offered.
    const mine = (campaigns.value ?? []).filter(campaign => campaign.id === followUps.campaignId
      || membersOf(campaign.id)?.items?.some(member => member.membershipId === membershipId) !== false)
    content = <OutreachFollowUpsPage list={followUps} unsent={unsentHere} unread={onThisPhone.held === null} onRead={onThisPhone.check} onPhone={sensitiveByCase} campaigns={mine} onBack={() => back('outreach-follow-ups-open')}
      onOpen={(item, returnFocus) => open({ kind: 'followUp', item }, undefined, returnFocus)} />
  } else if (view.kind === 'followUp' && canReadSensitive) {
    content = <OutreachFollowUpPerson key={view.item.caseId} facilityId={facilityId} item={view.item} sex={cases.value?.find(item => item.id === view.item.caseId)?.sex}
      campaign={campaignOf(view.item.campaignId ?? undefined)} canWrite={permissions.includes('outreach.sensitive-test.write')}
      mayCorrectEnded={permissions.includes('outreach.campaign.write')} canOpenRegistration={canReadCases} unsent={sensitiveByCase.has(view.item.caseId)}
      // Results are kept here that the page's own queue doesn't list: whether they are theirs isn't known.
      unread={onThisPhone.held === null || (onThisPhone.held && queue.sensitive.length === 0)}
      onStanding={standing => followUps.settle(view.item, standing)} onNotAllowed={followUps.refuse} onBack={() => back()} leaveRef={leaveRef} />
  } else if (view.kind === 'newCampaign' && canManage) {
    content = <OutreachCampaignNew facilityId={facilityId} onBack={() => back('outreach-new-campaign')} leaveRef={leaveRef}
      onUnsure={() => void campaigns.refresh()}
      onCreated={created => {
        void campaigns.refresh()
        swap({ kind: 'campaign', id: created.id, snapshot: created, created: true }, `outreach-campaign-${created.id}-open`)
      }} />
  } else if (view.kind === 'campaign' && canReadCampaigns) {
    const listed = campaigns.value?.find(campaign => campaign.id === view.id)
    const settled = campaigns.value !== null && !campaigns.loading && !campaigns.error
    // A campaign just made shows from its answer until the list, read again, holds it.
    const campaign = listed ?? (!settled || view.created ? view.snapshot : null)
    content = campaign
      ? <OutreachCampaignView key={campaign.id} facilityId={facilityId} campaign={campaign} members={membersOf(campaign.id)}
        manage={canManage} group={group} created={view.created} onChanged={campaigns.refresh} leaveRef={leaveRef}
        exportAction={canExport ? <OutreachExport cases={cases.value} campaign={campaign} campaignOf={campaignOf} /> : undefined}
        registrations={canReadCases ? { canLink: canWrite && !group, group,
          onOpen: item => {
            // Back from the registration comes back to this campaign as it is now.
            swap({ kind: 'campaign', id: campaign.id, snapshot: campaign })
            open({ kind: 'case', id: item.id, snapshot: item, created: false, from: { kind: 'campaign', id: campaign.id, snapshot: campaign } },
              undefined, `outreach-case-${item.id}-open`)
          } } : undefined}
        onBack={() => back(`outreach-campaign-${campaign.id}-open`)} />
      : <RecordNotFound onBack={() => back()} />
  } else {
    content = (
      <OutreachList canReadCases={canReadCases} canReadCampaigns={canReadCampaigns} canWrite={canWrite} canExport={canExport} cases={cases} totals={totals} campaigns={campaigns}
        refreshMembers={refreshMembers} group={group} campaignOf={campaignOf} onNew={() => open({ kind: 'new' })}
        top={keepsOnDevice ? <>
          {group ? <OutreachGroupBanner status={organiserStatus} /> : null}
          <OutreachClearedNote cleared={queue.cleared} onRead={queue.dismissCleared} />
          {/* A New registration left with "Keep it for later" (or kept for a reload at an outreach group): the way back to it. */}
          {canWrite ? <ContinueRegistration accountId={actorId} facilityId={facilityId} where={groupForm ? 'tab' : 'memory'}
            onContinue={() => open({ kind: 'new', resume: true })} /> : null}
          {queuedShown ? <>
            <Alert intent="warning" title="Saved on this device">{queuedNote.text}</Alert>
            {addChecks ? (() => {
              const entry = queue.entries.find(item => item.localCommandId === queuedNote.localCommandId)
              return entry ? <Button className="self-start" onClick={() => addChecks(entry)}>Add health checks</Button> : null
            })() : null}
          </> : null}
          {movedShown ? <Alert intent="success" title="Health checks moved">{movedNote.text}</Alert> : null}
          {sendShown && sendNote ? (
            <Alert intent={sendDone ? 'success' : 'warning'}
              title={sendNote.result.sent + sendNote.result.checksSent + sendNote.result.sensitiveSent > 0 ? (sendDone ? 'Sent' : 'Not all sent') : (sendDone ? 'Nothing to send' : sendWaits ? 'Not sent yet' : 'Not saved')}>
              {queueSyncText(sendNote.result)}
            </Alert>
          ) : null}
          <OutreachQueuePanel entries={queueShown} durable={queue.durable && queue.checksDurable} syncing={queue.syncing} onSync={sendNow}
            onDiscard={id => void queue.discard(id)} checks={queue.checks} onAddChecks={addChecks} onOpenChecks={openChecks}
            canOpenChecks={entry => listedCase(entry) !== undefined} onShowChecks={entry => open({ kind: 'kept', entryId: entry.entryId })}
            onDiscardChecks={id => void queue.discardChecks(id)} hospital={!group} opensOffline={opensOffline} sensitive={queue.sensitive} showResults={showKeptResults} />
          {/* The person is still here: 18 or over, they can get their own Health ID on their phone while this one waits for signal. After
              the list of what waits to be sent (phone round 2, m1), so what was just saved is seen first. */}
          {/* "Open it to create their Health ID", unless Outreach is known to make none (not from the list alone, which a
              page opened with no signal has not read). */}
          {queuedShown && group ? <GetHealthIdNow id="outreach-queued-health-id" queued={served.emailHealthId !== false} ageYears={queuedNote.ageYears} /> : null}
        </> : undefined}
        tab={listTab} onTab={setListTab}
        waitingOnPhone={keepsOnDevice && (group || waitingHere > 0) ? waitingHere : undefined}
        checksWaitingOnPhone={keepsOnDevice ? checksWaiting : undefined} checksByCase={checksByCase} sensitiveByCase={sensitiveByCase} checksOnPhone={keepsOnDevice ? queue.checks.length : 0}
        bottom={organiser && facility ? <OutreachTeam key={facilityId} facilityId={facilityId} groupName={facility.name} ownMembershipId={membershipId}
          onRemoved={() => void refreshMembers()} /> : undefined}
        onFollowUps={canReadSensitive && served.followUps ? () => { open({ kind: 'followUps' }, undefined, 'outreach-follow-ups-open'); void followUps.read('') } : undefined}
        onNewCampaign={canManage ? () => open({ kind: 'newCampaign' }, undefined, 'outreach-new-campaign') : undefined}
        onOpenCase={item => open({ kind: 'case', id: item.id, snapshot: item, created: false }, undefined, `outreach-case-${item.id}-open`)}
        onOpenCampaign={campaign => open({ kind: 'campaign', id: campaign.id, snapshot: campaign }, undefined, `outreach-campaign-${campaign.id}-open`)}
        sections={sections} section={section} onSection={chooseSection} offline={offlineRead} />
    )
  }

  return (
    <div ref={root} className="hid-ehr-dept-outreach">
      {readers}
      {content}
      {/* Mounted throughout, so what was created is announced; the created case's view shows it as a banner. */}
      <div id="outreach-status" role="status" className="hid-ehr-sr-only">
        {createdNote?.facilityId === facilityId ? createdNote.text : null}
      </div>
    </div>
  )
}

/** The design's view of a record the list no longer holds. */
function RecordNotFound({ onBack, backLabel = 'Back to list' }: { readonly onBack: () => void; readonly backLabel?: string }) {
  return (
    <DeptPage title="Record not found" onBack={onBack} backLabel={backLabel}>
      <p className="hid-ehr-dept-muted">The record is missing or outside your authorized hospital / branch.</p>
    </DeptPage>
  )
}

interface ListRead<T> {
  readonly value: T[] | null
  readonly loading: boolean
  readonly error: string
  /** What the last read failed with (null when it did not). */
  readonly caught?: unknown
  readonly refresh: () => Promise<void>
}

type CaseTab = 'waiting' | 'done' | 'all' | 'noChecks'

/** How often the registrations are read again while the list is open (owner, 14 Nov: volunteers continue each other's work). */
export const AUTO_REFRESH_MS = 60_000
/** How long a search finding nothing waits before reading the registrations again. */
export const SEARCH_REFRESH_MS = 800

/**
 * Reads the registrations again by itself, so people registered on other phones show here: every minute while the list
 * is open and on screen, when the page comes back on screen, and once when a search finds nothing. Never with no signal,
 * never while a read is under way, and never once "Show more" has added older pages (reading again would let them go).
 */
function useAutoRefresh(cases: CasesRead, searchFoundNothing: boolean) {
  const latest = useRef(cases)
  latest.current = cases
  const readAgain = useCallback(() => {
    const now = latest.current
    if (now.loading || now.value === null || now.value.length > 100) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    void now.refresh()
  }, [])
  useEffect(() => {
    const timer = window.setInterval(readAgain, AUTO_REFRESH_MS)
    const shown = () => { if (document.visibilityState === 'visible') readAgain() }
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [readAgain])
  useEffect(() => {
    if (!searchFoundNothing) return undefined
    const timer = window.setTimeout(readAgain, SEARCH_REFRESH_MS)
    return () => window.clearTimeout(timer)
  }, [searchFoundNothing, readAgain])
}

/**
 * The list view: "New registration" as the one main action, then the registrations as cards (who, status, and the next
 * step on each), filtered by what still needs doing, then the campaigns (read only).
 */
function OutreachList({ canReadCases, canReadCampaigns, canWrite, canExport, cases, totals, campaigns, refreshMembers, group, top, bottom, campaignOf, onNew, onNewCampaign, onFollowUps,
  onOpenCase, onOpenCampaign, waitingOnPhone, checksWaitingOnPhone, checksByCase, sensitiveByCase, checksOnPhone = 0, tab: chosenTab, onTab, sections, section,
  onSection, offline = false }: {
  /** A read of the lists failed for want of a network: the No-signal line shows at the top, in place of its refresh error. */
  readonly offline?: boolean
  /** The list's sections this membership has, for the phone's switcher: shown with two or more. */
  readonly sections: readonly Section[]
  /** The section shown on a phone (a wider screen shows them all). */
  readonly section: Section
  readonly onSection: (section: Section) => void
  /** People whose health checks are kept on this device (any state): the export says they aren't in it. */
  readonly checksOnPhone?: number
  /** Registrations kept on this device waiting for signal (an outreach group's, or a hospital outreach team's), counted in the numbers. */
  readonly waitingOnPhone?: number
  /** People whose health checks are kept on this device waiting for signal (an outreach group's, or a hospital outreach team's). */
  readonly checksWaitingOnPhone?: number
  /** Health checks kept on this device, by registration, for each card's badge. */
  readonly checksByCase?: ReadonlyMap<string, PendingHealthChecks['state']>
  /** Sensitive results kept on this device, by registration, for each card's line ("More results waiting to send", with no count). */
  readonly sensitiveByCase?: ReadonlyMap<string, PendingSensitiveTests>
  /** The registrations tab shown, kept by Outreach while a person is open. */
  readonly tab: CaseTab
  readonly onTab: (tab: CaseTab) => void
  readonly canReadCases: boolean
  /** Export is offered: the group's organiser, or the hospital's administrator. */
  readonly canExport: boolean
  /** An outreach group's own Outreach (open sign-up on outreach.): nobody here links a Health ID. */
  readonly group: boolean
  /** Shown above the lists: an outreach group's standing with Health ID, and what waits on this device (at a hospital's outreach team too). */
  readonly top?: ReactNode
  /** Shown below the lists: an outreach group's team, for its organiser. */
  readonly bottom?: ReactNode
  readonly canReadCampaigns: boolean
  readonly canWrite: boolean
  readonly cases: CasesRead
  /** Every registration counted, for the numbers (useOutreachTotals); null until read. */
  readonly totals: OutreachTotals | null
  readonly campaigns: ListRead<OutreachCampaign>
  /** Reads each listed campaign's members again, as Refresh reads the lists again. */
  readonly refreshMembers: () => Promise<unknown>
  readonly campaignOf: (campaignId: string | undefined) => OutreachCampaign | undefined
  readonly onNew: () => void
  /** Opens "New campaign", where Outreach serves campaign management to this membership. */
  readonly onNewCampaign?: () => void
  /** Opens "Follow-up needed", where this membership may read sensitive results and Outreach serves the list. */
  readonly onFollowUps?: () => void
  readonly onOpenCase: (item: OutreachCase) => void
  readonly onOpenCampaign: (campaign: OutreachCampaign) => void
}) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const focus = useFocusById()
  // On a phone one section at a time, chosen at the top; a wider screen shows them all.
  const switcher = sections.length > 1
  const hiddenOnPhone = (item: Section) => (switcher && item !== section ? '@max-xl:hidden' : undefined)
  const loading = (canReadCases && cases.loading) || (canReadCampaigns && campaigns.loading)
  const refresh = () => Promise.all([canReadCases ? cases.refresh() : undefined, canReadCampaigns ? campaigns.refresh() : undefined,
    canReadCampaigns ? refreshMembers() : undefined])

  // Newest first: the person just met is the one most likely to be looked for.
  const all = [...(cases.value ?? [])].sort((a, b) => (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0))
  const waiting = all.filter(caseWaiting)
  // "No health checks yet" (owner, 14 Nov: who still needs the vitals station), where Outreach says which have them.
  const checksKnown = all.some(item => 'hasScreening' in item)
  // A tab no longer offered (Outreach stopped saying which have health checks) falls back to the first.
  const tab: CaseTab = chosenTab === 'noChecks' && !checksKnown ? 'waiting' : chosenTab
  const setTab = onTab
  const noChecks = all.filter(item => item.hasScreening === false)
  const inTab = (item: OutreachCase) => tab === 'all' || (tab === 'noChecks' ? item.hasScreening === false : (tab === 'waiting') === caseWaiting(item))
  const rows = all.filter(item => inTab(item) && matchesSearch(search, caseSearchText(item)))
  useAutoRefresh(cases, search.trim() !== '' && rows.length === 0)
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const shownPage = Math.min(page, pages - 1)
  const first = shownPage === 0
  const last = shownPage + 1 >= pages
  const listed = cases.value !== null
  // On a phone (phone round 2, M9): New registration first, the full width; Export and Refresh share the row under it. A
  // wider screen keeps them on one line, New registration last.
  const newButton = canWrite
    ? <Button variant="primary" icon={UserPlus} className="col-span-2 w-full @xl:order-last @xl:w-auto" onClick={onNew}>New registration</Button>
    : null
  const actions = (
    <div className="grid w-full grid-cols-2 gap-2 @xl:flex @xl:w-auto @xl:flex-wrap @xl:items-center">
      {newButton}
      {canExport ? <OutreachExport cases={cases.value} campaignOf={campaignOf} checksOnPhone={checksOnPhone} className="w-full @xl:w-auto"
        buttonClassName="w-full @xl:w-auto" /> : null}
      <EhrButton variant="secondary" className={cx('w-full @xl:w-auto', !canExport && 'col-span-2')} busy={loading}
        onClick={() => { if (!loading) void refresh() }}>Refresh</EhrButton>
    </div>
  )
  // Its refresh error is not said again under the No-signal line.
  const casesRefreshError = cases.error && listed && !(offline && readFailedForLackOfNetwork(cases.caught))
  const campaignsRefreshError = campaigns.error && campaigns.value && !(offline && readFailedForLackOfNetwork(campaigns.caught))
  const canLink = canWrite && !group
  // The classic Outreach section's empty list (staff/routes/Operations.tsx ListState; parity 3.3-72): its title, its line and Refresh.
  const emptyAll = { icon: Users, title: NO_CASES, description: EMPTY_REFRESH,
    action: <Button icon={RotateCcw} onClick={() => { if (!cases.loading) void cases.refresh() }}>Refresh</Button> }
  const empty = all.length === 0 ? emptyAll : rows.length > 0 ? null : search
    ? { icon: Search, title: 'No matching registrations', description: 'Check the spelling, or search by another name.' }
    : tab === 'noChecks' ? { icon: CircleCheck, title: 'Everyone here has health checks', description: 'Registrations without health checks show here.' }
    : tab === 'waiting' ? { icon: CircleCheck, title: 'No one is waiting to be linked', description: 'Every registration here is linked to a Health ID.' }
      : { icon: Users, title: 'None linked yet', description: 'Registrations move here once they are linked to a Health ID.' }

  return (
    <DeptPage title="Outreach" description="People registered in the field, and what each one needs next." className="hid-ehr-dept-outreach-home"
      primaryAction={actions}>
      <div className="flex flex-col gap-6">
        {/* No signal, then what couldn't be read again, at the top where they are seen (phone round 2, M10). */}
        {offline ? <NoSignalBanner>{group ? undefined : NO_SIGNAL_DEVICE_TEXT}</NoSignalBanner> : null}
        {canReadCases && casesRefreshError ? <Alert intent="error" title="Couldn’t refresh registrations">{cases.error}</Alert> : null}
        {canReadCampaigns && campaignsRefreshError ? <Alert intent="error" title="Couldn’t refresh campaigns">{campaigns.error}</Alert> : null}
        {switcher ? <SectionSwitcher sections={sections} section={section} onSection={onSection} /> : null}
        {top}
        {onFollowUps ? <FollowUpsLink onOpen={onFollowUps} className={canReadCases ? hiddenOnPhone('registrations') : undefined} /> : null}
        {canReadCases ? (
          <section aria-labelledby="outreach-cases-heading" className={cx('flex flex-col gap-3', hiddenOnPhone('registrations'))}>
            <h2 id="outreach-cases-heading" className="m-0 text-title-2 text-ink">Registrations</h2>
            <OutreachNumbers cases={cases.value} more={cases.more.available} totals={totals} waitingOnPhone={waitingOnPhone}
              checksWaitingOnPhone={checksWaitingOnPhone} label="Registration numbers" />
            {/* On a phone the search comes first, above the tabs (phone round 2, M9); a wider screen keeps it on the right. */}
            <div className="flex flex-col gap-3 @xl:flex-row @xl:flex-wrap @xl:items-center @xl:justify-between">
              <div className="flex min-w-0 items-center gap-2 @xl:order-last @xl:w-80">
                <label htmlFor="outreach-search" className="sr-only">Search Outreach</label>
                <Input id="outreach-search" type="search" icon={Search} className="min-w-0 flex-1" value={search} autoComplete="off"
                  placeholder="Search by name or Health ID" onChange={event => { setSearch(event.target.value); setPage(0) }} />
                {search ? <EhrButton variant="secondary" onClick={() => { setSearch(''); setPage(0); focus('outreach-search') }}>Clear search</EhrButton> : null}
              </div>
              <div className="min-w-0">
                <FilterTabs label="Show registrations" value={tab} onChange={value => { setTab(value); setPage(0) }} options={[
                  { value: 'waiting', label: 'Waiting to link', count: waiting.length },
                  { value: 'done', label: 'Linked', count: all.length - waiting.length },
                  { value: 'all', label: 'All', count: all.length },
                  ...(checksKnown ? [{ value: 'noChecks' as const, label: 'No health checks yet', count: noChecks.length }] : []),
                ]} />
              </div>
            </div>
            <PageState loading={cases.loading} error={listed ? null : cases.error || null} hasData={listed} onRetry={() => void cases.refresh()}
              what="registrations" empty={empty}>
              <ul aria-label="Registrations" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
                {rows.slice(shownPage * PAGE_SIZE, (shownPage + 1) * PAGE_SIZE).map(item => (
                  <CaseCard key={item.id} item={item} campaign={campaignOf(item.campaignId)} canLink={canLink} group={group} onOpen={() => onOpenCase(item)}
                    checksKept={checksByCase?.get(item.id)} sensitiveKept={sensitiveByCase?.get(item.id)} />
                ))}
              </ul>
              {rows.length > PAGE_SIZE ? (
                <nav className="hid-ehr-dept-outreach-pages" aria-label="Registration case pages">
                  {/* Unavailable at the first and last page, not disabled: a disabled button would lose the focus it has. */}
                  <EhrButton variant="secondary" className="hid-ehr-dept-outreach-unavailable" aria-disabled={first || undefined}
                    onClick={() => { if (!first) setPage(shownPage - 1) }}>Previous page</EhrButton>
                  <span>Page {shownPage + 1} of {pages}</span>
                  <EhrButton variant="secondary" className="hid-ehr-dept-outreach-unavailable" aria-disabled={last || undefined}
                    onClick={() => { if (!last) setPage(shownPage + 1) }}>Next page</EhrButton>
                </nav>
              ) : null}
            </PageState>
            {/* Outside the list's state: a search or tab that matches none of those loaded can still look further. */}
            {listed ? <ShowMore more={cases.more} shown={all.length} searching={search.trim() !== ''} /> : null}
          </section>
        ) : null}
        {canReadCampaigns ? (
          <section aria-labelledby="outreach-campaigns-heading" className={cx('flex flex-col gap-3', hiddenOnPhone('campaigns'))}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="outreach-campaigns-heading" className="m-0 text-title-2 text-ink">Campaigns</h2>
              {onNewCampaign ? <Button id="outreach-new-campaign" icon={Plus} onClick={onNewCampaign}>New campaign</Button> : null}
            </div>
            <PageState loading={campaigns.loading} error={campaigns.value ? null : campaigns.error || null} hasData={campaigns.value !== null}
              onRetry={() => void campaigns.refresh()} what="campaigns" rows={2}
              empty={campaigns.value?.length === 0 ? group && onNewCampaign
                ? { icon: Megaphone, title: 'Create your first campaign', description: 'A campaign is one outreach event or drive: '
                  + 'its name, dates and what you offer. You become its first admin, and people are registered into it.',
                action: <Button variant="primary" icon={Plus} onClick={onNewCampaign}>Create your first campaign</Button> }
                : { icon: Megaphone, title: NO_CAMPAIGNS, description: EMPTY_REFRESH,
                  action: <Button icon={RotateCcw} onClick={() => { if (!campaigns.loading) void campaigns.refresh() }}>Refresh</Button> } : null}>
              <Card as="div">
                <ul aria-label="Campaigns" className="m-0 list-none divide-y divide-line p-0">
                  {(campaigns.value ?? []).map(campaign => (
                    <li key={campaign.id}>
                      <button type="button" id={`outreach-campaign-${campaign.id}-open`} onClick={() => onOpenCampaign(campaign)}
                        className="flex w-full cursor-pointer items-center gap-3 border-0 bg-transparent px-5 py-3.5 text-left text-ink hover:bg-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring-color)]">
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="font-semibold break-words">{campaign.name}</span>
                          <span className="text-[0.8125rem] text-ink-3">{servicesText(campaign.services)} · starts {dateText(campaign.startsAt)}</span>
                        </span>
                        <Badge size="sm" className="shrink-0" tone={campaign.status === 'active' ? 'success' : 'neutral'}>{campaignStatusLabel(campaign.status)}</Badge>
                        <ChevronRight className="size-4 shrink-0 text-ink-3" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            </PageState>
          </section>
        ) : null}
        {bottom ? <div className={hiddenOnPhone('team')}>{bottom}</div> : null}
      </div>
    </DeptPage>
  )
}

const SECTION_LABEL: Record<Section, string> = { registrations: 'Registrations', campaigns: 'Campaigns', team: 'Team' }

/**
 * Registrations | Campaigns | Team at the top of the list on a phone (M14), one section shown at a time; a wider screen
 * shows them all, one under another, and no switcher. Each choice is a 48px button that says whether it is the one shown.
 */
function SectionSwitcher({ sections, section, onSection }: {
  readonly sections: readonly Section[]
  readonly section: Section
  readonly onSection: (section: Section) => void
}) {
  return (
    <nav aria-label="Outreach sections" className="@xl:hidden">
      <ul className={cx('m-0 grid list-none gap-1 rounded-xl bg-tray p-1', sections.length > 2 ? 'grid-cols-3' : 'grid-cols-2')}>
        {sections.map(item => (
          <li key={item} className="min-w-0">
            <button type="button" id={`outreach-section-${item}`} aria-pressed={item === section} onClick={() => onSection(item)}
              className={cx('min-h-12 w-full cursor-pointer rounded-lg border-0 px-2 py-2 text-[0.9375rem] leading-tight font-medium [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring-color)]',
                item === section ? 'bg-surface text-ink shadow-sm' : 'bg-transparent text-ink-2 hover:text-ink')}>
              {SECTION_LABEL[item]}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/**
 * What Outreach says to a membership with neither campaign nor registration read, as the classic page does
 * (staff/routes/Operations.tsx Outreach); the frame shows it at the address. Screens name no permission (the owner's
 * rule), and no role holds Outreach on hid-system main (migration 0091), so like Document OCR it says to everyone that
 * it isn't available yet, asking nobody (NO_OUTREACH, the owner's answer of 2 November).
 */
export function OutreachRefusal() {
  return <DeptUnavailable title="Outreach unavailable" message={NO_OUTREACH} />
}

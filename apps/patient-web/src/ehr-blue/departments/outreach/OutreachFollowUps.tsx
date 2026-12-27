import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { isHidApiError } from '@hid/http'
import { EhrSelect } from '@hid/ui/ehr'
import { ArrowLeft, ChevronDown, ChevronRight, CircleCheck, ClipboardList, RotateCcw } from 'lucide-react'
import { PageState } from '../../../kasuwa/parts'
import { Alert, Badge, Button, Card, CardHeader } from '../../../kasuwa/ui'
import { staffApi, type OutreachCampaign, type OutreachFollowUp, type OutreachFollowUpField } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { DeptPage } from '../parts/DeptPage'
import { DeptFacts } from '../parts/DeptRecord'
import { countText, dateText } from '../parts/format'
import { noConnection } from './offlineQueue'
import { useLeaveGuard, type LeaveGuard } from './outreachHistory'
import { OutreachField, phoneText } from './outreachParts'
import { noteFollowUpsNotServed } from './outreachServed'
import { FOLLOW_UP_NOT_RECORDED, followUpMissing, followUpText, SensitiveTests } from './SensitiveTests'

/*
 * "Follow-up needed" (hid-system#447): the people whose reactive or positive result is saved with its follow-up not
 * recorded yet (the result given in person, post-test counselling, where they were referred). Nothing left empty stops a
 * save (the owner's decision of 17 Dec 2026), so this list is what keeps such a result from being forgotten.
 *
 * The rules agreed with the backend (hid-system docs/INTERFACE_CONTRACT.md 48.8.1):
 * - The list never says which test, the result, or how many: it may be open on a phone in a crowd. The person's own page
 *   shows that, to those who may read it. "Follow-up not recorded" is said only here and in the person's sensitive tests,
 *   never on a card or beside a name elsewhere, where it would say a result was reactive.
 * - Online only: read when a person opens the list or asks for it again, never on a timer or after a save, and never tried
 *   again by itself. It stays in this page's memory while the list, or someone opened from it, is on screen, and is let go
 *   when they leave it. Never on the device, in telemetry or in an export, and not in "No signal" mode.
 * - Offered only to a membership that may read sensitive results, and not once Outreach has answered 404 (an Outreach
 *   before it).
 * - A person recorded here leaves the list at once by what the save answered, with no read of the list.
 */

export const FOLLOW_UPS_TITLE = 'Follow-up needed'
export const FOLLOW_UPS_ABOUT = 'People with something still to be recorded after a test, longest waiting first. Open each one to record it.'
export const FOLLOW_UPS_PRIVATE = 'Keep this list private. Don’t leave it open where other people can see your screen.'
export const FOLLOW_UPS_BUSY = 'Many people are opening this list right now. Try again in a moment.'
/**
 * Any other 503. The gateway answers Outreach's own OUTREACH_FOLLOW_UPS_BUSY as 503 UPSTREAM_UNAVAILABLE, the same as when
 * Outreach is down, so both reasons are allowed for.
 */
export const FOLLOW_UPS_UNAVAILABLE = 'This list can’t be opened right now. Many people may be opening it at once. Try again in a moment.'
export const FOLLOW_UPS_NEED_SIGNAL = 'This list needs signal. It is never kept on this device. Try again when there is signal.'
export const FOLLOW_UPS_NOT_SERVED = 'This list isn’t available yet.'
export const FOLLOW_UPS_NOT_ALLOWED = 'Your role can’t open this list. Ask your clinical lead.'
export const FOLLOW_UPS_CHANGED = 'This list has changed. Press Refresh to read it again.'
export const FOLLOW_UPS_FAILED = 'This list could not be loaded. Please try again.'
export const FOLLOW_UP_LEAVE = 'You have a follow-up that isn’t saved. Leave anyway?'

/** Why the list could not be read, in fixed words. */
export function followUpsProblem(caught: unknown): string {
  if (noConnection(caught)) return FOLLOW_UPS_NEED_SIGNAL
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
  readonly loading: 'list' | 'more' | null
  /** Why the last read failed, and which one. */
  readonly problem: { readonly of: 'list' | 'more'; readonly text: string } | null
}
const NOTHING_READ: FollowUpsRead = { campaignId: '', items: null, total: 0, nextCursor: null, loading: null, problem: null }

export interface FollowUpList extends FollowUpsRead {
  /** Reads the list from its start, everyone's or one campaign's. */
  readonly read: (campaignId: string) => void
  /** Reads the next page: how many were added, or null when none could be. */
  readonly more: () => Promise<number | null>
  /** What a person's own page just said is still missing for them (none: they leave the list). */
  readonly settle: (caseId: string, missing: readonly OutreachFollowUpField[]) => void
}

/** The list for the working facility, kept while `open` (the list, or someone opened from it, is on screen) and then let go. */
export function useFollowUpList(facilityId: string | undefined, open: boolean): FollowUpList {
  const [state, setState] = useState<FollowUpsRead>(NOTHING_READ)
  const latest = useRef(state)
  latest.current = state
  const request = useRef<AbortController | null>(null)
  const forget = useCallback(() => {
    request.current?.abort()
    request.current = null
    setState(NOTHING_READ)
  }, [])
  useEffect(() => (open ? forget : undefined), [open, facilityId, forget])

  const ask = useCallback(async (campaignId: string, before: string | undefined) => {
    if (!facilityId) return null
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      const page = await staffApi.outreachFollowUps(facilityId, { ...(campaignId ? { campaignId } : {}), ...(before ? { before } : {}) }, controller.signal)
      return controller.signal.aborted ? null : page
    } catch (caught) {
      if (controller.signal.aborted) return null
      if (isHidApiError(caught) && caught.status === 404) noteFollowUpsNotServed()
      setState(current => ({ ...current, loading: null, problem: { of: before ? 'more' : 'list', text: followUpsProblem(caught) } }))
      return null
    }
  }, [facilityId])

  const read = useCallback((campaignId: string) => {
    // What was read stays on screen while it is read again, but never another campaign's.
    setState(current => ({ ...(current.campaignId === campaignId ? current : NOTHING_READ), campaignId, loading: 'list', problem: null }))
    void ask(campaignId, undefined).then(page => {
      if (page) setState({ campaignId, items: page.items, total: page.total, nextCursor: page.nextCursor ?? null, loading: null, problem: null })
    })
  }, [ask])

  const more = useCallback(async () => {
    const { campaignId, nextCursor, loading } = latest.current
    if (!nextCursor || loading) return null
    setState(current => ({ ...current, loading: 'more', problem: null }))
    const page = await ask(campaignId, nextCursor)
    if (!page) return null
    const held = new Set((latest.current.items ?? []).map(item => item.caseId))
    const added = page.items.filter(item => !held.has(item.caseId))
    setState(current => ({ ...current, items: [...(current.items ?? []), ...added], total: page.total, loading: null, problem: null,
      // A cursor that does not move on would offer the same page for ever.
      nextCursor: page.nextCursor && page.nextCursor !== nextCursor ? page.nextCursor : null }))
    return added.length
  }, [ask])

  const settle = useCallback((caseId: string, missing: readonly OutreachFollowUpField[]) => {
    setState(current => {
      if (!current.items?.some(item => item.caseId === caseId)) return current
      if (missing.length > 0) return { ...current, items: current.items.map(item => (item.caseId === caseId ? { ...item, missing } : item)) }
      return { ...current, items: current.items.filter(item => item.caseId !== caseId), total: Math.max(0, current.total - 1) }
    })
  }, [])

  return { ...state, read, more, settle }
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
          <span className="text-[13px] text-ink-2">See who still has something to be recorded after a test.</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-ink-3" aria-hidden />
      </button>
    </Card>
  )
}

const personOpenId = (caseId: string) => `outreach-follow-up-${caseId}-open`
const ageOf = (item: OutreachFollowUp) => (item.ageYears === null || item.ageYears === undefined ? 'Age not recorded' : countText(item.ageYears, 'year'))
const nameOf = (item: OutreachFollowUp) => item.fullName?.trim() || 'Name not recorded'

/** The list: who is waiting, since when, and what is still to be recorded. Never a test, a result, how many, or a phone number. */
export function OutreachFollowUpsPage({ list, campaigns, onOpen, onBack }: {
  readonly list: FollowUpList
  /** The campaigns this membership can read, for their names and to look at one campaign's; none when it reads none. */
  readonly campaigns: readonly OutreachCampaign[]
  /** Opens a person; focus comes back to the button named. */
  readonly onOpen: (item: OutreachFollowUp, returnFocus: string) => void
  readonly onBack: () => void
}) {
  const focus = useFocusById()
  const [said, setSaid] = useState('')
  const { items, total, loading, problem, campaignId } = list
  const refresh = () => { if (!loading) { setSaid(''); list.read(campaignId) } }
  const count = total === 1 ? '1 person is waiting.' : `${total} people are waiting.`
  const more = async () => {
    if (loading) return
    setSaid('')
    const added = await list.more()
    if (added !== null) setSaid(added > 0 ? `${countText(added, 'more person', 'more people')} added below.` : 'No one else is waiting.')
  }
  return (
    <DeptPage title={FOLLOW_UPS_TITLE} description={FOLLOW_UPS_ABOUT} onBack={onBack}
      primaryAction={<Button icon={RotateCcw} aria-busy={loading === 'list' || undefined} aria-disabled={loading !== null || undefined}
        className="hid-ehr-dept-outreach-unavailable" onClick={refresh}>Refresh</Button>}>
      <div className="flex flex-col gap-4">
        <p className="m-0 text-body text-ink-2">{FOLLOW_UPS_PRIVATE}</p>
        {campaigns.length > 1 ? (
          <div className="@xl:max-w-sm">
            <OutreachField id="outreach-follow-ups-campaign" label="Campaign">
              <EhrSelect id="outreach-follow-ups-campaign" value={campaignId} onChange={event => { setSaid(''); list.read(event.target.value) }}>
                <option value="">Everyone</option>
                {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
              </EhrSelect>
            </OutreachField>
          </div>
        ) : null}
        {/* Mounted throughout, so how many wait is announced once read. */}
        <p role="status" className="m-0 text-body font-medium text-ink">{items !== null && loading !== 'list' && total > 0 ? count : ''}</p>
        {items !== null && problem?.of === 'list' ? <Alert intent="error" title="Couldn’t refresh this list">{problem.text}</Alert> : null}
        <PageState loading={loading === 'list'} error={items === null && problem ? problem.text : null} hasData={items !== null} onRetry={refresh} what="this list"
          empty={items?.length === 0 && !list.nextCursor
            ? { icon: CircleCheck, title: 'No one is waiting', description: 'Every follow-up here has been recorded.' } : null}>
          <ul aria-label="People waiting for a follow-up" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3 p-0">
            {(items ?? []).map(item => {
              const campaign = campaigns.find(other => other.id === item.campaignId)
              return (
                <li key={item.caseId} className="flex min-w-0 overflow-hidden rounded-2xl bg-surface shadow-[var(--shadow-card)] ring-1 ring-line">
                  <button type="button" id={personOpenId(item.caseId)} onClick={() => onOpen(item, personOpenId(item.caseId))}
                    className="flex w-full cursor-pointer flex-col gap-1.5 border-0 bg-transparent p-4 text-left text-ink transition-colors hover:bg-subtle active:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring-color)] sm:p-5">
                    <span className="text-[18px] font-semibold leading-tight break-words">{nameOf(item)}</span>
                    <span className="text-[14px] text-ink-2">{ageOf(item)}{campaign ? ` · ${campaign.name}` : ''}</span>
                    <Badge size="sm" tone="warn" className="self-start">{FOLLOW_UP_NOT_RECORDED}</Badge>
                    <span className="text-[14px] text-ink">{followUpText(followUpMissing(item.missing))}</span>
                    <span className="mt-2 border-t border-line pt-2 text-[13px] text-ink-3 tabular">Waiting since {dateText(item.waitingSince)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </PageState>
        {items !== null && list.nextCursor ? (
          <div className="flex flex-col items-start gap-2">
            {items.length === 0 ? <p className="m-0 text-body text-ink-2">Everyone shown here has been recorded. Show more to see who else is waiting.</p> : null}
            <Button id="outreach-follow-ups-more" icon={ChevronDown} className="hid-ehr-dept-outreach-unavailable" aria-busy={loading === 'more' || undefined}
              aria-disabled={loading !== null || undefined} onClick={() => void more().then(() => focus('outreach-follow-ups-more'))}>
              {loading === 'more' ? 'Loading more…' : 'Show more'}</Button>
            {problem?.of === 'more' ? <Alert intent="error" live={false}>{problem.text}</Alert> : null}
          </div>
        ) : null}
        <p role="status" className="sr-only">{said || (problem?.of === 'more' ? problem.text : '')}</p>
      </div>
    </DeptPage>
  )
}

/**
 * One person opened from the list: who they are and how to reach them, and the follow-up still to be recorded. Opened by
 * their registration's id, so it works for anyone on the list, not only the registrations loaded on Outreach's page.
 */
export function OutreachFollowUpPerson({ facilityId, accountId, item, campaign, canWrite, keepOnDevice, onFollowUp, onBack, leaveRef }: {
  readonly facilityId: string
  readonly accountId?: string
  /** The person as the list answered them. */
  readonly item: OutreachFollowUp
  readonly campaign: OutreachCampaign | undefined
  /** outreach.sensitive-test.write: otherwise the results are read only. */
  readonly canWrite: boolean
  /** Health ID Outreach's own site: a save with no signal is kept on this phone and sent later, as any sensitive result's. */
  readonly keepOnDevice: boolean
  readonly onFollowUp: (missing: readonly OutreachFollowUpField[]) => void
  readonly onBack: () => void
  readonly leaveRef: MutableRefObject<LeaveGuard | null>
}) {
  const [unsaved, setUnsaved] = useState(false)
  const leave = (go: () => void) => { if (!unsaved || window.confirm(FOLLOW_UP_LEAVE)) go() }
  useLeaveGuard(leaveRef, leave)
  const back = () => leave(onBack)
  const backLabel = 'Back to Follow-up needed'
  // A number a phone can call; one Outreach sends masked, or none, is only said.
  const calls = /^\+?\d{7,15}$/.test(item.phone ?? '')
  return (
    <DeptPage title={nameOf(item)} onBack={back} backLabel={backLabel}>
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader as="h2" title="Registration" />
          <div className="p-5"><DeptFacts facts={[
            { label: 'Age', value: ageOf(item) },
            { label: 'Phone number', value: calls ? <a href={`tel:${item.phone}`} className="font-medium text-brand-ink underline underline-offset-2">{phoneText(item.phone)}</a> : phoneText(item.phone) },
            { label: 'Campaign', value: item.campaignId ? campaign?.name ?? 'A campaign not listed here' : 'No campaign' },
            { label: 'Waiting since', value: dateText(item.waitingSince) },
          ]} /></div>
        </Card>
        <SensitiveTests facilityId={facilityId} caseId={item.caseId} tests={[]} ageYears={item.ageYears ?? undefined} canWrite={canWrite} accountId={accountId}
          keepOnDevice={keepOnDevice} followUpOnly onFollowUp={onFollowUp} onUnsaved={setUnsaved} />
        <Button icon={ArrowLeft} className="self-start" onClick={back}>{backLabel}</Button>
      </div>
    </DeptPage>
  )
}

import type { OutreachCampaign, OutreachCase } from '../../../staff/api'

/*
 * What this Outreach serves, as its answers have shown it, remembered for the rest of the session: in this module's
 * memory only, never in browser storage, so a reload starts again from nothing. A registration list that is empty (the
 * day's first registration) or can't be read (no signal) says nothing, and what was seen before still holds.
 *
 * - Health checks (0118): registrations carry `hasScreening`. Then the form asks for the area and takes longer notes.
 * - Health ID by email (0119): registrations carry `healthId`.
 * - Health ID with no email (0120): registrations carry `healthIdStatus`, unless its route answered 404 (not served),
 *   which then holds for the session.
 * - Health check fields added since 0118 (0170): the screening read's `offers.fields`, as last read (a later read
 *   replaces it, so a field Outreach stops offering goes). Kept for "No signal" mode too (offlineStart.ts), so a device
 *   that starts with no signal shows the fields Outreach took. Never the sensitive tests: which tests Outreach offers
 *   is kept apart (HealthChecks.tsx's sensitiveOfferedFor, codes only, and "No signal" mode's facts on Health ID
 *   Outreach's own site), and their results only in sensitiveQueue.ts until sent.
 *
 * - Correcting a saved age (0180): taken as served until its route answers 404 (not served), which then holds for the
 *   session.
 *
 * - "Follow-up needed" (hid-system#447): offered until its route answers 404 (not served), then not for some minutes. Then
 *   it is offered again, as it may be served by now, and one press says. Nothing asks for it by itself: the list is read
 *   only when a person opens it. Only that is remembered here, never who is on it.
 *
 * Also which campaigns have ended, as far as Health ID has said (campaignHasEnded).
 *
 * Each is true once seen (served), false while only answers without it have been seen, and undefined while nothing
 * has been seen. Copy only: Outreach decides what it takes.
 */

type Known = boolean | undefined

let healthChecks: Known
let emailHealthId: Known
let unverifiedHealthId: Known
let unverifiedRefused = false
let ageCorrectionRefused = false
/** When Outreach last answered that it doesn't serve "Follow-up needed" (this page's running clock), or null. */
let followUpsRefusedAt: number | null = null
/** How long "Follow-up needed" isn't offered after that. */
export const FOLLOW_UPS_AGAIN_MS = 10 * 60_000
let screeningFields: readonly string[] | undefined
/** The latest time Health ID wrote on anything read this session, with this page's own running clock when it was read. */
let serverTime: { readonly at: number; readonly read: number } | null = null
const endedCampaigns = new Set<string>()

const serverNow = () => (serverTime ? serverTime.at + Math.max(0, performance.now() - serverTime.read) : null)

/** Learns what time it is at Health ID, at the least, from the times it wrote on what it answered. */
export function noteServerTimes(times: Iterable<string | null | undefined>): void {
  for (const time of times) {
    const at = Date.parse(time ?? '')
    if (at > (serverNow() ?? -Infinity)) serverTime = { at, read: performance.now() }
  }
}

/** Health ID refused a change of a saved result because this campaign has ended (409 OUTREACH_CAMPAIGN_ENDED). */
export function noteCampaignEnded(campaignId: string | null | undefined): void {
  if (campaignId) endedCampaigns.add(campaignId)
}

/** Whether Health ID has refused a change in this campaign as it has ended (noteCampaignEnded): that is never undone. */
export function knownEndedCampaign(campaignId: string): boolean {
  return endedCampaigns.has(campaignId)
}

/**
 * Whether Health ID is known to take a campaign as ended: closed, refused so before, or past its end by a time Health ID
 * itself wrote. Never by the phone's clock, which may be wrong: a running campaign is never taken for an ended one, and
 * one that has ended may be taken for running until Health ID says otherwise (it refuses the change then).
 */
export function campaignHasEnded(campaign: Pick<OutreachCampaign, 'id' | 'status' | 'endsAt'> | null | undefined): boolean {
  if (!campaign) return false
  if (campaign.status === 'closed' || endedCampaigns.has(campaign.id)) return true
  const now = serverNow()
  return now !== null && Date.parse(campaign.endsAt ?? '') <= now
}

/** Learns what Outreach serves from registrations as it answered them (the list, or one just saved). */
export function noteOutreachRegistrations(items: readonly OutreachCase[] | null | undefined): void {
  if (!items?.length) return
  noteServerTimes(items.map(item => item.createdAt))
  const carry = (key: string) => items.some(item => key in item)
  healthChecks = healthChecks || carry('hasScreening')
  emailHealthId = emailHealthId || carry('healthId')
  unverifiedHealthId = !unverifiedRefused && (unverifiedHealthId || carry('healthIdStatus'))
}

/** Learns the health check fields Outreach offers, from a screening read that named them (or "No signal" mode's facts). */
export function noteScreeningOffers(fields: readonly string[]): void {
  screeningFields = [...fields]
}

/** Outreach answered 404 (route not served) to "No email or phone": not offered again, and not promised, this session. */
export function noteUnverifiedHealthIdNotServed(): void {
  unverifiedRefused = true
  unverifiedHealthId = false
}

/** Outreach answered 404 (route not served) to a corrected age: not offered again this session. */
export function noteAgeCorrectionNotServed(): void {
  ageCorrectionRefused = true
}

/** Whether "Correct the age" is offered: until Outreach has answered that it does not serve it. */
export function ageCorrectionServed(): boolean {
  return !ageCorrectionRefused
}

/** Outreach answered 404 to "Follow-up needed" (an Outreach before it): not offered for some minutes. */
export function noteFollowUpsNotServed(): void {
  followUpsRefusedAt = performance.now()
}
/** It answered with the list: it is served. */
export function noteFollowUpsServed(): void {
  followUpsRefusedAt = null
}

/** Which ways of making a Health ID at outreach are served, as far as is known this session. */
export type HealthIdRoutes = 'both' | 'email' | 'none'

export interface OutreachServed {
  /** Health checks, the area and longer notes: true once seen. */
  readonly healthChecks: boolean
  /** Health ID by email: true once seen, false when only registrations without it were seen, undefined when unknown. */
  readonly emailHealthId: Known
  /** The Health ID routes as the notice may promise them: 'none' while nothing is known. */
  readonly healthIdRoutes: HealthIdRoutes
  /** The health check fields added since 0118 that Outreach offers: undefined until a screening read named them. */
  readonly screeningFields: readonly string[] | undefined
  /** "Follow-up needed" may be offered: not for some minutes after its route answered 404. */
  readonly followUps: boolean
}

/** What is known this session. */
export function outreachServed(): OutreachServed {
  return {
    healthChecks: healthChecks === true,
    emailHealthId,
    healthIdRoutes: emailHealthId ? (unverifiedHealthId ? 'both' : 'email') : 'none',
    screeningFields,
    followUps: followUpsRefusedAt === null || performance.now() - followUpsRefusedAt > FOLLOW_UPS_AGAIN_MS,
  }
}

/** Forgets what was seen (tests). */
export function forgetOutreachServed(): void {
  healthChecks = undefined
  emailHealthId = undefined
  unverifiedHealthId = undefined
  unverifiedRefused = false
  ageCorrectionRefused = false
  followUpsRefusedAt = null
  screeningFields = undefined
  serverTime = null
  endedCampaigns.clear()
}

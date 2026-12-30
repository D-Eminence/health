import { lagosDay } from '@hid/ui/display'
import type { OutreachConsentLanguage } from '../../../staff/api'
import { caseMadeFor } from './sentRegistrations'
import { onForgetOutreachTab } from './tabMemory'
import { lagosDayInstant } from './outreachParts'
import type { ScreeningForm } from './screening'

/*
 * What the next person registered starts with from the last one (owner, 29 Dec 2026: "it should carry the drugs,
 * complaints too"): a queue at an outreach event shares its campaign, its area and its language, and often the medicines
 * given and the complaint.
 *
 * - The campaign, area and language of the last registration saved go on the next New registration, to change or remove.
 * - The medicines given and the main complaint of the last person whose health checks were saved go into the empty, never
 *   saved health checks of the one person registered here next, the first time they are opened (HealthChecks.tsx), where
 *   they are named above Save. A dose goes from adult to adult only: an adult's dose is wrong for a child.
 *
 * In this page's memory only: never in the browser's storage, and with no name. For one account at one facility and one
 * campaign, for NEXT_PERSON_KEEP_MS and never past the day it was saved on, and gone on sign-out. Nothing else about a
 * person is ever here: the types below are all there is.
 */

/** How long what is carried stays after it was last saved. */
export const NEXT_PERSON_KEEP_MS = 60 * 60 * 1000
/** A dose is carried only between two people known to be this old or older. */
export const DOSE_CARRIED_FROM_AGE = 18

/** The registration's shared details. */
export interface CarriedRegistration {
  readonly campaignId?: string
  readonly area?: string
  /** The language the notice was given in; none where the form asks for no agreement (a hospital's outreach team). */
  readonly language?: OutreachConsentLanguage
}
/** The health checks' shared details: at least one of the two. */
export interface CarriedChecks {
  readonly mainComplaint: string
  readonly medicines: ReadonlyArray<{ readonly name: string; readonly dose: string }>
}

/** From `at` until `until`. */
interface Held<T> { readonly value: T; readonly at: number; readonly until: number }
interface HeldChecks extends Held<CarriedChecks> {
  /** The campaign it was saved in. */
  readonly campaignId: string | undefined
  /** Its doses are an adult's. */
  readonly adult: boolean
  /** Whose they were (as `subject` below). */
  readonly from: string | undefined
}
interface Carried {
  readonly accountId: string
  readonly facilityId: string
  registration: Held<CarriedRegistration> | null
  checks: HeldChecks | null
  /** The person registered here since, their health checks not opened yet: the only one whose may start with `checks`. */
  next: string | null
}

let carried: Carried | null = null

/** Forgets all that is carried. */
export function forgetNextPerson(): void {
  carried = null
}
onForgetOutreachTab(forgetNextPerson)

/** Forgets what was carried for another account or another facility, as the session is confirmed for this one. */
export function keepNextPersonFor(accountId: string, facilityId: string | undefined): void {
  if (carried && (carried.accountId !== accountId || carried.facilityId !== facilityId)) carried = null
}

/** What is carried for this account and facility; what was carried for any other goes. */
function here(accountId: string, facilityId: string): Carried {
  keepNextPersonFor(accountId, facilityId)
  return carried ??= { accountId, facilityId, registration: null, checks: null, next: null }
}
/** For its hour, and never into another day (Nigeria's, whatever the phone's own time zone). */
function heldFrom(now: number): { readonly at: number; readonly until: number } {
  return { at: now, until: Math.min(now + NEXT_PERSON_KEEP_MS, Date.parse(lagosDayInstant(lagosDay(now))) + 24 * 60 * 60 * 1000) }
}
/** Not past its time, nor before it (a clock put back). */
const lasting = <T extends Held<unknown>>(held: T | null, now: number): T | null => (held && held.until > now && held.at <= now ? held : null)
const adultAt = (ageYears: number | null | undefined) => typeof ageYears === 'number' && ageYears >= DOSE_CARRIED_FROM_AGE

/** A person was registered here (`subject`, as their health checks are known by: HealthChecks.tsx). */
export function personRegistered(accountId: string, facilityId: string, subject: string, registration: CarriedRegistration, now = Date.now()): void {
  const place = here(accountId, facilityId)
  const { campaignId, area, language } = registration
  place.registration = campaignId || area || language ? { value: { ...(campaignId ? { campaignId } : {}), ...(area ? { area } : {}), ...(language ? { language } : {}) },
    ...heldFrom(now) } : null
  // Another campaign gives other medicines.
  if (place.checks && place.checks.campaignId !== (campaignId || undefined)) place.checks = null
  place.next = subject
}

/** What the next New registration starts with, or null. */
export function carriedRegistration(accountId: string, facilityId: string, now = Date.now()): CarriedRegistration | null {
  const place = here(accountId, facilityId)
  place.registration = lasting(place.registration, now)
  return place.registration?.value ?? null
}
/** Until when that holds; 0 with nothing carried. */
export function carriedRegistrationUntil(accountId: string, facilityId: string): number {
  return here(accountId, facilityId).registration?.until ?? 0
}
/** Its Remove: the registrations after this one start without it too, until another is saved. */
export function forgetCarriedRegistration(accountId: string, facilityId: string): void {
  here(accountId, facilityId).registration = null
}

/**
 * A person's health checks were saved, or kept on this device: theirs are what the person registered next starts with
 * (nobody registered before: `next` waits for that registration). `person`: their age, and the campaign they are in.
 */
export function checksSaved(accountId: string, facilityId: string, form: Pick<ScreeningForm, 'mainComplaint' | 'medicines'>,
  person: { readonly ageYears?: number | null; readonly campaignId?: string | null; readonly subject?: string } = {}, now = Date.now()): void {
  const place = here(accountId, facilityId)
  const mainComplaint = form.mainComplaint.trim()
  const medicines = form.medicines.filter(row => row.name.trim()).map(({ name, dose }) => ({ name, dose }))
  place.checks = mainComplaint || medicines.length
    ? { value: { mainComplaint, medicines }, campaignId: person.campaignId || undefined, adult: adultAt(person.ageYears), from: person.subject, ...heldFrom(now) } : null
  place.next = null
}

/**
 * What `subject`'s empty health checks start with, and until when, as they are opened; null for anyone but the person
 * registered here last. Answered once: opened again, their record never starts with it. Each dose comes only where both
 * people are adults, their ages known; else the medicine's name comes and its dose is empty.
 */
export function takeCarriedChecks(accountId: string, facilityId: string, subject: string, ageYears: number | null | undefined, now = Date.now()):
  { readonly value: CarriedChecks; readonly until: number } | null {
  const place = here(accountId, facilityId)
  if (place.next !== subject) return null
  place.next = null
  const checks = place.checks = lasting(place.checks, now)
  if (!checks) return null
  const doses = checks.adult && adultAt(ageYears)
  return { value: { ...checks.value, medicines: checks.value.medicines.map(({ name, dose }) => ({ name, dose: doses ? dose : '' })) }, until: checks.until }
}
/** The same person before and after their registration was sent from this page. */
const personOf = (subject: string | undefined) => (subject?.startsWith('pending-') ? caseMadeFor(subject.slice('pending-'.length)) ?? subject : subject)
/** Its Remove. `from`: only what came from this person, whose own were taken off again. */
export function forgetCarriedChecks(accountId: string, facilityId: string, from?: string): void {
  const place = here(accountId, facilityId)
  if (from === undefined || personOf(place.checks?.from) === personOf(from)) place.checks = null
}

/** The person a new registration was opened from, saved: said on it, with the way back to them. */
export interface SavedPerson {
  readonly name: string
  /** Where their work is kept ("on this device") when it is not at Health ID yet. */
  readonly where?: string
  /** The medicines saved for them, said where some had come from the person before. */
  readonly medicines?: string
  /** Left with nothing recorded for them, while what came from the person before was still offered: none of it was saved. */
  readonly noChecks?: boolean
  /** Something kept for them can't be sent as it is: never said to be saved. */
  readonly stuck?: true
  /** The campaign they were registered in has ended: nobody else can be registered in it. */
  readonly campaignEnded?: true
}
/** What "Next person" leaves behind for them: all at Health ID, waiting on this device or on this page only, or something that can't be sent as it is. */
export type LeftAs = 'saved' | 'device' | 'page' | 'stuck'
export function savedPerson(name: string, left: LeftAs, said: Pick<SavedPerson, 'medicines' | 'noChecks' | 'campaignEnded'> = {}): SavedPerson {
  if (left === 'stuck') return { name, stuck: true, ...(said.campaignEnded ? { campaignEnded: true } : {}) }
  return { name, ...(left === 'device' ? { where: 'on this device' } : left === 'page' ? { where: 'on this page only' } : {}), ...said }
}

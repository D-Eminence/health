import { useMemo } from 'react'
import { isHidApiError } from '@hid/http'
import type { PatientApi, PatientProfile, PatientRecords } from '../api'
import { usesNovuBackend } from '../backendContract'
import { saysNoAllergy } from '../oldTextsThatSayNone'
import type { ImportedHealthProfile } from '../importedRecords'
import { bloodGroupOf, genotypeOf, saysFact, type HealthFields, type HealthProfile, type ProfileDetails } from '../profileParity'
import { useSession } from '../session'
import { usePatientResource } from './usePatientResource'
import { neverSaved } from './HealthInformation'
import { contactsToCount, readEmergencyContacts, type ContactsView } from './AccountSafety'
import { completionServed, profileCompletion, type ProfileCompletion } from './profileCompletion'

/** A read a backend may not serve: its 404 is null, "not offered", and the section is not shown. */
export function servedOrNull<T>(read: (signal?: AbortSignal) => Promise<T>) {
  return async (signal?: AbortSignal): Promise<T | null> => {
    try { return await read(signal) } catch (caught) {
      if (isHidApiError(caught) && caught.status === 404) return null
      throw caught
    }
  }
}

const nothing = async (): Promise<null> => null

function loaders(api: PatientApi) {
  return {
    details: servedOrNull(api.profileDetails),
    health: servedOrNull(api.healthProfile),
    contacts: readEmergencyContacts(api),
  }
}

/**
 * The profile and the parity reads its completion counts (hid-1.0 parity B3), each in memory for the account under
 * its own name, so the profile and the overview share them. The emergency contacts are read only once Identity serves
 * the completion; before it, nothing more than the profile is asked of it.
 */
export function useProfileSources() {
  const { api } = useSession()
  const load = useMemo(() => loaders(api), [api])
  // First, so it is the first read a page sends.
  const profile = usePatientResource(api.profile)
  const details = usePatientResource<ProfileDetails | null>(load.details, 'profile-details')
  const health = usePatientResource<HealthProfile | null>(load.health, 'health-profile')
  // An answer with no body reads as undefined, not null (HCS-28): it is no profile either, and nothing more is asked.
  const counted = profile.data != null && !profile.error && completionServed(profile.data)
  const contacts = usePatientResource<ContactsView | null>(counted ? load.contacts : nothing, counted ? 'emergency-contacts' : 'emergency-contacts-unread')
  return { profile, details, health, contacts }
}

/** hid-system main sends no hid-1.0 health details with the records, so none are read for them there. */
const noRecords = async (): Promise<PatientRecords | null> => null

/** The records, for the hid-1.0 health details Novu sends with them (importedHealthProfile, null for anyone else). */
export function useOldDetails() {
  const { api } = useSession()
  return usePatientResource<PatientRecords | null>(usesNovuBackend() ? api.records : noRecords)
}

export type Read<T> = Pick<ReturnType<typeof usePatientResource<T>>, 'data' | 'loading' | 'error' | 'reload'>

/** Reads both again with one press, where neither came: one of them alone would only change what is missing. */
const both = (a: Read<unknown>, b: Read<unknown>) => async () => { await Promise.all([a.reload(), b.reload()]) }

/** The read of the hid-1.0 details while they are not known; null once they are. */
const oldDetailsMissing = (health: Read<HealthProfile | null>, records: Read<PatientRecords | null>) =>
  usesNovuBackend() && records.data === null && (records.loading || records.error) ? { ...records, reload: health.error ? both(health, records) : records.reload } : null

/**
 * The same, while the patient's own have never been saved: null when nothing waits for them. That they never were stays so
 * when a later read of their own fails.
 */
export function oldDetailsAwaited(health: Read<HealthProfile | null>, records: Read<PatientRecords | null>): Read<PatientRecords | null> | null {
  return health.data !== null && neverSaved(health.data) ? oldDetailsMissing(health, records) : null
}

/** What a card says in the place of blood group, genotype and allergies while they aren't known. */
export const HEALTH_UNAVAILABLE = 'Health details unavailable', HEALTH_LOADING = 'Loading health details…'

/** An old blood group or genotype, only where it says something. */
const oldFact = (text: string | undefined) => text && saysFact(text) ? text : null
/** Old allergies, whole; not where they only say that there is none: an old "NKDA" on the card would read as an answer of today. */
const oldWords = (text: string | undefined) => text && !saysNoAllergy(text) ? text : null

/**
 * Blood group, genotype and allergies as a Health ID card prints them, from what the patient saved here (`saved`) and what
 * they kept in hid-1.0 (`old`, given only until they first save). An old blood group or genotype is printed as the form
 * has it, where it is one of its choices. The same on the patient's own card and on one a link opens (CardShareView.tsx).
 */
export function printedHealth(saved: Pick<HealthFields, 'bloodGroup' | 'genotype' | 'allergies'> | null, old: ImportedHealthProfile['content'] | undefined) {
  const oldAllergies = oldWords(old?.allergies)
  return {
    bloodGroup: saved?.bloodGroup || bloodGroupOf(old?.blood_group) || oldFact(old?.blood_group),
    genotype: saved?.genotype || genotypeOf(old?.genotype) || oldFact(old?.genotype),
    allergies: saved?.allergies || oldAllergies, oldAllergies: !saved?.allergies && oldAllergies !== null,
  }
}

/**
 * The patient's health as the Health ID card prints it, the same on every page: what they saved here, or what they kept
 * in hid-1.0 until they first save (also where Health ID keeps none of their own, a 404); nothing rather than "Not added".
 * An empty place means that it was read and there is nothing to print: until then `healthNote` stands there, as a blank
 * card reads as if no allergy is recorded. `failed` is the read without which it isn't known, and its `reload` reads all
 * that is missing.
 */
export function cardHealth(health: Read<HealthProfile | null>, records: Read<PatientRecords | null>) {
  const never = health.data === null ? !health.loading && !health.error : neverSaved(health.data)
  const awaited = never ? oldDetailsMissing(health, records) : null
  const failed = health.error ? { ...health, reload: records.error ? both(health, records) : health.reload } : awaited?.error ? awaited : null
  const loading = !failed && (awaited !== null || (health.loading && health.data === null))
  const known = !failed && !loading
  const saved = known ? health.data : null
  const old = known && never ? records.data?.importedHealthProfile?.content : undefined
  return { failed, printed: { ...printedHealth(saved, old),
    healthNote: failed ? HEALTH_UNAVAILABLE : loading ? HEALTH_LOADING : null } }
}

/**
 * The completion once every source it counts has answered (a source that failed is left out of the count), or null
 * while Identity does not serve it or one is still being read for the first time.
 */
export function completionOf(profile: PatientProfile | null, sources: {
  details: { data: ProfileDetails | null; loading: boolean; error: string | null }
  health: { data: HealthProfile | null; loading: boolean; error: string | null }
  contacts: { data: ContactsView | null; loading: boolean; error: string | null }
}): ProfileCompletion | null {
  if (!profile || !completionServed(profile)) return null
  // The contacts are asked for only once the profile is in, and always answer something: until then they are pending.
  const pending = [sources.details, sources.health].some(source => source.loading && source.data === null && !source.error)
    || (sources.contacts.data === null && !sources.contacts.error)
  if (pending) return null
  return profileCompletion({
    profile,
    details: sources.details.error ? null : sources.details.data,
    health: sources.health.error ? null : sources.health.data,
    emergencyContacts: sources.contacts.error ? null : contactsToCount(sources.contacts.data),
  })
}

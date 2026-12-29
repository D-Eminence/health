import { useMemo } from 'react'
import { isHidApiError } from '@hid/http'
import type { PatientApi, PatientProfile, PatientRecords } from '../api'
import { usesNovuBackend } from '../backendContract'
import type { HealthProfile, ProfileDetails } from '../profileParity'
import { useSession } from '../session'
import { usePatientResource } from './usePatientResource'
import { neverSaved } from './HealthInformation'
import { allergyItems } from './HealthIdCard'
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

/** The read of the hid-1.0 details, while the patient's own have never been saved and they are not known; null when nothing waits for them. */
export function oldDetailsAwaited(health: Read<HealthProfile | null>, records: Read<PatientRecords | null>): Read<PatientRecords | null> | null {
  const starts = health.data !== null && !health.error && neverSaved(health.data)
  return starts && usesNovuBackend() && records.data === null && (records.loading || records.error) ? records : null
}

/**
 * What in the hid-1.0 details says that there is nothing: not printed on the card, where it would read as an answer of
 * today (Lane D's list, the same as the backend's); nor is a text without a single letter ("-", "?").
 */
const SAYS_NOTHING = new Set(['none', 'nil', 'no', 'nothing', 'nkda', 'nka', 'n/a', 'not applicable', 'unknown', 'not known', 'none known', 'no allergy',
  'no allergies', 'no known allergy', 'no known allergies', 'no known drug allergy', 'no known drug allergies', 'no allergies known'])
const saysSomething = (text: string) => /\p{L}/u.test(text) && !SAYS_NOTHING.has(text.trim().replace(/\s*\.+$/, '').replace(/\s+/g, ' ').toLowerCase())
const oldFact = (text: string | undefined) => text && saysSomething(text) ? text : null

/**
 * The patient's health as the Health ID card prints it, the same on every page: what they saved here, or what they kept
 * in hid-1.0 until they first save; nothing rather than "Not added". An empty place means that it was read and there is
 * nothing to print: until then `healthNote` stands there, as a blank card reads as if no allergy is recorded. `failed`
 * is the read without which it isn't known.
 */
export function cardHealth(health: Read<HealthProfile | null>, records: Read<PatientRecords | null>) {
  const awaited = oldDetailsAwaited(health, records)
  const failed = health.error ? health : awaited?.error ? awaited : null
  const loading = !failed && (awaited !== null || (health.loading && health.data === null))
  const saved = failed || loading ? null : health.data
  const old = saved && neverSaved(saved) ? records.data?.importedHealthProfile?.content : undefined
  return { failed, printed: {
    bloodGroup: saved?.bloodGroup || oldFact(old?.blood_group), genotype: saved?.genotype || oldFact(old?.genotype),
    allergies: saved?.allergies || allergyItems(old?.allergies).filter(saysSomething).join(', ') || null,
    healthNote: failed ? 'Health details unavailable' : loading ? 'Loading health details…' : null,
  } }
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

import { useEffect, useState } from 'react'
import { isHidApiError, isStoppedRequest } from '@hid/http'
import { onForgetOutreachTab, readTab, writeTab } from '../ehr-blue/departments/outreach/tabMemory'

/*
 * The outreach groups Health ID said this person's access has ended at (401 OUTREACH_MEMBERSHIP_ENDED, only ever answered to
 * an outreach group's own requests). The session itself goes on, and the refresh after that answer shows the group gone: the
 * request is then stopped here, never sent again, so what was answered is remembered to say why. Facility ids only, for this
 * tab, forgotten on sign-out. Copy only: it decides nothing about what is sent or kept.
 */

/** The clinical lead's words (30 December 2026), never "Sign in again to send them": signing in changes nothing. */
export const OUTREACH_ACCESS_ENDED = 'Your access to this group has ended. What is saved on this phone is not sent yet. Ask the organiser for a new invitation: after you accept it, it is sent by itself. After 14 days it can be deleted from this phone. Then it is gone.'
export const OUTREACH_MEMBERSHIP_ENDED_CODE = 'OUTREACH_MEMBERSHIP_ENDED'

const KEY = 'access-ended'
const listeners = new Set<() => void>()
// By facility, with when it was heard.
let ended: ReadonlyMap<string, number> | null = null
const known = (): ReadonlyMap<string, number> => {
  if (ended) return ended
  const kept = readTab<unknown>(KEY)
  ended = new Map(Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string').map(id => [id, 0]) : [])
  return ended
}
function keep(next: ReadonlyMap<string, number>) {
  ended = next
  writeTab(KEY, next.size ? [...next.keys()] : null)
  for (const listener of listeners) listener()
}
onForgetOutreachTab(() => { ended = new Map() })

/** The facility a request names, as its header does. */
const facilityOf = (headers: Readonly<Record<string, string>> | undefined) =>
  Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === 'x-facility-id')?.[1]

export const answersEnded = (error: unknown) => isHidApiError(error) && error.status === 401 && error.code === OUTREACH_MEMBERSHIP_ENDED_CODE

/**
 * Hears a refusal of a request (staff/api.ts): remembered only where it says that the person's access has ended. Answers how
 * to take that back, for one that turns out to be about somebody else.
 */
export function noteOutreachAccess(error: unknown, headers: Readonly<Record<string, string>> | undefined): () => void {
  const facilityId = answersEnded(error) ? facilityOf(headers) : undefined
  if (!facilityId || known().has(facilityId)) return () => undefined
  const at = Date.now()
  keep(new Map([...known(), [facilityId, at]]))
  return () => { if (known().get(facilityId) === at) keep(new Map([...known()].filter(([id]) => id !== facilityId))) }
}
/** Health ID answered a request at this facility sent (`sentAt`) after it had said so: they work there again. */
export function noteOutreachAnswered(headers: Readonly<Record<string, string>> | undefined, sentAt: number): void {
  const facilityId = known().size ? facilityOf(headers) : undefined
  if (facilityId && sentAt > (known().get(facilityId) ?? Infinity)) keep(new Map([...known()].filter(([id]) => id !== facilityId)))
}

/** Whether a send failed because the person's access to the group has ended: Health ID said so, or the request was stopped here after it had. */
export function outreachAccessEnded(error: unknown, facilityId: string): boolean {
  return answersEnded(error) || (isStoppedRequest(error) && known().has(facilityId))
}

/** The groups of `facilityIds` left out whose access has ended, as Health ID last said. */
export function useOutreachAccessEnded(facilityIds: readonly string[]): readonly string[] {
  const [, setChanged] = useState(0)
  useEffect(() => {
    const listener = () => setChanged(count => count + 1)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [])
  return [...known().keys()].filter(id => !facilityIds.includes(id))
}

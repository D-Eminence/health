import { formatTimeOrDateTime } from '@hid/ui/display'
import { useEffect, useRef, useState } from 'react'
import { staffApi } from '../../../staff/api'
import type { LabCall, LabCalls, WalkInCall } from '../../../staff/labWalkIns'
import type { Tone } from '../../../kasuwa/ui'
import { useCommerceRead } from '../commerce/useCommerceRead'
import { useTabReturn } from '../commerce/useTabReturn'
import { walkInAnswer } from './walkInAnswer'

/*
 * Whom the laboratory must still call about somebody who walked in: a critical result, one that changed or was taken back, a
 * new sample. The server says who, in what order, by when and what to say; the page works none of it out.
 */

/** What opens and saves the calls: the laboratory's own staff. A nurse, a doctor or an admin reads the work list without it. */
export const CALLS_PERMISSION = 'lab.result.enter'

/**
 * One row of the list, and one call to make: the tests of a request about which the same is to be said, and was done so far.
 * What must be checked or released first stands alone: that is done on the test's own page, and each has its own half hour.
 */
export interface CallGroup { readonly key: string; readonly first: LabCall; readonly calls: readonly LabCall[] }

/** One thing to tell about one test. */
export const callId = ({ workItemId, about }: Pick<LabCall, 'workItemId' | 'about'>) => JSON.stringify([workItemId, about])

export function callGroups(calls: readonly LabCall[]): CallGroup[] {
  const groups = new Map<string, LabCall[]>()
  for (const call of calls) {
    const alone = call.state === 'check_first' || call.state === 'release_first' ? call.workItemId : null
    const key = JSON.stringify([call.requestId, call.about, call.state ?? null, call.sensitive, call.say, call.warned, call.tries, call.lastTry?.at ?? null, call.carriedOnBy, alone])
    const group = groups.get(key)
    if (group) group.push(call)
    else groups.set(key, [call])
  }
  return [...groups].map(([key, group]) => ({ key, first: group[0]!, calls: group }))
}

/** The calls of a laboratory, read again when the person comes back to this tab, and whenever `again` changes. */
export function useLabCalls(facilityId: string | null, again?: unknown) {
  const read = useCommerceRead<LabCalls>(facilityId ? `lab-calls:${facilityId}` : null, signal => walkInAnswer(staffApi.labCalls(facilityId!, signal)))
  const { reload } = read
  // The list's first answer comes with this one's: only a later one asks again.
  const before = useRef(again)
  useEffect(() => {
    const had = before.current
    before.current = again
    if (had != null && had !== again) reload()
  }, [again, reload])
  useTabReturn(reload)
  return read
}

/** Whether something is still waited for after a second: until then nothing is said of it. */
export function useSlow(waiting: boolean): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setSlow(true), 1000)
    return () => { window.clearTimeout(timer); setSlow(false) }
  }, [waiting])
  return waiting && slow
}

const MINUTE = 60_000
/** The time, again every half minute: a call falls due while the page is open. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), MINUTE / 2)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

/** How long a critical result nobody could check waits before the patient may be warned. */
const WARN_AFTER_MS = 30 * MINUTE
export const mayWarn = ({ about, state, warned, since }: LabCall, now = Date.now()) =>
  about === 'critical' && state === 'check_first' && !warned && since !== null && now - Date.parse(since) >= WARN_AFTER_MS

/** By when, or how late it is. */
export function dueWords({ about, dueAt, lateAt, late }: LabCall, now = Date.now()): { readonly text: string; readonly tone: Extract<Tone, 'danger' | 'neutral'> } | null {
  const past = (at: string | null) => at !== null && Date.parse(at) <= now
  const never = about === 'critical' && lateAt ? `, never later than ${formatTimeOrDateTime(lateAt, now)}` : ''
  if (late || past(lateAt)) return { text: dueAt ? `Late. It was due by ${formatTimeOrDateTime(dueAt, now)}.` : 'Late.', tone: 'danger' }
  if (!dueAt) return null
  return past(dueAt) ? { text: `Due since ${formatTimeOrDateTime(dueAt, now)}${never}.`, tone: 'danger' } : { text: `Call by ${formatTimeOrDateTime(dueAt, now)}${never}.`, tone: 'neutral' }
}

const WHO: Readonly<Record<string, string>> = {
  patient: 'the patient', guardian: 'the adult with the child', outside_doctor: 'the doctor on the paper', hospital_doctor: 'a hospital’s doctor',
  second_contact: 'somebody else to call', other: 'somebody else',
}
export const whoText = (person: string | null) => WHO[person ?? ''] ?? 'somebody'

/** What was tried so far: "Tried 2 times, last at 13:05: the patient." */
export function triedWords({ tries, lastTry }: LabCall, now = Date.now()): string | null {
  if (tries < 1) return null
  const last = lastTry ? `last at ${formatTimeOrDateTime(lastTry.at, now)}${lastTry.person ? `: ${whoText(lastTry.person)}` : ''}` : ''
  return `${[tries === 1 ? 'Tried once' : `Tried ${tries} times`, last].filter(Boolean).join(', ')}.`
}

/** What to say, with the laboratory's own number in its place. */
export const saidWords = (say: readonly string[], phone: string | null) => say.map(sentence => sentence.replaceAll('{phone}', phone?.replaceAll(' ', '\u00a0') ?? 'the laboratory’s number'))

/** Whether the next step of this test's call is to call: not to check or to release it first. */
export const callNext = (call: WalkInCall | null | undefined, permissions: readonly string[]) =>
  call != null && call.state !== 'check_first' && call.state !== 'release_first' && permissions.includes(CALLS_PERMISSION)

/** The address of a call's own page: a test can have two, one about its result and one about a new sample. `warn` before the check. */
export const callAddress = ({ workItemId, about }: Pick<LabCall, 'workItemId' | 'about'>, warn = false) => `/provider/laboratory/calls/${encodeURIComponent(workItemId)}/${warn ? 'warn' : encodeURIComponent(about)}`

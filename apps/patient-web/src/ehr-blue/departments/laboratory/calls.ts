import { formatTimeOrDateTime } from '@hid/ui/display'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { staffApi } from '../../../staff/api'
import type { LabCall, LabCalls, ValueFor, WalkInCall, WalkInRequest, WalkInRow } from '../../../staff/labWalkIns'
import type { Tone } from '../../../kasuwa/ui'
import { useCommerceRead, type CommerceRead } from '../commerce/useCommerceRead'
import { useTabReturn } from '../commerce/useTabReturn'
import { surelyPrivate } from './asFile'
import { isChild } from './stage'
import { walkInAnswer } from './walkInAnswer'

/*
 * Whom the laboratory must still call about somebody who walked in: a critical result, one that changed or was taken back, a
 * new sample. The server says who, in what order, by when and what to say; the page works none of it out.
 */

/** What opens and saves the calls: the laboratory's own staff. A nurse, a doctor or an admin reads the work list without it. */
export const CALLS_PERMISSION = 'lab.result.enter'

const isReleased = ({ state }: Pick<WalkInCall, 'state'>) => state !== 'check_first' && state !== 'release_first'
type Doubted = Pick<LabCall, 'about' | 'swapOpen'>
/** Whether it has to be settled first whose sample it is. That holds back what is said of a result, never that one was taken back or that a new sample is needed. */
export const inDoubt = ({ about, swapOpen }: Doubted) => swapOpen && (about === 'critical' || about === 'correction')

/**
 * One row of the list, and one call to make: the tests of a request about which the same is to be said, and was done so far.
 * What must be checked or released first stands alone: that is done on the test's own page, and each has its own half hour.
 */
export interface CallGroup { readonly key: string; readonly first: LabCall; readonly calls: readonly LabCall[] }

const earliest = (times: readonly (string | null)[]) => times.filter(at => at !== null).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null
/** One row says the most urgent time of its tests. */
const urgent = (calls: readonly LabCall[]): LabCall => calls.length === 1 ? calls[0]!
  : { ...calls[0]!, dueAt: earliest(calls.map(({ dueAt }) => dueAt)), lateAt: earliest(calls.map(({ lateAt }) => lateAt)), late: calls.some(({ late }) => late) }

export function callGroups(calls: readonly LabCall[]): CallGroup[] {
  const groups = new Map<string, LabCall[]>()
  for (const call of calls) {
    const alone = isReleased(call) ? null : call.workItemId
    const key = JSON.stringify([call.requestId, call.about, call.state ?? null, inDoubt(call), call.sensitive, call.valueFor ?? null, call.say, call.warned, call.tries, call.lastTry?.at ?? null, call.carriedOnBy, alone])
    const group = groups.get(key)
    if (group) group.push(call)
    else groups.set(key, [call])
  }
  return [...groups].map(([key, group]) => ({ key, first: urgent(group), calls: group }))
}

const MINUTE = 60_000
/** Runs `again` every minute while the page is in view. */
export function useEveryMinute(again: () => void) {
  const latest = useRef(again)
  useLayoutEffect(() => { latest.current = again })
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') latest.current() }, MINUTE)
    return () => window.clearInterval(timer)
  }, [])
}

/**
 * What was read stays when its route, or the server, stops answering for a while: it goes on with the last answer, and says that it
 * couldn't be read. Where the route isn't there from the start (404, 501), it stays so until it answers.
 */
export function useLasting<T, R extends CommerceRead<T>>(key: string | null, read: R): R {
  const [kept, setKept] = useState<{ readonly key: string | null; readonly data: T | null }>({ key: null, data: null })
  if (read.data && (kept.key !== key || kept.data !== read.data)) setKept({ key, data: read.data })
  else if (read.status === 'off' && kept.key !== key) setKept({ key, data: null })
  if (kept.key !== key || read.data || (read.status !== 'off' && read.status !== 'error')) return read
  return kept.data ? { ...read, status: 'error', data: kept.data, error: read.error ?? 'Try again in a moment.' } : { ...read, status: 'off', data: null, error: null }
}

/** The laboratories whose calls were read since the website was opened: a page opened again knows that there is a list. */
export const callsSeen = new Set<string>()

/**
 * The calls of a laboratory. This list is the only reminder there is, so it is read again every minute, when the person comes
 * back to this tab, and whenever `again` changes; and once it was read it never goes away without a word.
 */
export function useLabCalls(facilityId: string, again?: unknown) {
  const key = `lab-calls:${facilityId}`
  const read = useLasting(key, useCommerceRead<LabCalls>(key, signal => walkInAnswer(staffApi.labCalls(facilityId, signal))))
  const { reload, data } = read
  useEffect(() => { if (data) callsSeen.add(key) }, [data, key])
  // The list's first answer comes with this one's: only a later one asks again.
  const before = useRef(again)
  useEffect(() => {
    const had = before.current
    before.current = again
    if (had != null && had !== again) reload()
  }, [again, reload])
  useTabReturn(reload)
  useEveryMinute(reload)
  return read.status === 'off' && callsSeen.has(key) ? { ...read, status: 'error' as const, data: null, error: 'Try again in a moment.' } : read
}

const isSame = (one: LabCall, other: LabCall) => one.workItemId === other.workItemId && one.about === other.about
/**
 * The newest list with what the server answered to a save. The answer may be older than the list, which is read again every minute, so
 * it says something only of what was `sent` with the save and is still on the list as it was then, and of calls that weren't `known` at
 * the press: one of those that is gone since was closed by somebody else.
 */
export function withAnswer(items: readonly LabCall[], sent: readonly LabCall[], answer: readonly LabCall[], known: readonly LabCall[]): LabCall[] {
  // That it is late is the clock's doing, and no news.
  const asItWas = (call: LabCall) => JSON.stringify({ ...call, late: null })
  const now = items.flatMap(call => {
    const was = sent.find(of => isSame(of, call)), said = answer.find(of => isSame(of, call))
    if (!was || was.resultVersion !== call.resultVersion) return [call]
    return !said ? [] : [asItWas(was) === asItWas(call) ? said : call]
  })
  const added = answer.filter(of => ![...items, ...sent, ...known].some(call => isSame(of, call))), at = now.findIndex(({ requestId }) => requestId === added[0]?.requestId)
  return at === -1 ? [...added, ...now] : [...now.slice(0, at), ...added, ...now.slice(at)]
}

/** Whether something is still waited for after a second: until then nothing is said of it. */
export function useSlow(waiting: boolean): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setSlow(true), 1000)
    return () => window.clearTimeout(timer)
  }, [waiting])
  return waiting && slow
}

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
/** From when that is; null where nobody knows since when it waits. */
export const warnableFrom = ({ since }: LabCall): number | null => since === null ? null : Date.parse(since) + WARN_AFTER_MS
/**
 * Whether the patient may be warned, without the value: of a result nobody could check for half an hour, and of one whose sample may
 * be somebody else's. That one at once if it is released; else it waits its half hour too, and the test is repeated first.
 */
export const mayWarn = (call: LabCall, now = Date.now()) => call.about === 'critical' && !call.warned
  && (isReleased(call) ? call.swapOpen : (call.state === 'check_first' || call.swapOpen) && (warnableFrom(call) ?? Infinity) <= now)
/** Whether the test is repeated before the patient is warned. */
export const repeatFirst = (call: LabCall) => !isReleased(call)

/** What comes first: to check the result, to release it, or to settle whose sample it is. Else the call itself. */
export function stepOf({ about, state, swapOpen }: Doubted & Pick<WalkInCall, 'state'>): 'check' | 'settle' | 'release' | 'call' {
  if (state === 'check_first') return 'check'
  if (inDoubt({ about, swapOpen })) return 'settle'
  return state === 'release_first' ? 'release' : 'call'
}
export const STEP_WORDS = { check: 'Check it', release: 'Release it' } as const
/** Where the patient is warned of this one: before its check on a page of its own. */
export const warnAddress = (call: LabCall) => callAddress(call, call.state === 'check_first')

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

const testOf = (call: LabCall, request: WalkInRequest | null) => request?.tests.find(({ workItemId }) => workItemId === call.workItemId)
/** Who hears the value, as the server says it of the call, or of the test in its request. A word not known here says nothing. */
const serversWord = (call: LabCall, request: WalkInRequest | null): ValueFor | null =>
  [call, testOf(call, request)].map(of => of?.valueFor).find(word => word === 'them' || word === 'in_person' || word === 'doctor') ?? null
/**
 * Who hears the value, by the server's word. Until it has one: under 18 the doctor alone, where the test is known to be private by
 * its name, by what the server says of the test, or by what the result says (`told`, once it was read).
 */
export function valueFor(call: LabCall, request: WalkInRequest | null, told: boolean): ValueFor {
  const word = serversWord(call, request), test = testOf(call, request)
  if (word) return word
  if (request && isChild(request) && (call.sensitive || test?.sensitive || test?.private || told || surelyPrivate(call.testName))) return 'doctor'
  return call.sensitive ? 'in_person' : 'them'
}
/** Under 18, without the server's word: who hears the value isn't known before the result is read. */
export const isWatched = (call: LabCall, request: WalkInRequest | null) => serversWord(call, request) === null && request !== null && isChild(request)
/** What the adult with a child hears then, or the child alone: that it is urgent and where to go, not which test it is, and not that anything is kept from them. */
export const toHospital = (adult: boolean, name: string) => [
  adult ? `One of these tests needs a doctor now. Please take ${name} to the nearest hospital emergency department now.`
    : 'One of your tests needs a doctor now. Please go to the nearest hospital emergency department now.',
  'Ask the doctor there to call us on {phone}.']

/** What to say, with the laboratory's own number in its place. */
export const saidWords = (say: readonly string[], phone: string | null) => say.map(sentence => sentence.replaceAll('{phone}', phone?.replaceAll(' ', '\u00a0') ?? 'the laboratory’s number'))

/** The call that comes next for this test: none while it is to be checked or released first, or a changed result waits for whose sample it is. */
export const callNext = ({ call, swap }: Pick<WalkInRow, 'call' | 'swap'>, permissions: readonly string[]): WalkInCall | null =>
  call !== null && isReleased(call) && !(call.about === 'correction' && swap !== null) && permissions.includes(CALLS_PERMISSION) ? call : null

/** The address of a call's own page: a test can have two, one about its result and one about a new sample. `warn` before the check. */
/** What its button says. A critical result whose sample may be someone else's is a warning, without the value. */
export const callWord = ({ call, swap }: Pick<WalkInRow, 'call' | 'swap'>) => swap && call?.about === 'critical' ? 'Warn the patient' : 'Call'
export const callAddress = ({ workItemId, about }: Pick<LabCall, 'workItemId' | 'about'>, warn = false) => `/provider/laboratory/calls/${encodeURIComponent(workItemId)}/${warn ? 'warn' : encodeURIComponent(about)}`

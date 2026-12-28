import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { isHidApiError } from '@hid/http'
import { EhrInput } from '@hid/ui/ehr'
import { ShieldCheck } from 'lucide-react'
import { FormActions } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader } from '../../../kasuwa/ui'
import {
  staffApi, type OutreachFollowUpField, type OutreachSensitiveTest, type OutreachSensitiveTestCode, type OutreachSensitiveTestInput, type OutreachSensitiveTests,
} from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { dateText } from '../parts/format'
import { healthIdUnavailable, noConnection, sendSensitiveNow } from './offlineQueue'
import { ErrorBox, OutreachField } from './outreachParts'
import {
  FOLLOW_UP_OFF, FOLLOW_UP_RESULTS, followUpMissing, FollowUpNote, heldTests, pregnancyTestOffered, ResultAdvice, resultWords, savedRows, sensitiveKeptText,
  SENSITIVE_FAILED, SENSITIVE_NOT_LOADED, SENSITIVE_NOT_OPENED, SENSITIVE_SENT, SENSITIVE_TESTS, SENSITIVE_UNCHANGED, SENSITIVE_WAITING, SENSITIVE_WHO_SEES, SENSITIVE_WHO_SEES_KEPT,
  squeeze, testOffText,
} from './SensitiveTests'
import {
  heldHasAll, keepSensitiveTests, onSensitiveChange, removeSensitiveTestsFor, sameTestResult, sensitiveInputOf, sensitiveKeptFor, sensitiveRefusal,
  SENSITIVE_CLASH_CODES, SENSITIVE_NOT_ALLOWED, SENSITIVE_NOT_FOUND, SENSITIVE_REDACTED, stopOf, testSwitchedOff,
  type PendingSensitiveTests,
} from './sensitiveQueue'

/*
 * The follow-up of one person's sensitive results, opened from "Follow-up needed" (OutreachFollowUps.tsx; hid-system#447):
 * for each result whose follow-up is not recorded yet, whether they were given it in person, counselled after it, and
 * where they were referred. Nothing left empty stops a save.
 *
 * It records those three things and nothing else. The result is only shown, as Health ID holds it, and who tested, who
 * tested and counselled and who agreed go back as they are, because Outreach replaces the whole result with what is sent:
 * - What was typed is held as the changes to what Health ID holds, so it is laid over whatever it holds by the time it is
 *   saved. Several people work from one list: when someone else saved meanwhile, both follow-ups are kept, and only where
 *   both said where the person was referred does this one replace theirs: theirs is shown beside it, and said once replaced.
 * - A result someone else changed meanwhile is never put back: its follow-up isn't sent, and the page says why.
 * - A save with no answer may have been stored. Until one is answered, what it said is said again by the next, also where
 *   it was put back as it was: a tick taken back is sent as taken back, never left out as "no change".
 *
 * On Health ID Outreach's own site a save with no signal is kept on this phone, as every sensitive result's is
 * (sensitiveQueue.ts). A copy already kept for this person is sent first. What it adds to a follow-up drawn here is laid
 * over it; anything else in it (another test, or another result) is never shown as saved, sent, replaced or removed from
 * here: the page says to open their registration.
 */

/** Where a follow-up stands: whether any of it is still to be recorded, and what. */
export interface FollowUpStanding {
  readonly needed: boolean
  readonly missing: readonly OutreachFollowUpField[]
}
const RECORDED: FollowUpStanding = { needed: false, missing: [] }
/** One result's, as Outreach says it or, answered by an Outreach before hid-system#447, by the same rule. */
export function followUpOf(row: OutreachSensitiveTest): FollowUpStanding {
  if (typeof row.followUpNeeded === 'boolean') return row.followUpNeeded ? { needed: true, missing: followUpMissing(row.followUpMissing) } : RECORDED
  if (!FOLLOW_UP_RESULTS.has(row.result)) return RECORDED
  const missing = (['resultGivenInPerson', 'posttestCounselled', 'referredTo'] as const).filter(part => !row[part])
  return missing.length ? { needed: true, missing } : RECORDED
}
/** All of a person's results', a test this page has no words for too: they are off the list only once none needs any. */
export function followUpOfAll(saved: OutreachSensitiveTests | null | undefined): FollowUpStanding {
  const each = heldTests(saved).map(followUpOf).filter(standing => standing.needed)
  return each.length ? { needed: true, missing: followUpMissing(each.flatMap(standing => standing.missing)) } : RECORDED
}

export const FOLLOW_UP_WRONG_RESULT = 'If this result is wrong, correct it in their registration.'
/** Opened with nothing left to record: someone else recorded it meanwhile, or changed the result. */
export const FOLLOW_UP_NOTHING_LEFT = 'Nothing is left to record. Someone may have recorded their follow-up already.'
/** What is left is for a test this build doesn't know. */
export const FOLLOW_UP_NEWER_TEST = 'This page can’t show what is left to record. Reload the page and try again.'
export const FOLLOW_UP_DONE = 'Follow-up recorded. They’re off the “Follow-up needed” list.'
export const FOLLOW_UP_PART_SAVED = 'Saved. They stay on the “Follow-up needed” list until the rest is recorded.'
/** Which results wait isn't known with no signal, and the list is never kept on the device. */
export const FOLLOW_UP_NEEDS_SIGNAL = 'No signal, so their results can’t be opened. Keep the follow-up on paper, then try again when there is signal.'
export const FOLLOW_UP_UNAVAILABLE = 'Health ID isn’t available right now. Keep the follow-up on paper, then try again.'
export const FOLLOW_UP_NOT_SENT = 'No signal, so this may not have been saved. Keep the follow-up on paper, then save again when there is signal.'
/** Someone else saved between every try. */
export const FOLLOW_UP_CLASH = 'Other people are saving for this person right now, so this wasn’t saved. What they saved is shown here. Check it, then save again.'
/** Where someone else said the person was referred, while another place is typed here. */
export function theirReferralText(theirs: string): string {
  return `Someone else recorded: ${theirs}. Saving puts yours in its place.`
}
/**
 * Someone else saved for this person meanwhile, and both are kept; `replaced`: where both said where they were referred.
 * `uncleared`: where this page cleared the referral and someone else had just written one, which stays.
 */
export function savedTogetherText(replaced: readonly string[], uncleared: readonly string[] = []): string {
  return `Someone else saved for this person too${uncleared.length ? '' : ', and both are kept'}.${replaced.length ? ` You both said where they were referred (${replaced.join(', ')}): yours replaced theirs.` : ''}${
    uncleared.length ? ` They had just recorded where they were referred (${uncleared.join(', ')}), so it wasn’t cleared.` : ''}`
}
/** The results someone else changed meanwhile (their labels): their follow-up isn't sent. */
export function resultChangedText(labels: readonly string[]): string {
  return `Someone changed this result while you were typing, so its follow-up wasn’t saved: ${labels.join(', ')}. What is saved now is shown here.`
}
/** What was kept on this phone for a follow-up was undone here and nothing else typed. */
export const FOLLOW_UP_UNDONE = 'The follow-up kept on this phone was removed. Nothing else has changed.'
/** A follow-up kept on this phone, shown here, that someone else's save came before. */
export const FOLLOW_UP_KEPT_CLASH = 'Someone else saved for this person before yours was sent. Check the follow-up shown here, then press Save follow-up.'
/** Results kept on this phone that this page doesn't show. */
export const FOLLOW_UP_OTHERS_WAITING = 'Other results for this person are on this phone, waiting to be sent.'
export const FOLLOW_UP_OTHERS_NOT_SENT = 'Other results for this person on this phone haven’t been sent. Open their registration to check them.'

/** The follow-up of one result, as typed. */
interface Parts {
  readonly resultGivenInPerson: boolean
  readonly posttestCounselled: boolean
  readonly referredTo: string
}
type Changes = Partial<Parts>
/** What was typed for one result: the changes to its follow-up, and the referral Health ID held when another was typed (`over`). */
interface Typed {
  readonly changes: Changes
  readonly over: string
}
type ByTest = Readonly<Partial<Record<OutreachSensitiveTestCode, Typed>>>
const PARTS = ['resultGivenInPerson', 'posttestCounselled', 'referredTo'] as const
const partsOf = (row: Partial<OutreachSensitiveTestInput> | null | undefined): Parts => ({
  resultGivenInPerson: row?.resultGivenInPerson === true, posttestCounselled: row?.posttestCounselled === true, referredTo: squeeze(row?.referredTo ?? ''),
})
/** Only what `now` says otherwise than `before`. */
function changesFrom(before: Parts, now: Parts): Changes {
  return Object.fromEntries(PARTS.filter(part => now[part] !== before[part]).map(part => [part, now[part]]))
}
/** Whether a referral typed here still stands: one only cleared never clears another someone else has written since. */
const referralStands = (row: OutreachSensitiveTest, typed: Typed | undefined) => typed?.changes.referredTo !== undefined
  && (squeeze(typed.changes.referredTo) !== '' || partsOf(row).referredTo === typed.over)
/** The follow-up on screen: what was typed, over what Health ID holds now. */
function onScreen(row: OutreachSensitiveTest, typed: Typed | undefined): Parts {
  const held = partsOf(row)
  return { ...held, ...typed?.changes, referredTo: referralStands(row, typed) ? typed!.changes.referredTo! : held.referredTo }
}
const asSaid = (row: OutreachSensitiveTest, typed: Typed | undefined): Parts => { const parts = onScreen(row, typed); return { ...parts, referredTo: squeeze(parts.referredTo) } }
/** Where someone else said the person was referred, when another place is typed here; '' otherwise. */
function theirReferral(row: OutreachSensitiveTest, typed: Typed | undefined): string {
  const { referredTo } = partsOf(row)
  return typed?.changes.referredTo && squeeze(typed.changes.referredTo) && referredTo !== typed.over && referredTo !== squeeze(typed.changes.referredTo) ? referredTo : ''
}

/** What this page or this phone may have put at Health ID with no answer yet: the result sent, and what of it was typed. */
interface Sent {
  readonly test: OutreachSensitiveTestInput
  readonly changes: Changes
}
const sentAs = (copy: PendingSensitiveTests, tests: readonly OutreachSensitiveTestInput[]): Sent[] => tests.map(test => ({
  test, changes: changesFrom(partsOf(copy.base?.[test.test]), partsOf(test)),
}))

/**
 * The result to send: as Health ID holds it now, with only these changes to its follow-up. `kept`: this phone's own copy of
 * the same result, not sent yet, which fills in who tested, counselled and agreed only where Health ID holds none.
 */
function followUpEntry(held: OutreachSensitiveTest, changes: Changes, kept: OutreachSensitiveTestInput | undefined): OutreachSensitiveTestInput {
  const { testerTrained, ...entry } = sensitiveInputOf(held)
  return {
    ...entry,
    ...(testerTrained ? { testerTrained: true } : {}),
    ...(held.consented !== true && kept?.consented
      ? { consented: true, consentMethod: kept.consentMethod, guardianName: kept.guardianName, consentNoticeVersion: kept.consentNoticeVersion } : {}),
    hivPretestCounselled: kept?.hivPretestCounselled === true ? true : entry.hivPretestCounselled,
    testerName: held.testerName || kept?.testerName || null,
    counsellorName: held.counsellorName || kept?.counsellorName || null,
    ...(changes.resultGivenInPerson === undefined ? {} : { resultGivenInPerson: changes.resultGivenInPerson }),
    ...(changes.posttestCounselled === undefined ? {} : { posttestCounselled: changes.posttestCounselled }),
    ...(changes.referredTo === undefined ? {} : { referredTo: changes.referredTo || null }),
  }
}

/** This phone's kept copy of the very result Health ID holds. */
const copyOf = (kept: PendingSensitiveTests | null, row: OutreachSensitiveTest) => kept?.tests.find(test => test.test === row.test && test.result === row.result)
/** What this phone's kept copy adds to the follow-ups Health ID holds: only for the same result, and only what it changed. */
function keptChanges(kept: PendingSensitiveTests | null, rows: readonly OutreachSensitiveTest[]): ByTest {
  return Object.fromEntries(rows.flatMap(row => {
    const copy = copyOf(kept, row)
    if (!copy || !FOLLOW_UP_RESULTS.has(row.result)) return []
    const before = partsOf(kept!.base?.[row.test])
    const changes = changesFrom(before, partsOf(copy))
    return Object.keys(changes).length ? [[row.test, { changes, over: before.referredTo }]] : []
  }))
}

/** One result being saved: the row it is laid over, what is said of its follow-up, and this phone's copy of it. */
interface Saving {
  readonly row: OutreachSensitiveTest
  readonly changes: Changes
  readonly copy: OutreachSensitiveTestInput | undefined
}
/** A save on its way. Someone else's save first puts another body, over what they saved, in its place. */
interface Job {
  saving: readonly Saving[]
  on: OutreachSensitiveTests | null
  key: string
  /** Someone else saved for this person too. */
  together: boolean
  /** Results someone else changed: their follow-up isn't sent. */
  readonly moved: Set<OutreachSensitiveTestCode>
  /** Where this page's referral took the place of theirs. */
  readonly replaced: Set<OutreachSensitiveTestCode>
  /** Where this page cleared the referral, and theirs, just written, stays. */
  readonly uncleared: Set<OutreachSensitiveTestCode>
}
const bodyOf = (saving: readonly Saving[]) => saving.map(({ row, changes, copy }) => followUpEntry(row, changes, copy))
const labelsOf = (codes: Iterable<OutreachSensitiveTestCode>) => [...codes].map(code => SENSITIVE_TESTS[code].label)

/** How many times a save is laid over someone else's and sent again, before it is left for the person to check. */
const ROUNDS = 2
/** The registration is gone, or its details were deleted: nothing more can be recorded for them. */
const GONE: ReadonlySet<string> = new Set(['OUTREACH_REGISTRATION_NOT_FOUND', 'OUTREACH_REGISTRATION_REDACTED'])

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly text: string }
  /** `offered`: the tests switched on here, where the read says. */
  | { readonly kind: 'ready'; readonly saved: OutreachSensitiveTests | null; readonly offered: readonly string[] | undefined }

export function FollowUpTests({ facilityId, caseId, sex, ageYears, canWrite, accountId, keepOnDevice, onStanding, onGone, onNotAllowed, onUnsaved }: {
  readonly facilityId: string
  readonly caseId: string
  /** As registered, where it is known: the list doesn't say it. */
  readonly sex?: string
  readonly ageYears?: number
  /** outreach.sensitive-test.write: otherwise the follow-up is read only. */
  readonly canWrite: boolean
  readonly accountId?: string
  /** Health ID Outreach's own site: a save with no signal is kept on this phone and sent later. */
  readonly keepOnDevice: boolean
  /** Told where their follow-up stands each time Health ID answers. */
  readonly onStanding: (standing: FollowUpStanding) => void
  /** Told, in words, when their registration is gone or its details were deleted. */
  readonly onGone: (text: string) => void
  /** Told when Health ID won't show this membership their results (403): nor the list, then. */
  readonly onNotAllowed: () => void
  /** Told whether anything typed here is neither saved nor kept on this phone. */
  readonly onUnsaved: (unsaved: boolean) => void
}) {
  const keeps = keepOnDevice && Boolean(accountId) && canWrite
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  // The tests drawn: those whose follow-up was to be recorded when read here. They stay once saved, to put a slip right.
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(new Set())
  const [typed, setTyped] = useState<ByTest>({})
  // This phone's kept copy for this person, and what of it is laid over the follow-ups drawn here.
  const [kept, setKept] = useState<PendingSensitiveTests | null>(null)
  const [laid, setLaid] = useState<ByTest>({})
  // Tests a save was refused for because they are switched off here (409): as typed, never sent again from this page.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [notice, setNotice] = useState<{ readonly text: string; readonly waiting?: boolean } | null>(null)
  const latest = useRef({ onStanding, onGone, onNotAllowed })
  latest.current = { onStanding, onGone, onNotAllowed }
  const keptRef = useRef<PendingSensitiveTests | null>(null)
  const holdKept = useCallback((entry: PendingSensitiveTests | null) => { keptRef.current = entry; setKept(entry) }, [])
  // Whether this page itself is changing what is kept: only the page's queue is listened to, and what it did meanwhile
  // (`missed`) is looked at once this page is done.
  const own = useRef(0)
  const missed = useRef(false)
  const recheck = useRef<() => void>(() => undefined)
  const done = useCallback(() => {
    own.current -= 1
    if (own.current > 0 || !missed.current) return
    missed.current = false
    recheck.current()
  }, [])
  // A read this page made by itself, let go when a save begins: its answer would be from before it.
  const reading = useRef<AbortController | null>(null)
  // The save last sent and its key: the same follow-up sent again after a lost answer is saved once.
  const attempt = useRef<{ readonly signature: string; readonly key: string } | null>(null)
  // What was sent with no answer, or by this phone while this page was open.
  const unanswered = useRef<readonly Sent[]>([])
  const focus = useFocusById()
  const id = (field: string) => `outreach-follow-up-${caseId}-${field}`
  const errorId = id('error')

  const show = useCallback((saved: OutreachSensitiveTests | null, offers?: { readonly sensitiveTests?: unknown }) => {
    const offered = Array.isArray(offers?.sensitiveTests) ? offers.sensitiveTests.filter((code): code is string => typeof code === 'string') : undefined
    setRead(current => ({ kind: 'ready', saved, offered: offered ?? (current.kind === 'ready' ? current.offered : undefined) }))
    setDrawn(current => new Set([...current, ...savedRows(saved).filter(row => followUpOf(row).needed).map(row => row.test)]))
    latest.current.onStanding(followUpOfAll(saved))
  }, [])

  /** A read answered that they are gone, or no longer this membership's to see: this page is left. */
  const closed = useCallback((caught: unknown) => {
    if (!isHidApiError(caught)) return
    if (GONE.has(caught.code)) latest.current.onGone(sensitiveRefusal(caught) ?? SENSITIVE_NOT_FOUND)
    else if (caught.status === 403) latest.current.onNotAllowed()
  }, [])

  const load = useCallback(async (signal?: AbortSignal) => {
    own.current += 1
    try {
      let copy = keeps && accountId ? await sensitiveKeptFor(accountId, facilityId, { caseId }) : null
      let sent = false
      // Kept here, and there may be signal: sent first, so what is read is what Health ID holds now.
      if (copy?.state === 'waiting' && accountId && !signal?.aborted) {
        sent = (await sendSensitiveNow(copy.entryId)).kind === 'sent'
        copy = await sensitiveKeptFor(accountId, facilityId, { caseId })
      }
      if (signal?.aborted) return
      const answer = await staffApi.outreachSensitiveTests(facilityId, caseId, signal)
      if (signal?.aborted) return
      const saved = answer?.sensitiveTests ?? null
      const changes = keptChanges(copy, savedRows(saved))
      holdKept(copy)
      setLaid(changes)
      setTyped(changes)
      show(saved, answer?.offers)
      if (sent && !copy) setNotice({ text: SENSITIVE_SENT })
    } catch (caught) {
      if (signal?.aborted) return
      const refusal = sensitiveRefusal(caught)
      closed(caught)
      setRead({ kind: 'failed', text: noConnection(caught) ? FOLLOW_UP_NEEDS_SIGNAL : healthIdUnavailable(caught) ? FOLLOW_UP_UNAVAILABLE
        : isHidApiError(caught) && caught.status === 403 ? SENSITIVE_NOT_OPENED : refusal ?? SENSITIVE_NOT_LOADED })
    } finally {
      done()
    }
  }, [facilityId, caseId, keeps, accountId, show, closed, holdKept, done])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // The page's queue sent the kept copy, or stopped it, meanwhile: what Health ID holds now is read, and what was typed stays.
  useEffect(() => {
    if (!keeps || !accountId) return undefined
    let open = true
    const look = async () => {
      if (own.current > 0) { missed.current = true; return }
      if (!keptRef.current) return
      const entry = await sensitiveKeptFor(accountId, facilityId, { caseId })
      if (!open) return
      if (own.current > 0) { missed.current = true; return }
      const before = keptRef.current
      if (!before) return
      holdKept(entry)
      const gone = before.tests.filter(test => !entry?.tests.some(other => other.test === test.test))
      if (gone.length === 0 && !before.tests.some(test => stopOf(entry, test.test) !== stopOf(before, test.test))) return
      // Never still said to be sent by itself; and what this phone sent is this phone's, not someone else's.
      setNotice(current => (current?.waiting ? null : current))
      const codes = new Set<string>(gone.map(test => test.test))
      setLaid(current => without(current, codes))
      unanswered.current = [...unanswered.current, ...sentAs(before, gone)]
      reading.current?.abort()
      const controller = new AbortController()
      reading.current = controller
      const answer = await staffApi.outreachSensitiveTests(facilityId, caseId, controller.signal).catch((caught: unknown) => {
        if (open && !controller.signal.aborted) closed(caught)
        return null
      })
      if (!open || controller.signal.aborted || !answer) return
      const held = answer.sensitiveTests ?? null
      setTyped(current => Object.fromEntries(Object.entries(current).map(([code, typed]) => {
        const sent = gone.find(test => test.test === code)
        return [code, sent && typed ? { ...typed, over: partsOf(sent).referredTo } : typed]
      })))
      show(held, answer.offers)
      if (!entry && heldHasAll(held, gone)) setNotice({ text: SENSITIVE_SENT })
    }
    recheck.current = () => { void look() }
    const stop = onSensitiveChange(() => { void look() })
    return () => { open = false; recheck.current = () => undefined; reading.current?.abort(); stop() }
  }, [keeps, accountId, facilityId, caseId, show, closed, holdKept])

  const saved = read.kind === 'ready' ? read.saved : null
  const rows = savedRows(saved)
  const blocks = rows.filter(row => drawn.has(row.test))
  const offered = (code: string) => read.kind !== 'ready' || !read.offered || read.offered.includes(code)
  const canChange = (row: OutreachSensitiveTest) => canWrite && FOLLOW_UP_RESULTS.has(row.result) && offered(row.test) && !off.has(row.test)
  const unsaved = canWrite && blocks.some(row => FOLLOW_UP_RESULTS.has(row.result)
    && Object.keys(changesFrom(asSaid(row, laid[row.test]), asSaid(row, typed[row.test]))).length > 0)
  useEffect(() => { onUnsaved(unsaved) }, [onUnsaved, unsaved])

  function update<K extends keyof Parts>(row: OutreachSensitiveTest, part: K, value: Parts[K]) {
    setNotice(null)
    setTyped(current => {
      const before = current[row.test]
      const over = before && (part !== 'referredTo' || referralStands(row, before)) ? before.over : partsOf(row).referredTo
      return { ...current, [row.test]: { changes: { ...before?.changes, [part]: value }, over } }
    })
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || read.kind !== 'ready' || !canWrite) return
    setFormError('')
    setNotice(null)
    const fail = (text: string) => { setFormError(text); focus(errorId) }
    const open = blocks.filter(canChange)
    reading.current?.abort()
    setBusy(true)
    own.current += 1
    try {
      // This phone's copy as it stands now: the phone may be sending it, or have sent it, since it was read here.
      const before = keptRef.current
      let copy = before && accountId ? await sensitiveKeptFor(accountId, facilityId, { caseId }) : null
      let taken: ReadonlySet<string> = new Set()
      // Put back as it was: this phone's copy goes, so it isn't sent later. One that may be at Health ID already stays
      // until it is put right there.
      const undone = open.filter(row => laid[row.test] && Object.keys(changesFrom(partsOf(row), asSaid(row, typed[row.test]))).length === 0).map(row => row.test)
      if (undone.length && accountId) ({ left: copy, taken } = await removeSensitiveTestsFor(accountId, facilityId, { caseId }, new Set(undone), { unsentOnly: true }))
      holdKept(copy)
      setLaid(current => without(current, taken))
      if (before) unanswered.current = [...unanswered.current, ...sentAs(before, before.tests.filter(test => !taken.has(test.test) && !copy?.tests.some(other => other.test === test.test)))]
      const sent = [...unanswered.current, ...(copy ? sentAs(copy, [...(copy.attempted ? copy.tests : []), ...(copy.previous?.tests ?? [])]) : [])]
      const saving = open.flatMap((row): Saving[] => {
        const now = asSaid(row, typed[row.test])
        const changes = Object.fromEntries(PARTS.filter(part => now[part] !== partsOf(row)[part]
          || sent.some(({ test, changes: said }) => test.test === row.test && said[part] !== undefined && said[part] !== now[part])).map(part => [part, now[part]])) as Changes
        return Object.keys(changes).length ? [{ row, changes, copy: copyOf(copy, row) }] : []
      })
      if (saving.length === 0) {
        const refused = blocks.find(row => off.has(row.test) && Object.keys(changesFrom(partsOf(row), asSaid(row, typed[row.test]))).length > 0)
        if (taken.size) setNotice({ text: FOLLOW_UP_UNDONE })
        else fail(refused ? testOffText(SENSITIVE_TESTS[refused.test].label, false, true) : SENSITIVE_UNCHANGED)
        return
      }
      const signature = JSON.stringify([bodyOf(saving), saved?.version ?? null])
      if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
      // Theirs is shown beside each of these.
      const replaced = new Set(saving.filter(({ row, changes }) => changes.referredTo && theirReferral(row, typed[row.test])).map(({ row }) => row.test))
      const job: Job = { saving, on: saved, key: attempt.current.key, together: replaced.size > 0, moved: new Set(), replaced, uncleared: new Set() }
      try {
        await send(job, sent)
      } catch (caught) {
        const offTest = job.saving.find(({ row }) => row.test === testSwitchedOff(caught))?.row.test
        const lost = noConnection(caught) || healthIdUnavailable(caught)
        if (!lost) attempt.current = null
        if (offTest) {
          // Left out from now on, so it never stops the others being saved; what was typed for it stays on screen to copy.
          setOff(current => new Set([...current, offTest]))
          fail(testOffText(SENSITIVE_TESTS[offTest].label, job.saving.length > 1, true))
        } else if (lost && keeps && accountId && !job.saving.some(({ row, copy: same }) => !same && copy?.tests.some(test => test.test === row.test))) {
          await keep(job, healthIdUnavailable(caught) ? 'unavailable' : 'connection')
        } else if (isHidApiError(caught) && GONE.has(caught.code)) {
          latest.current.onGone(caught.code === 'OUTREACH_REGISTRATION_REDACTED' ? SENSITIVE_REDACTED : SENSITIVE_NOT_FOUND)
        } else {
          if (lost) remember(job)
          fail(isHidApiError(caught) && SENSITIVE_CLASH_CODES.has(caught.code) ? FOLLOW_UP_CLASH
            : noConnection(caught) ? FOLLOW_UP_NOT_SENT : healthIdUnavailable(caught) ? FOLLOW_UP_UNAVAILABLE
              : sensitiveRefusal(caught) ?? (isHidApiError(caught) && caught.status === 403 ? SENSITIVE_NOT_ALLOWED : SENSITIVE_FAILED))
        }
      }
    } finally {
      setBusy(false)
      done()
    }
  }

  /** A save with no answer: it may have been stored, so what it said is said again until a save is answered. */
  const remember = ({ saving }: Job) => { unanswered.current = [...unanswered.current, ...saving.map(({ row, changes, copy }) => ({ test: followUpEntry(row, changes, copy), changes }))] }

  /** Sends the follow-up, laid over someone else's save when theirs came first. `sent`: what this page or phone may have saved already. */
  async function send(job: Job, sent: readonly Sent[]) {
    const settled = new Set<string>(job.saving.map(({ row }) => row.test))
    let answer: OutreachSensitiveTests | null = null
    for (let round = 0; ; round += 1) {
      try {
        answer = (await staffApi.saveOutreachSensitiveTests(facilityId, caseId, bodyOf(job.saving), { idempotencyKey: job.key, version: job.on?.version ?? null }))?.sensitiveTests ?? null
        break
      } catch (caught) {
        if (!(isHidApiError(caught) && SENSITIVE_CLASH_CODES.has(caught.code))) throw caught
        attempt.current = null
        const answered = await staffApi.outreachSensitiveTests(facilityId, caseId)
        const held = answered?.sensitiveTests ?? null
        show(held, answered?.offers)
        if (round >= ROUNDS) throw caught
        const now = savedRows(held)
        const before = savedRows(job.on)
        const ours = (row: OutreachSensitiveTest) => sent.some(({ test }) => test.test === row.test && sameTestResult(row, test))
        job.together ||= now.some(row => !sameTestResult(row, before.find(other => other.test === row.test)) && !ours(row))
        job.saving = job.saving.flatMap(({ row, changes, copy }) => {
          const theirs = now.find(other => other.test === row.test)
          // Someone changed the result itself: this page never puts one back.
          if (!theirs || theirs.result !== row.result) { job.moved.add(row.test); return [] }
          const { referredTo } = partsOf(theirs)
          const written = referredTo !== '' && referredTo !== partsOf(row).referredTo && !sent.some(({ test }) => test.test === row.test && partsOf(test).referredTo === referredTo)
          const { referredTo: said, ...ticks } = changes
          if (written && said && said !== referredTo) job.replaced.add(row.test)
          // A referral only cleared here is not one said here: theirs stays.
          if (written && said === '') job.uncleared.add(row.test)
          const next = { row: theirs, changes: written && said === '' ? ticks : changes, copy }
          return sameTestResult(theirs, followUpEntry(theirs, next.changes, copy)) ? [] : [next]
        })
        job.on = held
        job.key = crypto.randomUUID()
        if (job.saving.length === 0) { answer = held; break }
      }
    }
    attempt.current = null
    unanswered.current = unanswered.current.filter(({ test }) => !settled.has(test.test))
    const sentHere = new Set([...settled].filter(code => !job.moved.has(code as OutreachSensitiveTestCode)))
    if (accountId && keptRef.current) holdKept((await removeSensitiveTestsFor(accountId, facilityId, { caseId }, sentHere)).left)
    setLaid(current => without(current, settled))
    setTyped(current => without(current, settled))
    show(answer)
    if (sentHere.size > 0) {
      const text = followUpOfAll(answer).needed ? FOLLOW_UP_PART_SAVED : FOLLOW_UP_DONE
      setNotice({ text: job.together ? `${text} ${savedTogetherText(labelsOf(job.replaced), labelsOf(job.uncleared))}` : text })
    }
    sayMoved(job)
  }

  /** The results someone else changed meanwhile, whose follow-up went nowhere. */
  function sayMoved({ moved }: Job) {
    if (moved.size === 0) return
    setTyped(current => without(current, moved))
    setLaid(current => without(current, moved))
    setFormError(resultChangedText(labelsOf(moved)))
    focus(errorId)
  }

  /** Keeps the follow-up on this phone (Health ID Outreach's own site), as last sent, to be sent when Health ID can take it. */
  async function keep(job: Job, why: 'connection' | 'unavailable') {
    try {
      const body = bodyOf(job.saving)
      const { entry, durable } = await keepSensitiveTests({
        accountId: accountId!, facilityId, target: { caseId }, tests: body, idempotencyKey: job.key, attempted: true, laidOver: true,
        baseVersion: job.on?.version ?? null, base: Object.fromEntries(job.saving.map(({ row }) => [row.test, sensitiveInputOf(row)])),
      })
      holdKept(entry)
      const now: ByTest = Object.fromEntries(job.saving.map(({ row, changes }) => [row.test, { changes, over: typed[row.test]?.over ?? partsOf(row).referredTo }]))
      setLaid(current => ({ ...current, ...now }))
      setTyped(current => ({ ...current, ...now }))
      setNotice({ text: sensitiveKeptText(why, durable), waiting: true })
      sayMoved(job)
    } catch {
      remember(job)
      setFormError(why === 'unavailable' ? FOLLOW_UP_UNAVAILABLE : FOLLOW_UP_NOT_SENT)
      focus(errorId)
    }
  }

  const pregnancy = rows.find(row => row.test === 'pregnancy')?.result
  const knownSex = ['female', 'male'].includes(String(sex ?? '').trim().toLowerCase())
  // The list doesn't say their sex. Not known, "If she is pregnant" is still said for a syphilis result at the ages a
  // pregnancy test is offered: it says itself whom it is for, and waiting for a confirmation test could harm.
  const context = { ageYears, sex: knownSex ? sex : pregnancyTestOffered({ ageYears }) ? 'female' : undefined,
    pregnant: pregnancy === 'positive', pregnancyResult: pregnancy === 'positive' || pregnancy === 'negative' }

  const block = (row: OutreachSensitiveTest) => {
    const code = row.test
    const now = onScreen(row, typed[code])
    const theirs = theirReferral(row, typed[code])
    const locked = !canChange(row) || busy
    const standing = followUpOf(row)
    // Waiting on this phone to be sent: only what that doesn't hold either is still to be recorded.
    const waiting = stopOf(kept, code) === undefined ? laid[code]?.changes : undefined
    const missing = standing.missing.filter(part => !waiting?.[part])
    const tick = (part: 'resultGivenInPerson' | 'posttestCounselled', label: string) => (
      <label className="flex items-start gap-3 text-body text-ink" htmlFor={id(`${code}-${part}`)}>
        <input type="checkbox" className="mt-1 size-5" id={id(`${code}-${part}`)} checked={now[part]} disabled={locked} onChange={event => update(row, part, event.target.checked)} />
        <span>{label}</span>
      </label>
    )
    return (
      <fieldset key={code} className="m-0 flex min-w-0 flex-col gap-3 border-0 border-t border-line p-0 pt-4 first:border-t-0 first:pt-0" aria-labelledby={id(`${code}-legend`)}>
        <legend className="sr-only">{SENSITIVE_TESTS[code].label}</legend>
        <h3 id={id(`${code}-legend`)} aria-hidden="true" className="m-0 text-title-3 text-ink">{SENSITIVE_TESTS[code].label}</h3>
        <p className="m-0 text-body text-ink"><strong>Result:</strong> {resultWords(code, row.result)}.
          {canWrite ? <span className="text-ink-2"> {FOLLOW_UP_WRONG_RESULT}</span> : null}</p>
        <ResultAdvice code={code} result={row.result} repeated={row.repeatedAfterInvalid === true} context={context} />
        {standing.needed && (!waiting || missing.length > 0) ? <FollowUpNote missing={missing} /> : null}
        {canWrite && standing.needed && !offered(code) ? <p className="m-0 text-body text-ink-2">{FOLLOW_UP_OFF}</p> : null}
        {FOLLOW_UP_RESULTS.has(row.result) ? <>
          {tick('resultGivenInPerson', 'Result given to them in person')}
          {tick('posttestCounselled', 'Post-test counselling given')}
          <OutreachField id={id(`${code}-referredTo`)} label="Referred to" hint="The clinic or service. Kept with this result only.">
            <EhrInput id={id(`${code}-referredTo`)} aria-describedby={`${id(`${code}-referredTo`)}-hint${theirs ? ` ${id(`${code}-theirs`)}` : ''}`} name={`${code}-referredTo`}
              value={now.referredTo} readOnly={locked} maxLength={200} autoComplete="off" onChange={event => update(row, 'referredTo', event.target.value)} />
          </OutreachField>
          {theirs ? <p id={id(`${code}-theirs`)} className="m-0 text-body text-ink break-words">{theirReferralText(theirs)}</p> : null}
        </> : null}
      </fieldset>
    )
  }

  // This phone's copy, of the results drawn here and of any other.
  const shownHere = blocks.filter(row => laid[row.test] && copyOf(kept, row)).map(row => row.test)
  const why = shownHere.map(code => stopOf(kept, code))
  const refused = why.find((stop): stop is Exclude<typeof stop, 'clash' | undefined> => stop !== undefined && stop !== 'clash')
  const others = (kept?.tests ?? []).filter(test => !shownHere.includes(test.test)).map(test => stopOf(kept, test.test))
  const standing = followUpOfAll(saved)
  let body: ReactNode
  if (read.kind === 'loading') body = <p role="status" className="m-0 text-body text-ink-3">Loading results…</p>
  else if (read.kind === 'failed') {
    body = <div className="flex flex-col items-start gap-3"><ErrorBox message={read.text} />
      <Button id={id('retry')} onClick={() => { setRead({ kind: 'loading' }); void load().then(() => focus([id('retry'), id('title')], true)) }}>Try again</Button></div>
  } else if (blocks.length === 0) body = <p className="m-0 text-body text-ink-2">{standing.needed ? FOLLOW_UP_NEWER_TEST : FOLLOW_UP_NOTHING_LEFT}</p>
  else {
    body = (
      <form className="flex flex-col gap-4" noValidate aria-labelledby={id('heading')} onSubmit={event => void save(event)}>
        {blocks.map(block)}
        <div id={errorId} tabIndex={-1} className="outline-none">
          <ErrorBox message={formError || (why.includes('clash') ? FOLLOW_UP_KEPT_CLASH : refused?.refusal ?? '')} />
        </div>
        {canWrite && blocks.some(row => FOLLOW_UP_RESULTS.has(row.result) && offered(row.test)) ? (
          <FormActions sticky={false}>
            <Button type="submit" variant="primary" size="lg" aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Saving…' : 'Save follow-up'}</Button>
          </FormActions>
        ) : null}
      </form>
    )
  }

  const when = rows.map(row => row.updatedAt || row.recordedAt || '').filter(Boolean).sort().at(-1)
  const whoSees = keeps ? SENSITIVE_WHO_SEES_KEPT : SENSITIVE_WHO_SEES
  return (
    <Card aria-labelledby={id('heading')}>
      <CardHeader as="h2" titleId={id('heading')} icon={ShieldCheck} iconTone="brand" title="Sensitive tests"
        description={when ? `Last saved ${dateText(when)}. ${whoSees}` : whoSees} />
      <div id={id('title')} tabIndex={-1} aria-labelledby={id('heading')} className="flex flex-col gap-4 p-5 outline-none">
        <div role="status">{notice ? <Alert intent={notice.waiting ? 'warning' : 'success'} live={false} title={notice.text}>{null}</Alert>
          : why.includes(undefined) ? <Alert intent="info" live={false} title={SENSITIVE_WAITING}>{null}</Alert> : null}</div>
        {others.length > 0 && read.kind === 'ready' ? (
          <Alert intent={others.some(Boolean) ? 'warning' : 'info'} live={false}>{others.some(Boolean) ? FOLLOW_UP_OTHERS_NOT_SENT : FOLLOW_UP_OTHERS_WAITING}</Alert>
        ) : null}
        {body}
      </div>
    </Card>
  )
}

function without(typed: ByTest, codes: ReadonlySet<string>): ByTest {
  return Object.fromEntries(Object.entries(typed).filter(([code]) => !codes.has(code)))
}

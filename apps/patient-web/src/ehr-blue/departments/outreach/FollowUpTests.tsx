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
  FOLLOW_UP_OFF, FOLLOW_UP_RESULTS, FOLLOW_UP_STAYS, followUpMissing, FollowUpNote, pregnancyTestOffered, ResultAdvice, resultWords, savedRows, sensitiveKeptText,
  notSavedYetText, notTakenOffText, SENSITIVE_FAILED, SENSITIVE_GROUP_PAUSED, SENSITIVE_KEPT_CROWDED, SENSITIVE_KEPT_PAGE, SENSITIVE_NOT_LOADED, SENSITIVE_NOT_OPENED, SENSITIVE_SENT, SENSITIVE_TESTS, SENSITIVE_UNCHANGED, SENSITIVE_UNREADABLE, SENSITIVE_WAITING, SENSITIVE_WHO_SEES,
  SENSITIVE_WHO_SEES_KEPT, squeeze, testOffText,
} from './SensitiveTests'
import {
  heldRow, heldRows, memorySensitiveStore, onSensitiveChange, outreachSensitiveStore, ownRows, removeSensitiveTests, sameAgreement, sameTestResult, sensitiveInputOf,
  sensitiveKeptIn, sensitiveRefusal, SENSITIVE_NOT_ALLOWED, SENSITIVE_NOT_FOUND, SENSITIVE_REDACTED, stillKept, stopOf, testSwitchedOff, withTheirs,
  type LayOver, type PendingSensitiveTests, type SensitiveStore,
} from './sensitiveQueue'
import { saveSensitive, type SensitiveSave, type SensitiveSaved } from './sensitiveSave'
import { unsavedSensitiveTests } from './tabMemory'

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
 * It is saved as every sensitive result is (sensitiveSave.ts): on Health ID Outreach's own site it is written to this
 * phone first and kept there with no signal; on the hospital EHR's, this page holds it while it is sent. What this phone
 * keeps for them already is sent first. What that adds to a follow-up drawn here is laid over it; any other test kept goes
 * by the phone's own rules, and another result kept for one drawn here stays where it is, never sent, replaced or removed
 * from here: the page says to open their registration.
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
  const each = heldRows(saved).map(followUpOf).filter(standing => standing.needed)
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
/** The same, where a follow-up for them is on this phone already: it isn't said to go on paper again. */
export const FOLLOW_UP_KEPT_NEEDS_SIGNAL = 'No signal, so their results can’t be opened. Try again when there is signal.'
export const FOLLOW_UP_KEPT_UNAVAILABLE = 'Health ID isn’t available right now, so their results can’t be opened. Try again later.'
/** Health ID stopped showing this membership their results while a follow-up was being saved. */
export const FOLLOW_UP_NOT_SAVED = 'This follow-up wasn’t saved. Keep it on paper.'
export const FOLLOW_UP_NOT_SENT = 'No signal, so this may not have been saved. Keep the follow-up on paper, then save again when there is signal.'
/** Health ID has paused the outreach group, or Outreach is switched off for a time: nothing is wrong with the follow-up. */
export const FOLLOW_UP_PAUSED = `${SENSITIVE_GROUP_PAUSED} ${FOLLOW_UP_STAYS}`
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

/** The same, where their results can't be opened to say which. */
export const FOLLOW_UP_KEPT_NOT_SENT = 'Results for this person on this phone haven’t been sent. Open their registration to check them.'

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
const sameBody = (one: OutreachSensitiveTestInput, other: OutreachSensitiveTestInput) => one.test === other.test && sameTestResult(one, other)
/**
 * What of a result sent was typed. One this page put together itself (`put`) says so: by now it may stand on what someone
 * else saved since, and theirs is never read as typed, or as cleared, here.
 */
const sentAs = (base: PendingSensitiveTests['base'], tests: readonly OutreachSensitiveTestInput[], put: readonly Sent[]): Sent[] => tests.map(test => ({
  test, changes: [...put].reverse().find(one => sameBody(one.test, test))?.changes ?? changesFrom(partsOf(base?.[test.test]), partsOf(test)),
}))
/** What was typed for one result, once this phone has sent `sent` of it: a referral Health ID holds now, alone or joined to someone else's, is theirs to show. */
function typedAfter(typed: Typed, sent: OutreachSensitiveTestInput, row: OutreachSensitiveTest | undefined): Typed {
  const { referredTo, ...ticks } = typed.changes
  const went = partsOf(sent).referredTo
  const there = partsOf(row).referredTo
  return went && referredTo !== undefined && squeeze(referredTo) === went && there.includes(went) ? { changes: ticks, over: there } : { ...typed, over: went }
}
/** Whether Health ID holds everything these said, whatever someone else has added to it. */
const holdsAll = (held: OutreachSensitiveTests | null, tests: readonly OutreachSensitiveTestInput[]) => tests.every(test => {
  const there = heldRow(held, test.test)
  const both = there && withTheirs(test, there)
  return Boolean(both && sameTestResult(there, both))
})

/** This phone's own copy of a result, not sent yet, and the result it was typed on. */
interface Copy {
  readonly mine: OutreachSensitiveTestInput
  readonly on: OutreachSensitiveTestInput | null | undefined
}
/**
 * The result to send: as Health ID holds it now, with only these changes to its follow-up. This phone's own copy of the
 * same result says who tested, counselled and agreed where it was corrected here, or where Health ID holds none.
 */
function followUpEntry(held: OutreachSensitiveTest, changes: Changes, copy: Copy | undefined): OutreachSensitiveTestInput {
  const { testerTrained, ...entry } = sensitiveInputOf(held)
  const kept = copy?.mine
  const name = (key: 'testerName' | 'counsellorName') => (kept?.[key] && kept[key] !== (copy?.on?.[key] ?? null) ? kept[key] : held[key] || kept?.[key] || null)
  return {
    ...entry,
    ...(testerTrained ? { testerTrained: true } : {}),
    ...(kept?.consented && (held.consented !== true || (copy?.on && !sameAgreement(kept, copy.on)))
      ? { consented: true, consentMethod: kept.consentMethod, guardianName: kept.guardianName, consentNoticeVersion: kept.consentNoticeVersion } : {}),
    hivPretestCounselled: kept?.hivPretestCounselled === true ? true : entry.hivPretestCounselled,
    testerName: name('testerName'),
    counsellorName: name('counsellorName'),
    ...(changes.resultGivenInPerson === undefined ? {} : { resultGivenInPerson: changes.resultGivenInPerson }),
    ...(changes.posttestCounselled === undefined ? {} : { posttestCounselled: changes.posttestCounselled }),
    ...(changes.referredTo === undefined ? {} : { referredTo: changes.referredTo || null }),
  }
}

/** This phone's kept copy of the very result Health ID holds. */
const copyOf = (kept: PendingSensitiveTests | null, row: OutreachSensitiveTest) => kept?.tests.find(test => test.test === row.test && test.result === row.result)
/** What this phone's kept copy adds to the follow-ups Health ID holds: only for the same result, and only what it changed (or puts back). */
function keptChanges(kept: PendingSensitiveTests | null, rows: readonly OutreachSensitiveTest[]): ByTest {
  return Object.fromEntries(rows.flatMap(row => {
    const copy = copyOf(kept, row)
    if (!copy || !FOLLOW_UP_RESULTS.has(row.result)) return []
    const before = partsOf(kept!.base?.[row.test])
    const changes = changesFrom(before, partsOf(copy))
    return Object.keys(changes).length || kept!.undo?.includes(row.test) ? [[row.test, { changes, over: before.referredTo }]] : []
  }))
}

/** One result's follow-up on its way: the row it is laid over, what is said of it, and this phone's copy of it. */
interface Saving {
  row: OutreachSensitiveTest
  changes: Changes
  readonly copy: Copy | undefined
}
/** A save on its way, as it is laid over what Health ID holds by then. */
interface Job {
  readonly saving: Map<OutreachSensitiveTestCode, Saving>
  /** Where this page's referral took the place of theirs. */
  readonly replaced: Set<OutreachSensitiveTestCode>
  /** Where this page cleared the referral, and theirs, just written, stays. */
  readonly uncleared: Set<OutreachSensitiveTestCode>
}
const labelsOf = (codes: Iterable<OutreachSensitiveTestCode>) => [...codes].map(code => SENSITIVE_TESTS[code].label)
/** Tests switched off while the page was open: they still wait for this follow-up. */
const followUpOffText = (codes: Iterable<OutreachSensitiveTestCode>) => `${testOffText(...labelsOf(codes))} ${FOLLOW_UP_STAYS}`

/** The registration is gone, or its details were deleted: nothing more can be recorded for them. */
const GONE: ReadonlySet<string> = new Set(['OUTREACH_REGISTRATION_NOT_FOUND', 'OUTREACH_REGISTRATION_REDACTED'])

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly text: string }
  /** `offered`: the tests switched on here, where the read says. */
  | { readonly kind: 'ready'; readonly saved: OutreachSensitiveTests | null; readonly offered: readonly string[] | undefined }

export function FollowUpTests({ facilityId, caseId, sex, ageYears, canWrite, accountId, membershipId, keepOnDevice, onStanding, onGone, onNotAllowed, onUnsaved }: {
  readonly facilityId: string
  readonly caseId: string
  /** As registered, where it is known: the list doesn't say it. */
  readonly sex?: string
  readonly ageYears?: number
  /** outreach.sensitive-test.write: otherwise the follow-up is read only. */
  readonly canWrite: boolean
  readonly accountId?: string
  readonly membershipId?: string | undefined
  /** Health ID Outreach's own site: a save with no signal is kept on this phone and sent later. */
  readonly keepOnDevice: boolean
  /** Told where their follow-up stands each time Health ID answers. */
  readonly onStanding: (standing: FollowUpStanding) => void
  /** Told, in words, when their registration is gone or its details were deleted. */
  readonly onGone: (text: string) => void
  /** Told when Health ID won't show this membership their results (403): nor the list, then. `notSaved`: met while saving a follow-up. */
  readonly onNotAllowed: (notSaved?: boolean) => void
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
  // `bySelf`: what the phone sent by itself, beside what is typed here and not saved.
  const [notice, setNotice] = useState<{ readonly text: string; readonly waiting?: boolean; readonly bySelf?: boolean } | null>(null)
  const latest = useRef({ onStanding, onGone, onNotAllowed })
  latest.current = { onStanding, onGone, onNotAllowed }
  const keptRef = useRef<PendingSensitiveTests | null>(null)
  const holdKept = useCallback((entry: PendingSensitiveTests | null) => { keptRef.current = entry; setKept(entry) }, [])
  // This phone's storage couldn't be read when last asked: what it keeps is as last seen, never taken for sent.
  const [unread, setUnread] = useState(false)
  // Whether what is kept outlives a reload: not in a browser without storage, where only this page has it.
  const [lasting, setLasting] = useState(true)
  const keptIn = useCallback(async (store: SensitiveStore): Promise<PendingSensitiveTests | null> => {
    setLasting(store.durable)
    const entry = await sensitiveKeptIn(store, accountId ?? '', facilityId, { caseId })
    setUnread(entry === 'unreadable')
    return entry === 'unreadable' ? stillKept(keptRef.current, accountId ?? '', facilityId, { caseId }) : entry
  }, [accountId, facilityId, caseId])
  const keptNow = useCallback(async () => (keeps ? keptIn(await outreachSensitiveStore()) : null), [keeps, keptIn])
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
  // What was sent with no answer that is kept nowhere any more, or by this phone while this page was open.
  const unanswered = useRef<readonly Sent[]>([])
  // Every result put together here to be sent, and what of it was typed.
  const put = useRef<Sent[]>([])
  // Where a save is held while it is sent when none is kept on this phone: this page's memory.
  const pageStore = useRef<SensitiveStore | null>(null)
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
  const closed = useCallback((caught: unknown, notSaved = false): boolean => {
    if (!isHidApiError(caught)) return false
    if (GONE.has(caught.code)) latest.current.onGone(sensitiveRefusal(caught) ?? SENSITIVE_NOT_FOUND)
    else if (caught.status === 403) latest.current.onNotAllowed(notSaved)
    else return false
    return true
  }, [])

  const load = useCallback(async (signal?: AbortSignal) => {
    own.current += 1
    let copy: PendingSensitiveTests | null = null
    try {
      copy = await keptNow()
      let sent = false
      // Kept here, and there may be signal: sent first, so what is read is what Health ID holds now.
      if (copy?.state === 'waiting' && !signal?.aborted) {
        sent = (await sendSensitiveNow(copy.entryId)).kind === 'sent'
        copy = await keptNow()
      }
      if (signal?.aborted) return
      const answer = await staffApi.outreachSensitiveTests(facilityId, caseId, signal)
      if (signal?.aborted) return
      const saved = answer?.sensitiveTests ?? null
      // Everyone on the list has a result: none is left once their details are deleted.
      if (!saved) { latest.current.onGone(SENSITIVE_REDACTED); return }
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
      holdKept(copy)
      setRead({ kind: 'failed', text: noConnection(caught) ? copy ? FOLLOW_UP_KEPT_NEEDS_SIGNAL : FOLLOW_UP_NEEDS_SIGNAL
        : healthIdUnavailable(caught) ? copy ? FOLLOW_UP_KEPT_UNAVAILABLE : FOLLOW_UP_UNAVAILABLE
        : isHidApiError(caught) && caught.status === 403 ? SENSITIVE_NOT_OPENED : refusal ?? SENSITIVE_NOT_LOADED })
    } finally {
      done()
    }
  }, [facilityId, caseId, keptNow, show, closed, holdKept, done])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // The page's queue sent the kept copy, or stopped it, meanwhile: what Health ID holds now is read, and what was typed stays.
  useEffect(() => {
    if (!keeps) return undefined
    let open = true
    const look = async () => {
      if (own.current > 0) { missed.current = true; return }
      if (!keptRef.current) return
      const entry = await keptNow()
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
      unanswered.current = [...unanswered.current, ...sentAs(before.base, gone, put.current)]
      reading.current?.abort()
      const controller = new AbortController()
      reading.current = controller
      const answer = await staffApi.outreachSensitiveTests(facilityId, caseId, controller.signal).catch((caught: unknown) => {
        if (open && !controller.signal.aborted) closed(caught)
        return null
      })
      if (!open || controller.signal.aborted || !answer) return
      const held = answer.sensitiveTests ?? null
      if (!held) { latest.current.onGone(SENSITIVE_REDACTED); return }
      setTyped(current => Object.fromEntries(Object.entries(current).map(([code, typed]) => {
        const sent = gone.find(test => test.test === code)
        return [code, sent && typed ? typedAfter(typed, sent, savedRows(held).find(row => row.test === code)) : typed]
      })))
      show(held, answer.offers)
      if (!entry && holdsAll(held, gone)) setNotice({ text: SENSITIVE_SENT, bySelf: true })
    }
    recheck.current = () => { void look() }
    const stop = onSensitiveChange(() => { void look() })
    return () => { open = false; recheck.current = () => undefined; reading.current?.abort(); stop() }
  }, [keeps, keptNow, facilityId, caseId, show, closed, holdKept])

  const saved = read.kind === 'ready' ? read.saved : null
  const rows = savedRows(saved)
  const blocks = rows.filter(row => drawn.has(row.test))
  const offered = (code: string) => read.kind !== 'ready' || !read.offered || read.offered.includes(code)
  const canChange = (row: OutreachSensitiveTest) => canWrite && FOLLOW_UP_RESULTS.has(row.result) && offered(row.test) && !off.has(row.test)
  // Typed and not saved yet: leaving, signing out and closing the page ask first. So is what only this page has.
  const typedHere = canWrite ? blocks.filter(row => FOLLOW_UP_RESULTS.has(row.result)
    && Object.keys(changesFrom(asSaid(row, laid[row.test]), asSaid(row, typed[row.test]))).length > 0).map(row => row.test) : []
  const unsaved = typedHere.length > 0 || (keeps && !lasting && kept !== null)
  useEffect(() => {
    onUnsaved(unsaved)
    unsavedSensitiveTests.current = unsaved
    if (!unsaved) return undefined
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => { window.removeEventListener('beforeunload', warn); unsavedSensitiveTests.current = false }
  }, [onUnsaved, unsaved])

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
    const open = blocks.filter(canChange)
    reading.current?.abort()
    setBusy(true)
    own.current += 1
    try {
      const target = { caseId }
      const account = accountId ?? ''
      const page = pageStore.current ??= memorySensitiveStore()
      const phone = keeps ? await outreachSensitiveStore() : null
      // This phone's copy as it stands now: the phone may be sending it, or have sent it, since it was read here.
      const before = keptRef.current
      const copy = phone ? await keptIn(phone) : null
      if (before) unanswered.current = [...unanswered.current, ...sentAs(before.base, before.tests.filter(test => !copy?.tests.some(other => other.test === test.test)), put.current)]
      holdKept(copy)
      const inPage = await sensitiveKeptIn(page, account, facilityId, target)
      const held = inPage === 'unreadable' ? null : inPage
      const sent = [...unanswered.current, ...[copy, held].flatMap(entry => (entry ? sentAs(entry.base, ownRows(entry), put.current) : []))]

      const job: Job = { saving: new Map(), replaced: new Set(), uncleared: new Set() }
      const back: { test: OutreachSensitiveTestCode; to: OutreachSensitiveTestInput }[] = []
      // A follow-up kept from another page since this one was drawn is under what is typed here, never let go unseen.
      const unseen = keptChanges(copy, open.filter(row => !laid[row.test]))
      for (const row of open) {
        const [under, here] = [unseen[row.test], typed[row.test]]
        const said = under && here ? { changes: { ...under.changes, ...here.changes }, over: here.changes.referredTo === undefined ? under.over : here.over } : under ?? here
        const now = asSaid(row, said)
        const changes = Object.fromEntries(PARTS.filter(part => now[part] !== partsOf(row)[part]
          || sent.some(({ test, changes: said }) => test.test === row.test && said[part] !== undefined && said[part] !== now[part])).map(part => [part, now[part]])) as Changes
        const kept = copyOf(copy, row) ?? copyOf(held, row)
        if (Object.keys(changes).length) job.saving.set(row.test, { row, changes, copy: kept && { mine: kept, on: (copyOf(copy, row) ? copy : held)?.base?.[row.test] } })
        // Put back as it was: what is kept of it goes, or is put right where it may be already.
        if (kept && (laid[row.test] || !copyOf(copy, row)) && Object.keys(changesFrom(partsOf(row), now)).length === 0) back.push({ test: row.test, to: sensitiveInputOf(row) })
        // Theirs is shown beside each of these.
        if (changes.referredTo && theirReferral(row, said)) job.replaced.add(row.test)
      }
      const body = [...job.saving.values()].filter(({ row }) => !back.some(({ test }) => test === row.test))
      if (body.length === 0 && back.length === 0) {
        const refused = blocks.find(row => off.has(row.test) && Object.keys(changesFrom(partsOf(row), asSaid(row, typed[row.test]))).length > 0)
        setFormError(refused ? followUpOffText([refused.test]) : SENSITIVE_UNCHANGED)
        focus(errorId)
        return
      }
      const change: SensitiveSave = {
        accountId: account, membershipId, facilityId, target, tests: body.map(({ row, changes, copy: kept }) => followUpEntry(row, changes, kept)),
        base: Object.fromEntries(body.map(({ row }) => [row.test, sensitiveInputOf(row)])), baseVersion: saved?.version ?? null, back,
        own: unanswered.current.map(({ test }) => test).filter(({ test }) => job.saving.has(test)), send: true, known: saved, lay: layOver(job, sent),
      }
      put.current.push(...change.tests.map(test => ({ test, changes: job.saving.get(test.test)!.changes })))
      // Another result for one of these is on this phone, not sent yet: it stays there, and this page alone holds the follow-up.
      const apart = body.some(({ row }) => copy?.tests.some(test => test.test === row.test && test.result !== row.result))
      let store = phone && !apart ? phone : page
      // This phone can't keep it just now (its storage is full, say): held by this page alone, and sent all the same.
      // One put back is still on the phone then, and may be sent.
      let stuck: readonly OutreachSensitiveTestCode[] = []
      const here = () => saveSensitive(page, { ...change, back: back.filter(({ test }) => !stuck.includes(test)), here: true })
      const first = store
      const result = first === page ? await here() : await saveSensitive(first, change).catch(() => saveSensitive(first, change)).catch(() => {
        store = page
        stuck = back.map(({ test }) => test).filter(test => keptRef.current?.tests.some(row => row.test === test))
        return here()
      })
      await sayResult(result, job, store === page ? null : store, stuck)
    } catch {
      setFormError(SENSITIVE_FAILED)
      focus(errorId)
    } finally {
      setBusy(false)
      done()
    }
  }

  /** Lays the follow-up over what Health ID holds by the time it is sent. `sent`: what this page or phone may have saved already. */
  function layOver({ saving, replaced, uncleared }: Job, sent: readonly Sent[]): LayOver {
    return (code, theirs) => {
      const mine = saving.get(code)
      if (!mine) return undefined
      // Someone changed the result itself: this page never puts one back.
      if (!theirs || theirs.result !== mine.row.result) return null
      const { referredTo } = partsOf(theirs)
      const written = referredTo !== '' && referredTo !== partsOf(mine.row).referredTo && !sent.some(({ test }) => test.test === code && partsOf(test).referredTo === referredTo)
      const { referredTo: said, ...ticks } = mine.changes
      if (written && said && said !== referredTo) replaced.add(code)
      // Theirs has gone, or become this same place, since it was last read: nothing of theirs is replaced.
      else if (!referredTo || (said === referredTo && !sent.some(({ test }) => test.test === code && partsOf(test).referredTo === said))) replaced.delete(code)
      // A referral only cleared here is not one said here: theirs stays.
      if (written && said === '') { uncleared.add(code); mine.changes = ticks }
      mine.row = theirs
      const laid = followUpEntry(theirs, mine.changes, mine.copy)
      put.current.push({ test: laid, changes: mine.changes })
      return laid
    }
  }

  /** Says what a save came to, and shows what Health ID and this phone hold now. `phone`: where it is kept; null for this page alone. */
  async function sayResult({ outcome, refused: named, dropped, together, kept: left, held, taken, own: mine }: SensitiveSaved, { saving, replaced, uncleared }: Job, phone: SensitiveStore | null,
    stuck: readonly OutreachSensitiveTestCode[]) {
    // One put back as it was, after a save with no answer, can be refused too: it is never said to be saved.
    const refused = [...named, ...[...saving.keys()].filter(code => ![...named.map(({ test }) => test), ...dropped, ...taken].includes(code)).flatMap(test => {
      const stop = stopOf(left, test)
      const caught = outcome.kind === 'refused' ? outcome.caught : undefined
      return caught !== undefined || (stop && stop !== 'clash') ? [{ test, refusal: stop && stop !== 'clash' ? stop.refusal : sensitiveRefusal(caught), caught }] : []
    })]
    if (refused.some(({ caught }) => isHidApiError(caught) && GONE.has(caught.code) && closed(caught))) return
    if (held === null) { latest.current.onGone(SENSITIVE_REDACTED); return }
    // Refused to this membership: the results may not be theirs to see any more either.
    if (refused.some(({ caught }) => isHidApiError(caught) && caught.status === 403)
      && await staffApi.outreachSensitiveTests(facilityId, caseId).then(() => false, (caught: unknown) => closed(caught, true))) return
    const waiting = outcome.kind === 'waiting'
    const refusedHere = new Set<string>([...refused.map(({ test }) => test), ...stuck])
    const concerned = [...new Set([...saving.keys(), ...taken])]
    const over = concerned.filter(code => !refusedHere.has(code) && !dropped.includes(code) && !taken.includes(code))
    // Answered: whatever was sent of these before is settled there. Until then Health ID may hold any of it.
    const asked = new Map(rows.map(row => [row.test, row]))
    unanswered.current = [...unanswered.current, ...sentAs(Object.fromEntries([...asked].map(([code, row]) => [code, sensitiveInputOf(row)])), mine, put.current)]
      .filter(({ test }) => waiting || !over.includes(test.test))
    // What this phone keeps now. Saved by this page alone, its own copy of the same follow-up has been laid over and goes.
    let entry = phone ? left : await keptNow()
    const spare = new Set<string>(phone || waiting ? [] : over.filter(code => { const row = asked.get(code); return row && copyOf(entry, row) }))
    if (spare.size) {
      const after = await removeSensitiveTests(await outreachSensitiveStore(), accountId ?? '', facilityId, { caseId }, spare)
      if (after !== 'unreadable') entry = after
      stuck = [...stuck, ...[...spare].flatMap(code => entry?.tests.filter(({ test }) => test === code).map(({ test }) => test) ?? [])]
    }
    if (keeps) { keptRef.current = entry; setKept(entry) }
    if (held !== undefined) show(held)
    const kept = waiting && phone !== null
    // Waiting on this phone: as last laid over what Health ID holds.
    const now: ByTest = kept ? Object.fromEntries(over.map(code => [code, { changes: saving.get(code)!.changes, over: typed[code]?.over ?? partsOf(saving.get(code)!.row).referredTo }])) : {}
    const settled = new Set<string>([...dropped, ...taken, ...(kept || !waiting ? over : [])])
    setLaid({ ...keptChanges(entry, savedRows(held === undefined ? saved : held)), ...now })
    setTyped(current => ({ ...without(current, settled), ...now }))

    const switchedOff = refused.filter(({ test, caught }) => testSwitchedOff(caught) === test).map(({ test }) => test)
    // Left out from now on, so none stops the others being saved; what was typed for it stays on screen to copy.
    if (switchedOff.length) setOff(current => new Set([...current, ...switchedOff]))
    let said = ''
    if (kept && over.length) {
      const { why } = outcome
      said = why === 'crowded' ? SENSITIVE_KEPT_CROWDED : why === 'later' || why === 'sending' ? SENSITIVE_WAITING : sensitiveKeptText(why, phone.durable)
    } else if (!waiting && over.length) {
      const text = followUpOfAll(held === undefined ? saved : held).needed ? FOLLOW_UP_PART_SAVED : FOLLOW_UP_DONE
      said = together || replaced.size > 0 ? `${text} ${savedTogetherText(labelsOf([...replaced].filter(code => over.includes(code))), labelsOf(uncleared))}` : text
    } else if (taken.length) said = FOLLOW_UP_UNDONE
    if (said) setNotice({ text: said, ...(kept ? { waiting: true } : {}) })
    const error = [
      switchedOff.length ? followUpOffText(switchedOff) : '',
      ...new Set(refused.filter(({ test }) => !switchedOff.includes(test))
        .map(({ refusal, caught }) => refusal ?? (isHidApiError(caught) && caught.status === 403 ? SENSITIVE_NOT_ALLOWED : SENSITIVE_FAILED))),
      dropped.length ? resultChangedText(labelsOf(dropped)) : '',
      stuck.length ? notTakenOffText(labelsOf(stuck)) : '',
      waiting && !phone ? (outcome.why === 'crowded' ? FOLLOW_UP_CLASH : outcome.why === 'connection' ? FOLLOW_UP_NOT_SENT : outcome.why === 'unavailable' ? FOLLOW_UP_UNAVAILABLE : outcome.why === 'paused' ? FOLLOW_UP_PAUSED : SENSITIVE_FAILED) : '',
    ].filter(Boolean).join(' ')
    if (error) { setFormError(error); focus(errorId) }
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
        {canWrite && standing.needed && (!offered(code) || off.has(code)) ? <p className="m-0 text-body text-ink-2">{FOLLOW_UP_OFF}</p> : null}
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
  const keptWaits = kept?.tests.some(test => stopOf(kept, test.test) === undefined) === true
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
        <div role="status">{notice ? <Alert intent={notice.waiting ? 'warning' : 'success'} live={false}
          title={notice.bySelf && typedHere.length ? `${notice.text} ${notSavedYetText(labelsOf(typedHere))}` : notice.text}>{null}</Alert>
          : why.includes(undefined) || (read.kind === 'failed' && keptWaits) ? <Alert intent={lasting ? 'info' : 'warning'} live={false} title={lasting ? SENSITIVE_WAITING : SENSITIVE_KEPT_PAGE}>{null}</Alert> : null}</div>
        {unread ? <Alert intent="warning" live={false}>{SENSITIVE_UNREADABLE}</Alert> : null}
        {read.kind === 'failed' && kept && !keptWaits ? <Alert intent="warning" live={false}>{FOLLOW_UP_KEPT_NOT_SENT}</Alert> : null}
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

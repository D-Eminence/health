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
  SENSITIVE_FAILED, SENSITIVE_NOT_LOADED, SENSITIVE_SENT, SENSITIVE_TESTS, SENSITIVE_UNCHANGED, SENSITIVE_WAITING, SENSITIVE_WHO_SEES, SENSITIVE_WHO_SEES_KEPT,
  squeeze, testOffText,
} from './SensitiveTests'
import {
  heldHasAll, keepSensitiveTests, onSensitiveChange, removeSensitiveTestsFor, sameTestResult, sensitiveInputOf, sensitiveKeptFor, sensitiveRefusal,
  SENSITIVE_CLASH_CODES, SENSITIVE_INVALID, SENSITIVE_NOT_ALLOWED, SENSITIVE_NOT_FOUND, SENSITIVE_REDACTED, testSwitchedOff,
  type PendingSensitiveTests, type SensitiveBase,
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
 *   both said where the person was referred does this one replace theirs (said so).
 * - A result someone else changed meanwhile is never put back: its follow-up isn't sent, and the page says why.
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
export const FOLLOW_UP_NOT_SENT = 'No signal, so this wasn’t saved. Keep the follow-up on paper, then try again when there is signal.'
/** Someone else saved between every try. */
export const FOLLOW_UP_CLASH = 'Other people are saving for this person right now, so this wasn’t saved. What they saved is shown here. Check it, then save again.'
/** Someone else saved for this person meanwhile, and both are kept; `replaced`: where both said where they were referred. */
export function savedTogetherText(replaced: readonly string[]): string {
  return `Someone else saved for this person too, and both are kept.${replaced.length ? ` You both said where they were referred (${replaced.join(', ')}): yours replaced theirs.` : ''}`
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
type ByTest = Readonly<Partial<Record<OutreachSensitiveTestCode, Changes>>>
const PARTS = ['resultGivenInPerson', 'posttestCounselled', 'referredTo'] as const
const partsOf = (row: Partial<OutreachSensitiveTestInput> | null | undefined): Parts => ({
  resultGivenInPerson: row?.resultGivenInPerson === true, posttestCounselled: row?.posttestCounselled === true, referredTo: squeeze(row?.referredTo ?? ''),
})
/** Only what `now` says otherwise than `before`. */
function changesFrom(before: Parts, now: Parts): Changes {
  return Object.fromEntries(PARTS.filter(part => now[part] !== before[part]).map(part => [part, now[part]]))
}
const typedOver = (row: OutreachSensitiveTest, changes: Changes | undefined): Parts => {
  const parts = { ...partsOf(row), ...changes }
  return { ...parts, referredTo: squeeze(parts.referredTo) }
}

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

/** What this phone's kept copy adds to the follow-ups Health ID holds: only for the same result, and only what it changed. */
function keptChanges(kept: PendingSensitiveTests | null, rows: readonly OutreachSensitiveTest[]): ByTest {
  const base: SensitiveBase = kept?.base ?? null
  return Object.fromEntries((kept?.tests ?? []).flatMap(test => {
    if (!FOLLOW_UP_RESULTS.has(test.result) || rows.find(row => row.test === test.test)?.result !== test.result) return []
    const changes = changesFrom(partsOf(base?.[test.test]), partsOf(test))
    return Object.keys(changes).length ? [[test.test, changes]] : []
  }))
}

/** How many times a save is laid over someone else's and sent again, before it is left for the person to check. */
const ROUNDS = 2
/** The registration is gone, or its details were deleted: nothing more can be recorded for them. */
const GONE: ReadonlySet<string> = new Set(['OUTREACH_REGISTRATION_NOT_FOUND', 'OUTREACH_REGISTRATION_REDACTED'])

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly text: string }
  /** `offered`: the tests switched on here, where the read says. */
  | { readonly kind: 'ready'; readonly saved: OutreachSensitiveTests | null; readonly offered: readonly string[] | undefined }

export function FollowUpTests({ facilityId, caseId, sex, ageYears, canWrite, accountId, keepOnDevice, onStanding, onGone, onUnsaved }: {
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
  const latest = useRef({ onStanding, onGone, kept })
  latest.current = { onStanding, onGone, kept }
  // Whether this page itself is changing what is kept: only the page's queue is listened to.
  const own = useRef(0)
  // The save last sent and its key: the same follow-up sent again after a lost answer is saved once.
  const attempt = useRef<{ readonly signature: string; readonly key: string } | null>(null)
  const focus = useFocusById()
  const id = (field: string) => `outreach-follow-up-${caseId}-${field}`
  const errorId = id('error')

  const show = useCallback((saved: OutreachSensitiveTests | null, offers?: { readonly sensitiveTests?: unknown }) => {
    const offered = Array.isArray(offers?.sensitiveTests) ? offers.sensitiveTests.filter((code): code is string => typeof code === 'string') : undefined
    setRead(current => ({ kind: 'ready', saved, offered: offered ?? (current.kind === 'ready' ? current.offered : undefined) }))
    setDrawn(current => new Set([...current, ...savedRows(saved).filter(row => followUpOf(row).needed).map(row => row.test)]))
    latest.current.onStanding(followUpOfAll(saved))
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
      setKept(copy)
      setLaid(changes)
      setTyped(changes)
      show(saved, answer?.offers)
      if (sent && !copy) setNotice({ text: SENSITIVE_SENT })
    } catch (caught) {
      if (signal?.aborted) return
      const refusal = sensitiveRefusal(caught)
      if (isHidApiError(caught) && GONE.has(caught.code)) latest.current.onGone(refusal ?? SENSITIVE_NOT_FOUND)
      setRead({ kind: 'failed', text: noConnection(caught) ? FOLLOW_UP_NEEDS_SIGNAL : healthIdUnavailable(caught) ? FOLLOW_UP_UNAVAILABLE
        : isHidApiError(caught) && caught.status === 403 ? SENSITIVE_NOT_ALLOWED : refusal ?? SENSITIVE_NOT_LOADED })
    } finally {
      own.current -= 1
    }
  }, [facilityId, caseId, keeps, accountId, show])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // The page's queue sent (or marked) the kept copy meanwhile: what Health ID holds now is read, and what was typed stays.
  useEffect(() => {
    if (!keeps || !accountId) return undefined
    let open = true
    const stop = onSensitiveChange(() => {
      const before = latest.current.kept
      if (own.current > 0 || !before) return
      void sensitiveKeptFor(accountId, facilityId, { caseId }).then(async entry => {
        if (!open || own.current > 0) return
        setKept(entry)
        if (entry) return
        setLaid({})
        const answer = await staffApi.outreachSensitiveTests(facilityId, caseId).catch(() => null)
        if (!open || own.current > 0 || !answer) return
        show(answer.sensitiveTests ?? null, answer.offers)
        if (heldHasAll(answer.sensitiveTests ?? null, before.tests)) setNotice({ text: SENSITIVE_SENT })
      })
    })
    return () => { open = false; stop() }
  }, [keeps, accountId, facilityId, caseId, show])

  const saved = read.kind === 'ready' ? read.saved : null
  const rows = savedRows(saved)
  const blocks = rows.filter(row => drawn.has(row.test))
  const offered = (code: string) => read.kind !== 'ready' || !read.offered || read.offered.includes(code)
  const canChange = (row: OutreachSensitiveTest) => canWrite && FOLLOW_UP_RESULTS.has(row.result) && offered(row.test) && !off.has(row.test)
  /** This phone's kept copy of the very result shown. */
  const keptCopy = (row: OutreachSensitiveTest) => kept?.tests.find(test => test.test === row.test && test.result === row.result)
  const unsaved = canWrite && blocks.some(row => FOLLOW_UP_RESULTS.has(row.result)
    && Object.keys(changesFrom(typedOver(row, laid[row.test]), typedOver(row, typed[row.test]))).length > 0)
  useEffect(() => { onUnsaved(unsaved) }, [onUnsaved, unsaved])

  function update<K extends keyof Parts>(code: OutreachSensitiveTestCode, part: K, value: Parts[K]) {
    setNotice(null)
    setTyped(current => ({ ...current, [code]: { ...current[code], [part]: value } }))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || read.kind !== 'ready' || !canWrite) return
    setFormError('')
    setNotice(null)
    const fail = (text: string) => { setFormError(text); focus(errorId) }
    const open = blocks.filter(canChange)
    const changed = open.flatMap(row => {
      const changes = changesFrom(partsOf(row), typedOver(row, typed[row.test]))
      return Object.keys(changes).length ? [{ row, changes, copy: keptCopy(row) }] : []
    })
    const body = changed.map(({ row, changes, copy }) => followUpEntry(row, changes, copy))
    setBusy(true)
    own.current += 1
    try {
      // A kept follow-up put back as it was: this phone's copy of it goes, so it isn't sent later.
      const undone = open.filter(row => laid[row.test] && !changed.some(entry => entry.row === row)).map(row => row.test)
      if (undone.length && accountId) await dropKept(new Set(undone))
      if (body.length === 0) {
        const refused = blocks.find(row => off.has(row.test) && Object.keys(changesFrom(partsOf(row), typedOver(row, typed[row.test]))).length > 0)
        if (undone.length) setNotice({ text: FOLLOW_UP_UNDONE })
        else fail(refused ? testOffText(SENSITIVE_TESTS[refused.test].label, false, true) : SENSITIVE_UNCHANGED)
        return
      }
      const version = saved?.version ?? null
      const signature = JSON.stringify([body, version])
      if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
      const { key } = attempt.current
      try {
        await send(body, changed, version, key)
      } catch (caught) {
        const offTest = body.find(test => test.test === testSwitchedOff(caught))
        const lost = noConnection(caught) || healthIdUnavailable(caught)
        if (!lost) attempt.current = null
        if (offTest) {
          // Left out from now on, so it never stops the others being saved; what was typed for it stays on screen to copy.
          setOff(current => new Set([...current, offTest.test]))
          fail(testOffText(SENSITIVE_TESTS[offTest.test].label, body.length > 1, true))
        } else if (lost && keeps && accountId && !changed.some(({ row, copy }) => !copy && kept?.tests.some(test => test.test === row.test))) {
          await keep(body, changed, version, key, healthIdUnavailable(caught) ? 'unavailable' : 'connection')
        } else if (isHidApiError(caught) && GONE.has(caught.code)) {
          latest.current.onGone(caught.code === 'OUTREACH_REGISTRATION_REDACTED' ? SENSITIVE_REDACTED : SENSITIVE_NOT_FOUND)
        } else {
          fail(isHidApiError(caught) && SENSITIVE_CLASH_CODES.has(caught.code) ? FOLLOW_UP_CLASH
            : noConnection(caught) ? FOLLOW_UP_NOT_SENT : healthIdUnavailable(caught) ? FOLLOW_UP_UNAVAILABLE
              : sensitiveRefusal(caught) ?? (isHidApiError(caught) && caught.status === 403 ? SENSITIVE_NOT_ALLOWED : SENSITIVE_FAILED))
        }
      }
    } finally {
      own.current -= 1
      setBusy(false)
    }
  }

  /** Takes these tests off this phone's kept copy; anything else in it stays. */
  async function dropKept(codes: ReadonlySet<string>) {
    if (!accountId || !latest.current.kept) return
    setKept(await removeSensitiveTestsFor(accountId, facilityId, { caseId }, codes))
    setLaid(current => without(current, codes))
  }

  type Changed = { readonly row: OutreachSensitiveTest; readonly changes: Changes; readonly copy: OutreachSensitiveTestInput | undefined }

  /** Sends the follow-up, laid over someone else's save when theirs came first. */
  async function send(body: readonly OutreachSensitiveTestInput[], changed: readonly Changed[], version: number | null, key: string) {
    let sending = body
    let on = version
    let sendKey = key
    let answer: OutreachSensitiveTests | null = null
    let together = false
    let moved: OutreachSensitiveTestCode[] = []
    let replaced: string[] = []
    for (let round = 0; ; round += 1) {
      try {
        answer = (await staffApi.saveOutreachSensitiveTests(facilityId, caseId, sending, { idempotencyKey: sendKey, version: on }))?.sensitiveTests ?? null
        break
      } catch (caught) {
        if (!(isHidApiError(caught) && SENSITIVE_CLASH_CODES.has(caught.code))) throw caught
        const answered = await staffApi.outreachSensitiveTests(facilityId, caseId)
        const held = answered?.sensitiveTests ?? null
        if (round >= ROUNDS) { show(held, answered?.offers); throw caught }
        const now = savedRows(held)
        const next: OutreachSensitiveTestInput[] = []
        together = true
        moved = []
        replaced = []
        for (const { row, changes, copy } of changed) {
          const theirs = now.find(other => other.test === row.test)
          // Someone changed the result itself: this page never puts one back.
          if (!theirs || theirs.result !== row.result) { moved.push(row.test); continue }
          const merged = followUpEntry(theirs, changes, copy)
          if (changes.referredTo !== undefined && theirs.referredTo && theirs.referredTo !== row.referredTo && merged.referredTo !== theirs.referredTo) {
            replaced.push(SENSITIVE_TESTS[row.test].label)
          }
          if (!sameTestResult(theirs, merged)) next.push(merged)
        }
        if (next.length === 0) { answer = held; break }
        sending = next
        on = held?.version ?? null
        sendKey = crypto.randomUUID()
      }
    }
    attempt.current = null
    const settled = new Set<string>(changed.map(({ row }) => row.test))
    await dropKept(new Set(changed.filter(({ row, copy }) => copy && !moved.includes(row.test)).map(({ row }) => row.test)))
    setTyped(current => without(current, settled))
    show(answer)
    if (moved.length < changed.length) {
      const text = followUpOfAll(answer).needed ? FOLLOW_UP_PART_SAVED : FOLLOW_UP_DONE
      setNotice({ text: together ? `${text} ${savedTogetherText(replaced)}` : text })
    }
    if (moved.length) { setFormError(resultChangedText(moved.map(code => SENSITIVE_TESTS[code].label))); focus(errorId) }
  }

  /** Keeps the follow-up on this phone (Health ID Outreach's own site), to be sent when Health ID can take it. */
  async function keep(body: readonly OutreachSensitiveTestInput[], changed: readonly Changed[], version: number | null, key: string, why: 'connection' | 'unavailable') {
    try {
      // With other tests kept already, all are read against what Health ID holds before they are sent, on the version those
      // were typed on: one someone else's save came before is never sent over it because of this save.
      const others = kept?.tests.some(test => !body.some(entry => entry.test === test.test)) ?? false
      const { entry, durable } = await keepSensitiveTests({
        accountId: accountId!, facilityId, target: { caseId }, tests: body, idempotencyKey: key, attempted: true,
        baseVersion: others ? 'unknown' : version, base: Object.fromEntries(changed.map(({ row }) => [row.test, sensitiveInputOf(row)])),
      })
      setKept(entry)
      setLaid(current => ({ ...current, ...Object.fromEntries(changed.map(({ row, changes }) => [row.test, changes])) }))
      setNotice({ text: sensitiveKeptText(why, durable), waiting: true })
    } catch {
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
    const now = { ...partsOf(row), ...typed[code] }
    const locked = !canChange(row) || busy
    const standing = followUpOf(row)
    // Waiting on this phone to be sent: only what that doesn't hold either is still to be recorded.
    const waiting = kept?.state === 'waiting' ? laid[code] : undefined
    const missing = standing.missing.filter(part => !waiting?.[part])
    const tick = (part: 'resultGivenInPerson' | 'posttestCounselled', label: string) => (
      <label className="flex items-start gap-3 text-body text-ink" htmlFor={id(`${code}-${part}`)}>
        <input type="checkbox" className="mt-1 size-5" id={id(`${code}-${part}`)} checked={now[part]} disabled={locked} onChange={event => update(code, part, event.target.checked)} />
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
            <EhrInput id={id(`${code}-referredTo`)} aria-describedby={`${id(`${code}-referredTo`)}-hint`} name={`${code}-referredTo`} value={now.referredTo} readOnly={locked}
              maxLength={200} autoComplete="off" onChange={event => update(code, 'referredTo', event.target.value)} />
          </OutreachField>
        </> : null}
      </fieldset>
    )
  }

  const shownHere = blocks.filter(row => laid[row.test]).length
  const others = kept ? kept.tests.length - shownHere : 0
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
          <ErrorBox message={formError || (shownHere === 0 ? '' : kept?.state === 'clash' ? FOLLOW_UP_KEPT_CLASH : kept?.state === 'refused' ? kept.refusal ?? SENSITIVE_INVALID : '')} />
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
          : shownHere > 0 && kept?.state === 'waiting' ? <Alert intent="info" live={false} title={SENSITIVE_WAITING}>{null}</Alert> : null}</div>
        {others > 0 && read.kind === 'ready' ? (
          <Alert intent={kept?.state === 'waiting' ? 'info' : 'warning'} live={false}>{kept?.state === 'waiting' ? FOLLOW_UP_OTHERS_WAITING : FOLLOW_UP_OTHERS_NOT_SENT}</Alert>
        ) : null}
        {body}
      </div>
    </Card>
  )
}

function without(changes: ByTest, codes: ReadonlySet<string>): ByTest {
  return Object.fromEntries(Object.entries(changes).filter(([code]) => !codes.has(code)))
}

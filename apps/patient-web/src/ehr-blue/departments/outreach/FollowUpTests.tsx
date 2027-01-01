import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { EhrInput } from '@hid/ui/ehr'
import { ShieldCheck } from 'lucide-react'
import { FormActions } from '../../../kasuwa/parts'
import { Alert, Button, Card, CardHeader } from '../../../kasuwa/ui'
import { SAFEGUARDING_AGE, SENSITIVE_WHO_CAN_SEE } from '../../../outreachTerms'
import { staffApi, type OutreachSensitiveTest, type OutreachSensitiveTestCode, type OutreachSensitiveTests } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { dateText } from '../parts/format'
import { goneCode, mayNotRead, partsOf, saveFollowUps, squeeze, stillOpen, typedInto, unheard, unsavedIn, unsureWhy, waitsOn, type ByTest, type FollowUpSave, type Parts } from './followUpSave'
import { useOwnFollowUps } from './followUpOwn'
import {
  careRank, FOLLOW_UP_OFF, FOLLOW_UP_RESULTS, FOLLOW_UP_STAYS, FollowUpNote, followUpOf, followUpOfAll, ResultAdvice, resultWords, type FollowUpStanding,
} from './followUpWords'
import { ErrorBox, OutreachField } from './outreachParts'
import { noteCampaignEnded } from './outreachServed'
import { CAMPAIGN_ENDED_READ_ONLY, CAMPAIGN_ENDED_REFUSED_PAGE } from './screening'
import { SENSITIVE_NOT_FOUND, SENSITIVE_REDACTED } from './sensitiveQueue'
import {
  notSavedYetText, pregnancyTestOffered, savedRows, SENSITIVE_GROUP_PAUSED, SENSITIVE_NOT_LOADED, SENSITIVE_TESTS, SENSITIVE_UNCHANGED, SENSITIVE_WHO_SEES, testOffText,
} from './SensitiveTests'

/*
 * The follow-up of one person's sensitive results, opened from "Follow-up needed" (OutreachFollowUps.tsx; hid-system#447):
 * for each result whose follow-up is not recorded yet, whether they were given it in person, counselled after it, and
 * where they were referred. Nothing left empty stops a save.
 *
 * It records those three things and nothing else: the result is only shown, as Health ID holds it. Online only: it is read
 * from Health ID and saved straight to it (followUpSave.ts, which says what is sent and what is not). Nothing of it is ever
 * written to the phone, so a save that fails or gets no answer leaves everything typed here, says so, and is asked about
 * before the page is left. Results of theirs that this phone still holds are the registration's to show: this page only says
 * that there are some.
 */

/** Only for a slip in typing, and only where it can be corrected: a later test that differs is no reason to change it. */
export const FOLLOW_UP_WRONG_RESULT = 'If this result was typed wrong, correct it in their registration. Don’t change it because a later test differed.'
/** By the ticks, and under "Referred to" (Lane D, 28 December 2026 and 1 January 2027). */
export const FOLLOW_UP_TICKS = 'Tick only what has been done. If you can’t reach them, or they don’t want to hear it, leave it empty so they stay on this list, and tell your clinical lead.'
export const FOLLOW_UP_GIVEN = 'Result given to them in person'
/** The same for a child. */
export const FOLLOW_UP_GIVEN_CHILD = 'Result given in person (for a young child: to their parent or legal guardian)'
export const FOLLOW_UP_REFERRED = 'The clinic or service. If they said no, were treated here or already have a clinic, write that.'
/** Opened with nothing left to record: someone else recorded it meanwhile, or changed the result. */
export const FOLLOW_UP_NOTHING_LEFT = 'Nothing is left to record. Someone may have recorded their follow-up already.'
/** What is left is for a test this build doesn't know. */
export const FOLLOW_UP_NEWER_TEST = 'This page can’t show what is left to record. Reload the page and try again.'
export const FOLLOW_UP_DONE = 'Follow-up recorded. They’re off the “Follow-up needed” list.'
export const FOLLOW_UP_PART_SAVED = 'Saved. They stay on the “Follow-up needed” list until the rest is recorded.'
/** Pressed again with nothing new. */
export const FOLLOW_UP_ALREADY = 'This is already saved.'
/** Which results wait isn't known with no signal, and the list is never kept on the device. */
export const FOLLOW_UP_NEEDS_SIGNAL = 'No signal, so their results can’t be opened. Keep the follow-up on paper, then try again when there is signal.'
export const FOLLOW_UP_READ_SLOW = 'Their results are taking too long to load. Keep the follow-up on paper, then try again in a moment.'
export const FOLLOW_UP_UNAVAILABLE = 'Health ID isn’t available right now. Keep the follow-up on paper, then try again.'
/** Under a refusal that gives its reason, while the follow-up is still to be recorded. */
export const FOLLOW_UP_ON_PAPER = `Keep it on paper. ${FOLLOW_UP_STAYS}`
/** Health ID took nothing of it, and gave no reason this page has words for. */
export const FOLLOW_UP_NOT_SAVED = 'This follow-up wasn’t saved. Keep it on paper.'
/** The same, where one sent before it got no answer: that one may be stored. */
export const FOLLOW_UP_MAYBE_NOT_SAVED = 'This follow-up may not have been saved. Keep it on paper.'
export const FOLLOW_UP_NOT_SENT = 'No signal, so this may not have been saved. Keep the follow-up on paper, then save again when there is signal.'
export const FOLLOW_UP_SLOW = 'Health ID took too long to answer, so this may not have been saved. Keep the follow-up on paper, then save again in a moment.'
export const FOLLOW_UP_DOWN = 'Health ID isn’t available right now, so this may not have been saved. Keep the follow-up on paper, then save again.'
/** Health ID has paused the outreach group, or Outreach is switched off for a time: nothing is wrong with the follow-up. */
export const FOLLOW_UP_PAUSED = `${SENSITIVE_GROUP_PAUSED} ${FOLLOW_UP_STAYS}`
/** Someone else saved between every try. */
export const FOLLOW_UP_CLASH = 'Other people are saving for this person right now, so this wasn’t saved. What they saved is shown here. Check it, then save again.'
/** What is there is as typed here, but a save before it, sent with no answer, may still get there and change it. */
export const FOLLOW_UP_LATE = 'An earlier save had no answer and may still arrive. Open this person again in a few minutes and check what is recorded.'
/** This phone holds results of theirs that were not sent. */
export const FOLLOW_UP_ON_PHONE = 'Results for this person on this phone haven’t been sent. Open their registration to check them.'
/** Where someone else said the person was referred, or cleared it, while another place was typed here. `mine`: what is typed here now. */
export function theirReferralText(theirs: string, mine: string): string {
  if (!theirs) return 'Someone else has cleared where they were referred. Saving puts yours in its place.'
  return `Someone else recorded: ${theirs}. ${mine ? 'Saving puts yours in its place.' : 'If you leave this empty, theirs stays.'}`
}
/** The box was emptied after that line, and saved: what is there is in it again. Whose it is isn't always known. */
export const referralStaysText = (there: string) => `This referral stays: ${there}. To remove it, empty it again, then save.`
/**
 * The same, where it may be this person's own: one sent before got no answer, or may have been saved from elsewhere, and
 * Health ID's answer doesn't tell whose it is. So it says only what is there. `mine`: what is typed here now. `stays`: it
 * was not sent from this page, so an emptied box leaves it there.
 */
export function nowReferralText(there: string, mine: string, stays = false): string {
  if (!there) return 'Health ID now has nothing for where they were referred. Someone may have cleared it. Save again only if yours is right.'
  return `Health ID now has: ${there}. ${mine ? 'Saving puts yours in its place.' : stays ? 'If you leave this empty, it stays.' : 'Saving clears it.'}`
}
/** A tick that Health ID holds otherwise than it was sent from here. */
export function nowTickText(done: boolean): string {
  return done ? 'Health ID now has this as done. Save again only if it hasn’t been done.'
    : 'Health ID now has this as not done. Someone may have taken it back. Save again only if it has been done.'
}
/** At the save: what waits for a look at what is there (its test's label). */
export function lookFirstText(labels: readonly string[]): string {
  return `${notSavedYetText(labels)} What Health ID has now is different. Look at it, then save again if yours is right.`
}
/** Someone else saved for this person meanwhile. `uncleared`: where this page emptied the referral and they had just written one, which stays. */
export function savedTogetherText(uncleared: readonly string[] = []): string {
  return uncleared.length ? `Someone else saved for this person too. They had just recorded where they were referred (${uncleared.join(', ')}), so it wasn’t cleared.`
    : 'Someone else saved for this person too, and both are kept.'
}
/** The results someone else changed meanwhile (their labels): their follow-up isn't sent. One sent before with no answer may be there. */
export function resultChangedText(labels: readonly string[]): string {
  return `Someone changed this result while you were typing, so nothing more was saved for it: ${labels.join(', ')}. What is saved now is shown here.`
}

/** For the tests whose box gave way to a newer referral: what Health ID holds there now. */
const referralStays = (held: OutreachSensitiveTests, gave: readonly OutreachSensitiveTestCode[]) =>
  savedRows(held).filter(row => gave.includes(row.test)).map(row => partsOf(row).referredTo).filter(Boolean).map(referralStaysText).join(' ')
const labelsOf = (codes: readonly OutreachSensitiveTestCode[]) => codes.map(code => SENSITIVE_TESTS[code].label)
/** Tests switched off while the page was open: they still wait for this follow-up. */
export const followUpOffText = (labels: readonly string[]) => `${testOffText(...labels)} ${FOLLOW_UP_STAYS}`

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly text: string }
  /** `offered`: the tests switched on here, where the read says. */
  | { readonly kind: 'ready'; readonly saved: OutreachSensitiveTests; readonly offered: readonly string[] | undefined }

/** What the last press of "Save follow-up" came to, said beside it. */
interface Said {
  /** Saved. */
  readonly done?: string
  /** Nothing went wrong, and nothing was saved. */
  readonly note?: string
  /** Waits for a look at what Health ID has now. */
  readonly look?: string
  readonly problem?: string
}

export function FollowUpTests({ facilityId, caseId, campaignId, sex, ageYears, canWrite, ended, canOpenRegistration, unsent, unread, onStanding, onGuardians, onGone, onNotAllowed, onUnsaved }: {
  readonly facilityId: string
  readonly caseId: string
  readonly campaignId?: string
  /** As registered, where it is known: the list doesn't say it. */
  readonly sex?: string
  readonly ageYears?: number
  /** outreach.sensitive-test.write: otherwise the follow-up is read only. */
  readonly canWrite: boolean
  /** The campaign has ended, for a membership that may not correct saved results after it. */
  readonly ended: boolean
  readonly canOpenRegistration: boolean
  /** This phone holds results for them that were not sent. */
  readonly unsent: boolean
  /** Whether it does isn't known: its storage can't be read, or hasn't answered yet. */
  readonly unread: boolean
  /** Told where their follow-up stands each time Health ID answers. */
  readonly onStanding: (standing: FollowUpStanding) => void
  /** Told which parents or guardians are saved with the results shown. */
  readonly onGuardians: (names: readonly string[]) => void
  /** Told, in words, when their registration is gone or its details were deleted. */
  readonly onGone: (text: string) => void
  /** Told when Health ID won't show this membership their results (403): nor the list, then. `notSaved`: what became of a follow-up it was met while saving, in words. */
  readonly onNotAllowed: (notSaved?: string) => void
  /** Told whether anything typed here isn't saved. */
  readonly onUnsaved: (unsaved: boolean) => void
}) {
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  // The tests drawn: those whose follow-up was to be recorded when read here. They stay once saved, to put a slip right.
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(new Set())
  const [typed, setTyped] = useState<ByTest>({})
  // What Health ID holds in place of what was typed here, until the next save.
  const [asks, setAsks] = useState<FollowUpSave['asks']>({})
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<Said | null>(null)
  const [savedHere, setSavedHere] = useState(false)
  // Health ID refused a change because the campaign has ended.
  const [endedNow, setEndedNow] = useState(false)
  const closed = ended || endedNow
  const latest = useRef({ onStanding, onGuardians, onGone, onNotAllowed })
  latest.current = { onStanding, onGuardians, onGone, onNotAllowed }
  const focus = useFocusById()
  const id = (field: string) => `outreach-follow-up-${caseId}-${field}`
  const own = useOwnFollowUps(caseId, unsent, unread)

  const show = useCallback((saved: OutreachSensitiveTests, offered: readonly string[] | undefined) => {
    setRead({ kind: 'ready', saved, offered })
    setDrawn(current => new Set([...current, ...savedRows(saved).filter(row => followUpOf(row).needed).map(row => row.test)]))
    latest.current.onStanding(followUpOfAll(saved))
  }, [])

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const answer = await staffApi.outreachSensitiveTests(facilityId, caseId, signal)
      if (signal?.aborted) return
      const offers = answer?.offers?.sensitiveTests
      // Everyone on the list has a result: none is left once their details are deleted.
      if (!answer?.sensitiveTests) latest.current.onGone(SENSITIVE_REDACTED)
      else {
        own.read(answer.sensitiveTests.version, undefined)
        show(answer.sensitiveTests, Array.isArray(offers) ? offers.filter(code => typeof code === 'string') : undefined)
      }
    } catch (caught) {
      if (signal?.aborted) return
      const gone = goneCode(caught)
      if (gone) latest.current.onGone(gone === 'OUTREACH_REGISTRATION_REDACTED' ? SENSITIVE_REDACTED : SENSITIVE_NOT_FOUND)
      else if (mayNotRead(caught)) latest.current.onNotAllowed()
      else {
        const why = unsureWhy(caught)
        setRead({ kind: 'failed', text: why ? { signal: FOLLOW_UP_NEEDS_SIGNAL, slow: FOLLOW_UP_READ_SLOW, unavailable: FOLLOW_UP_UNAVAILABLE }[why] : SENSITIVE_NOT_LOADED })
      }
    }
  }, [facilityId, caseId, show, own])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  const saved = read.kind === 'ready' ? read.saved : null
  const rows = savedRows(saved)
  const pregnancy = rows.find(row => row.test === 'pregnancy')?.result
  const knownSex = ['female', 'male'].includes(String(sex ?? '').trim().toLowerCase())
  // The list doesn't say their sex. Not known, "If she is pregnant" is still said for a syphilis result at the ages a
  // pregnancy test is offered: it says itself whom it is for, and waiting for a confirmation test could harm.
  const context = { ageYears, sex: knownSex ? sex : pregnancyTestOffered({ ageYears }) ? 'female' : undefined,
    pregnant: pregnancy === 'positive', pregnancyResult: pregnancy === 'positive' || pregnancy === 'negative' }
  const child = ageYears !== undefined && ageYears < SAFEGUARDING_AGE
  // What asks for care today comes first; the others stay in their order.
  const blocks = rows.filter(row => drawn.has(row.test)).sort((one, other) => careRank(one, context) - careRank(other, context))
  const offered = (code: string) => read.kind !== 'ready' || !read.offered || read.offered.includes(code)
  const needs = (row: OutreachSensitiveTest) => FOLLOW_UP_RESULTS.has(row.result)
  const open = canWrite ? unsavedIn(typed) : []
  const unsaved = open.length > 0
  useEffect(() => { onUnsaved(unsaved) }, [onUnsaved, unsaved])
  const guardians = [...new Set(blocks.filter(row => row.consentMethod === 'guardian').map(row => squeeze(row.guardianName ?? '')).filter(Boolean))].join('\n')
  useEffect(() => { latest.current.onGuardians(guardians ? guardians.split('\n') : []) }, [guardians])

  function update<K extends keyof Parts>(row: OutreachSensitiveTest, part: K, value: Parts[K]) {
    setSaid(null)
    setTyped(current => ({ ...current, [row.test]: typedInto(current[row.test], row, part, value) }))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !saved || read.kind !== 'ready' || !canWrite) return
    setSaid(null)
    if (!unsaved) {
      setSaid({ note: savedHere ? FOLLOW_UP_ALREADY : SENSITIVE_UNCHANGED })
      focus(id('said'))
      return
    }
    setBusy(true)
    const result = await saveFollowUps({ typed, saved, offered: read.offered, ended: closed, own: own.maybe,
      read: () => staffApi.outreachSensitiveTests(facilityId, caseId),
      put: (tests, write) => { own.sending(); return staffApi.saveOutreachSensitiveTests(facilityId, caseId, tests, write) } })
    setBusy(false)
    own.read(result.saved.version, waitsOn(result.typed))
    sayResult(result)
  }

  /** Shows what Health ID holds now, and says what the save came to, where it was pressed. */
  function sayResult({ saved: held, offered: on, typed: left, recorded, asks: theirs, changed, uncleared, gave, late, off, kept, endedNow: over, together, stop }: FollowUpSave) {
    if (over) { noteCampaignEnded(campaignId); setEndedNow(true) }
    const unsure = unheard(left)
    const stays = !unsure && followUpOfAll(held).needed
    const notSaved = unsure ? FOLLOW_UP_MAYBE_NOT_SAVED : stays ? `${FOLLOW_UP_NOT_SAVED} ${FOLLOW_UP_STAYS}` : FOLLOW_UP_NOT_SAVED
    if (stop?.kind === 'gone') { latest.current.onGone(stop.code === 'OUTREACH_REGISTRATION_REDACTED' ? SENSITIVE_REDACTED : `${SENSITIVE_NOT_FOUND} ${unsure ? FOLLOW_UP_MAYBE_NOT_SAVED : FOLLOW_UP_NOT_SAVED}`); return }
    if (stop?.kind === 'not-allowed') { latest.current.onNotAllowed(notSaved); return }
    setTyped(left)
    setAsks(theirs)
    show(held, on)
    if (recorded.length) setSavedHere(true)
    const beside = [together || uncleared.length ? savedTogetherText(labelsOf(uncleared)) : '', over ? '' : referralStays(held, gave)].filter(Boolean).join(' ')
    const waiting = Object.keys(theirs) as OutreachSensitiveTestCode[]
    const why = stop === null ? '' : {
      unsure: () => ({ signal: FOLLOW_UP_NOT_SENT, slow: FOLLOW_UP_SLOW, unavailable: FOLLOW_UP_DOWN }[(stop as { why: 'signal' | 'slow' | 'unavailable' }).why]),
      crowded: () => FOLLOW_UP_CLASH, paused: () => FOLLOW_UP_PAUSED, refused: () => {
        const { words } = stop as { words: string | null }
        return words === null ? notSaved : `${words} ${stays ? FOLLOW_UP_ON_PAPER : 'Keep it on paper.'}`
      },
    }[stop.kind]()
    setSaid({
      ...(recorded.length ? { done: [followUpOfAll(held).needed ? FOLLOW_UP_PART_SAVED : FOLLOW_UP_DONE, beside].filter(Boolean).join(' ') } : uncleared.length || gave.length ? { note: beside } : {}),
      ...(waiting.length || late ? { look: [waiting.length ? lookFirstText(labelsOf(waiting)) : '', late ? FOLLOW_UP_LATE : ''].filter(Boolean).join(' ') } : {}),
      problem: [off.length ? followUpOffText(labelsOf(off)) : '', kept.length ? CAMPAIGN_ENDED_REFUSED_PAGE : '', changed.length ? resultChangedText(labelsOf(changed)) : '', why].filter(Boolean).join(' '),
    })
    focus(id('said'))
  }

  const block = (row: OutreachSensitiveTest) => {
    const code = row.test
    const held = partsOf(row)
    const here = typed[code]
    const locked = !canWrite || !offered(code) || busy
    const standing = followUpOf(row)
    /** What Health ID has in place of this, while it is still to be saved. */
    const inPlace = (part: keyof Parts) => (here && stillOpen(here, part) ? asks[code]?.[part] : undefined)
    const tick = (part: 'resultGivenInPerson' | 'posttestCounselled', label: string) => {
      const ask = inPlace(part)
      return (
        <div className="flex flex-col gap-1">
          <label className="flex items-start gap-3 text-body text-ink" htmlFor={id(`${code}-${part}`)}>
            <input type="checkbox" className="mt-1 size-5" id={id(`${code}-${part}`)} checked={here?.now[part] ?? held[part]}
              // Once the campaign has ended, what is recorded as done stays so.
              disabled={locked || (closed && held[part])} aria-describedby={[canWrite ? id(`${code}-ticks`) : '', ask ? id(`${code}-${part}-now`) : ''].filter(Boolean).join(' ') || undefined}
              onChange={event => update(row, part, event.target.checked)} />
            <span>{label}</span>
          </label>
          {ask ? <p id={id(`${code}-${part}-now`)} className="m-0 text-body text-ink">{nowTickText(ask.there === true)}</p> : null}
        </div>
      )
    }
    const referral = inPlace('referredTo')
    return (
      <fieldset key={code} className="m-0 flex min-w-0 flex-col gap-3 border-0 border-t border-line p-0 pt-4 first:border-t-0 first:pt-0" aria-labelledby={id(`${code}-legend`)}>
        <legend className="sr-only">{SENSITIVE_TESTS[code].label}</legend>
        <h3 id={id(`${code}-legend`)} aria-hidden="true" className="m-0 text-title-3 text-ink">{SENSITIVE_TESTS[code].label}</h3>
        <p className="m-0 text-body text-ink"><strong>Result:</strong> {resultWords(code, row.result)}.</p>
        {canWrite && canOpenRegistration && offered(code) && !closed ? <p className="m-0 text-body text-ink-2">{FOLLOW_UP_WRONG_RESULT}</p> : null}
        <ResultAdvice code={code} result={row.result} repeated={row.repeatedAfterInvalid === true} context={context} />
        {standing.needed ? <FollowUpNote missing={standing.missing} /> : null}
        {canWrite && standing.needed && !offered(code) ? <p className="m-0 text-body text-ink-2">{FOLLOW_UP_OFF}</p> : null}
        {needs(row) ? <>
          {canWrite ? <p id={id(`${code}-ticks`)} className="m-0 text-body text-ink-2">{FOLLOW_UP_TICKS}</p> : null}
          {tick('resultGivenInPerson', child ? FOLLOW_UP_GIVEN_CHILD : FOLLOW_UP_GIVEN)}
          {tick('posttestCounselled', 'Post-test counselling given')}
          <OutreachField id={id(`${code}-referredTo`)} label="Referred to" hint={FOLLOW_UP_REFERRED}>
            <EhrInput id={id(`${code}-referredTo`)} aria-describedby={`${id(`${code}-referredTo`)}-hint${referral ? ` ${id(`${code}-referredTo-now`)}` : ''}`} name={`${code}-referredTo`}
              value={here?.now.referredTo ?? held.referredTo} readOnly={locked} maxLength={200} autoComplete="off" onChange={event => update(row, 'referredTo', event.target.value)} />
          </OutreachField>
          {referral ? <p id={id(`${code}-referredTo-now`)} className="m-0 text-body text-ink break-words">
            {referral.other ? theirReferralText(String(referral.there), squeeze(here?.now.referredTo ?? ''))
              : nowReferralText(String(referral.there), squeeze(here?.now.referredTo ?? ''), referral.stays)}</p> : null}
        </> : null}
      </fieldset>
    )
  }

  // What the last save came to: right above the button that was pressed, and given focus, so it is on screen on a small phone too.
  const saidHere = (
    <div id={id('said')} tabIndex={-1} className="flex scroll-my-4 flex-col gap-3 outline-none">
      <div role="status">
        {said?.done || said?.note ? <Alert intent={said.done ? 'success' : 'info'} live={false} title={said.done ?? said.note} /> : null}
      </div>
      {said?.look ? <Alert intent="warning" title={said.look} /> : null}
      <ErrorBox message={said?.problem ?? ''} />
    </div>
  )
  let body: ReactNode
  if (read.kind === 'loading') body = <p role="status" className="m-0 text-body text-ink-3">Loading results…</p>
  else if (read.kind === 'failed') {
    body = <div className="flex flex-col items-start gap-3"><ErrorBox message={read.text} />
      <Button id={id('retry')} onClick={() => { setRead({ kind: 'loading' }); void load().then(() => focus([id('retry'), id('title')], true)) }}>Try again</Button></div>
  } else if (blocks.length === 0) {
    // After a save too: the one result drawn here was withdrawn meanwhile.
    body = <>{saidHere}<p className="m-0 text-body text-ink-2">{followUpOfAll(saved).needed ? FOLLOW_UP_NEWER_TEST : FOLLOW_UP_NOTHING_LEFT}</p></>
  } else {
    body = (
      <form className="flex flex-col gap-4" noValidate aria-labelledby={id('heading')} onSubmit={event => void save(event)}>
        {closed && canWrite ? <Alert intent="info" live={false}>{CAMPAIGN_ENDED_READ_ONLY}</Alert> : null}
        {blocks.map(block)}
        {saidHere}
        {canWrite && blocks.some(row => needs(row) && (offered(row.test) || open.includes(row.test))) ? (
          <FormActions sticky={false}>
            <Button type="submit" variant="primary" size="lg" aria-busy={busy || undefined} aria-disabled={busy || undefined}>{busy ? 'Saving…' : 'Save follow-up'}</Button>
          </FormActions>
        ) : null}
      </form>
    )
  }

  const times = rows.map(row => row.updatedAt || row.recordedAt || '').filter(Boolean).sort()
  const when = times[times.length - 1]
  // Not "they are not kept on this device" while it holds some that weren't sent, or may.
  const whoSees = unsent || unread ? SENSITIVE_WHO_CAN_SEE : SENSITIVE_WHO_SEES
  return (
    <Card aria-labelledby={id('heading')}>
      <CardHeader as="h2" titleId={id('heading')} icon={ShieldCheck} iconTone="brand" title="Sensitive tests"
        description={when ? `Last saved ${dateText(when)}. ${whoSees}` : whoSees} />
      <div id={id('title')} tabIndex={-1} aria-labelledby={id('heading')} className="flex flex-col gap-4 p-5 outline-none">
        {unsent ? <Alert intent="warning" live={false}>{FOLLOW_UP_ON_PHONE}</Alert> : null}
        {body}
      </div>
    </Card>
  )
}

import { useRef, useState, type FormEvent } from 'react'
import { isHidApiError } from '@hid/http'
import { EhrInput } from '@hid/ui/ehr'
import { FormActions } from '../../../kasuwa/parts'
import { Button } from '../../../kasuwa/ui'
import { useStaff } from '../../../staff/App'
import { staffApi, type OutreachCampaign, type OutreachCase } from '../../../staff/api'
import { useFocusById } from '../../../staff/focus'
import { useDeptAccess } from '../parts/access'
import { errorText } from '../parts/errors'
import { healthIdUnavailable, noConnection, waitsForSignIn } from './offlineQueue'
import type { AgeNow } from './OutreachCaseList'
import { AGE_RANGE, COMPLETE_FIELD, controlProps, ErrorBox, GUARDIAN_NAME_LIMIT, OutreachField, type FieldErrors } from './outreachParts'
import { ageCorrectionServed, campaignHasEnded, noteAgeCorrectionNotServed } from './outreachServed'
import { yearsText } from './PersonPage'
import { CAMPAIGN_ENDED_CODE } from './screening'

/*
 * "Correct the age" on a person's page: an age saved wrong is put right from the volunteer's paper, in place, so what is
 * typed in the health checks stays. It needs signal: nothing of it is kept on the phone.
 */

export const AGE_NEEDS_SIGNAL = 'Correcting an age needs signal. What you typed is still here. When you have signal, press Save age again.'
export const AGE_UNAVAILABLE = 'Health ID can’t take this just now. What you typed is still here. Wait a minute, then press Save age again.'
export const AGE_SAME = 'This is the age already saved. Type the right age, or press Cancel.'
export const AGE_CAMPAIGN_ENDED = 'This campaign has ended, so the age was not changed. Tell your organiser the right age.'
export const AGE_CAMPAIGN_OVER = 'This campaign has ended. If the age is wrong, tell your organiser.'
/** One made with their email, which they can sign in with: only 18 or over to under 18 is refused, never the other way. */
export const AGE_HEALTH_ID_EXISTS = 'This person signs in to their own Health ID, so the age can’t be changed to under 18 here. The saved age was not changed. Tell your organiser.'
export const AGE_GUARDIAN = 'This person is under 18. Enter the name of the parent or guardian who agreed.'
export const AGE_REDACTED = 'This person’s details were deleted, so the age can’t be changed.'
export const AGE_NOT_FOUND = 'This person can’t be found now, so the age was not changed. Go back to the list and press Refresh.'
export const AGE_NOT_ALLOWED = 'Health ID didn’t let you change this age. Ask your organiser.'
export const AGE_NOT_SERVED = 'Ages can’t be corrected here yet. The saved age was not changed. Keep the right age on paper for now.'
export const AGE_FAILED = 'The age was not changed. Please try again.'
export const ageChangedText = (saved?: number) => `Someone else changed this age.${saved === undefined ? '' : ` It is now ${yearsText(saved).toLowerCase()}.`} If it is still wrong, check what you typed and press Save age again.`
/** Said before the next person, while a right age is typed and not saved. */
export const AGE_NOT_SAVED = { title: 'The right age is not saved yet.', lines: ['Press Save age, or Cancel beside it.'] } as const
export const LEAVE_AGE = 'The right age isn’t saved yet. Leave anyway?'

/** Outreach's answers that end the matter for this age, in words that say what to do next. */
const REFUSALS: Readonly<Record<string, string>> = {
  [CAMPAIGN_ENDED_CODE]: AGE_CAMPAIGN_ENDED,
  OUTREACH_AGE_HEALTH_ID_EXISTS: AGE_HEALTH_ID_EXISTS,
  OUTREACH_REGISTRATION_REDACTED: AGE_REDACTED,
}
/** The answers of an Outreach that does not serve the route; its own 404 for the person has a code of its own. */
const ROUTE_NOT_SERVED: ReadonlySet<string> = new Set(['NOT_FOUND', 'API_ROUTE_NOT_FOUND'])

type AgeField = 'age' | 'guardian'

/**
 * The button beside the person's age, the form it opens in place, and what leaving the page must know: a right age typed
 * and not saved, or its save under way. Nothing is offered to a membership that may not write registrations, nor once
 * Outreach has answered that it does not serve it.
 */
export function useCorrectAge({ facilityId, item, campaign, canWrite, group, onAge, onChanged }: {
  readonly facilityId: string
  readonly item: OutreachCase
  readonly campaign: OutreachCampaign | undefined
  readonly canWrite: boolean
  /** At an outreach group a parent or guardian agrees for anyone under 18, as when they are registered. */
  readonly group: boolean
  readonly onAge?: (now: AgeNow) => void
  readonly onChanged: () => Promise<void>
}) {
  const { noSignal } = useStaff()
  const { permissions } = useDeptAccess()
  const [open, setOpen] = useState(false)
  const [right, setRight] = useState('')
  const [guardian, setGuardian] = useState('')
  // The guardian was asked for: by this page as the age was saved, or by Outreach where this page did not.
  const [asked, setAsked] = useState(false)
  const [problems, setProblems] = useState<FieldErrors<AgeField>>({ errors: {}, seq: 0 })
  const [error, setError] = useState('')
  const [said, setSaid] = useState('')
  const [saving, setSaving] = useState(false)
  // Two quick taps are one save.
  const sending = useRef(false)
  // One key per attempt: the same on a retry whose answer was lost, a new one for anything else.
  const attempt = useRef<{ readonly signature: string; readonly key: string } | null>(null)
  const focus = useFocusById()
  const id = (part: string) => `outreach-age-${item.id}-${part}`
  const saved = item.ageYears
  const known = typeof saved === 'number'
  const offered = canWrite && known && ageCorrectionServed()
  const ended = campaignHasEnded(campaign) && !permissions.includes('outreach.campaign.write')

  const needsGuardian = (age: string) => (group || asked) && known && saved >= 18 && /^\d{1,3}$/.test(age.trim()) && Number(age) < 18

  function close() {
    setOpen(false)
    setRight('')
    setGuardian('')
    setAsked(false)
    setProblems(previous => ({ errors: {}, seq: previous.seq }))
    setError('')
    attempt.current = null
  }

  function cancel() {
    if (sending.current) return
    // A save whose answer was lost may have been taken: the list is read again, so the page shows what Health ID holds.
    if (attempt.current) void onChanged()
    close()
    focus(id('open'))
  }

  /** Marks what was refused, focus on the first (or an alert there, when focus is in it already). */
  function refuse(errors: Partial<Record<AgeField, string>>) {
    const first: AgeField = errors.age ? 'age' : 'guardian'
    const here = document.activeElement?.id === id(first)
    setProblems(previous => ({ errors, alert: here ? first : undefined, seq: previous.seq + 1 }))
    if (!here) focus(id(first))
  }

  function refused(caught: unknown) {
    const code = isHidApiError(caught) ? caught.code : ''
    const status = isHidApiError(caught) ? caught.status : 0
    // It may have been saved with its answer lost: the same request is sent again, under the same key.
    if (noConnection(caught)) { setError(AGE_NEEDS_SIGNAL); return }
    if (healthIdUnavailable(caught)) { setError(AGE_UNAVAILABLE); return }
    attempt.current = null
    if (status === 404 && ROUTE_NOT_SERVED.has(code)) {
      noteAgeCorrectionNotServed()
      close()
      setSaid(AGE_NOT_SERVED)
      focus(id('said'), true)
    } else if (code === 'OUTREACH_AGE_CHANGED') {
      const now = isHidApiError(caught) ? (caught.details as { ageYears?: unknown } | null | undefined)?.ageYears : undefined
      if (typeof now === 'number') onAge?.({ id: item.id, ageYears: now, rowVersion: item.rowVersion })
      else void onChanged()
      setError(ageChangedText(typeof now === 'number' ? now : undefined))
    } else if (code === 'OUTREACH_GUARDIAN_REQUIRED') {
      setAsked(true)
      refuse({ guardian: AGE_GUARDIAN })
    } else setError(REFUSALS[code] ?? (status === 404 ? AGE_NOT_FOUND : status === 403 ? (waitsForSignIn(caught) ? AGE_FAILED : AGE_NOT_ALLOWED) : errorText(caught, AGE_FAILED)))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || !known) return
    setError('')
    const typed = right.trim()
    const ageYears = Number(typed)
    const guardianName = guardian.trim().replace(/\s+/g, ' ')
    // Asked for only as it is saved: a box that came as the age box is left would move Save from under the finger.
    const asks = needsGuardian(typed)
    if (asks) setAsked(true)
    const errors: Partial<Record<AgeField, string>> = {}
    if (!typed) errors.age = COMPLETE_FIELD
    else if (!/^\d{1,3}$/.test(typed) || ageYears > 130) errors.age = AGE_RANGE
    else if (ageYears === saved) errors.age = AGE_SAME
    else if (asks && !guardianName) errors.guardian = AGE_GUARDIAN
    else if (asks && guardianName.length < 2) errors.guardian = 'Enter at least 2 characters.'
    if (errors.age || errors.guardian) { refuse(errors); return }
    setProblems(previous => ({ errors: {}, seq: previous.seq }))
    // The session check gets no answer: a request would only wait, with the page held.
    if (noSignal) { setError(AGE_NEEDS_SIGNAL); return }
    const input = { ageYears, expectedAgeYears: saved, ...(asks ? { guardianName } : {}) }
    const signature = JSON.stringify(input)
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() }
    sending.current = true
    setSaving(true)
    try {
      const answer = await staffApi.correctOutreachAge(facilityId, item.id, input, attempt.current.key)
      onAge?.({ id: item.id, ageYears: answer.ageYears ?? ageYears, rowVersion: answer.rowVersion ?? item.rowVersion })
      close()
      setSaid(`Age changed from ${saved} to ${answer.ageYears ?? ageYears}.`)
      // Not from a box of the health checks gone to meanwhile.
      focus(id('open'), true)
    } catch (caught) {
      refused(caught)
    } finally {
      sending.current = false
      setSaving(false)
    }
  }

  const field = (key: AgeField) => ({ error: problems.errors[key], alert: problems.alert === key, seq: problems.seq })
  const button = offered && !open && !ended
    ? <Button id={id('open')} className="min-h-12" aria-expanded={false} onClick={() => { setSaid(''); setOpen(true); focus(id('age')) }}>Correct the age</Button> : null
  const form = canWrite ? <>
    {offered && !open && ended ? <p className="m-0 text-caption text-ink-2">{AGE_CAMPAIGN_OVER}</p> : null}
    {/* Mounted throughout, so what was done is announced. */}
    <p id={id('said')} role="status" tabIndex={-1} className={said ? 'm-0 text-body font-medium text-ink outline-none' : 'hid-ehr-sr-only'}>{said}</p>
    {open && known ? (
      <form className="flex flex-col gap-3 rounded-xl bg-surface p-4 ring-1 ring-line" noValidate aria-label="Correct the age" onSubmit={event => void save(event)}>
        <p className="m-0 text-body text-ink">Age saved: {yearsText(saved)}</p>
        <OutreachField id={id('age')} label="Right age in years" required hint="Under 1 year: enter 0." {...field('age')}>
          {/* Digits as text: nothing but typing changes them (no wheel, no arrows). */}
          <EhrInput type="text" inputMode="numeric" maxLength={3} required autoComplete="off" enterKeyHint="done" value={right} readOnly={saving}
            onChange={event => setRight(event.target.value)}
            {...controlProps(id('age'), problems.errors.age, true)} />
        </OutreachField>
        {asked && needsGuardian(right) ? (
          <OutreachField id={id('guardian')} label="Parent or guardian who agreed" required hint="This person is under 18." {...field('guardian')}>
            <EhrInput maxLength={GUARDIAN_NAME_LIMIT} required autoComplete="off" autoCapitalize="words" autoCorrect="off" spellCheck={false} enterKeyHint="done" value={guardian} readOnly={saving}
              onChange={event => setGuardian(event.target.value)} {...controlProps(id('guardian'), problems.errors.guardian, true)} />
          </OutreachField>
        ) : null}
        <ErrorBox message={error} />
        <FormActions sticky={false}>
          <Button size="lg" className="hid-ehr-dept-outreach-unavailable" aria-disabled={saving || undefined} onClick={cancel}>Cancel</Button>
          <Button type="submit" size="lg" variant="primary" className="hid-ehr-dept-outreach-unavailable" aria-busy={saving || undefined} aria-disabled={saving || undefined}>{saving ? 'Saving…' : 'Save age'}</Button>
        </FormActions>
      </form>
    ) : null}
  </> : null
  return { button, form, saving, typed: open && right.trim() !== '' }
}

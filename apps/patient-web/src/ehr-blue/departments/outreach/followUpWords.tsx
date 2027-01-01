import { Alert, Badge } from '../../../kasuwa/ui'
import type { OutreachFollowUpField, OutreachSensitiveTest, OutreachSensitiveTestCode, OutreachSensitiveTests } from '../../../staff/api'
import { SAFEGUARDING_TEXT } from '../../../outreachTerms'
import { resultChoices, SENSITIVE_HINTS, sensitiveHints, type SensitivePerson } from './SensitiveTests'
import { heldRows } from './sensitiveQueue'

/*
 * What "Follow-up needed" (OutreachFollowUps.tsx) and one person's page of it (FollowUpTests.tsx) both say and work out:
 * which results need a follow-up, what of it is missing, and its words. Lane D's own words where she gave them (her check of
 * 28 December 2026).
 */

/** Results whose follow-up is recorded: whether they were given it in person, counselled after it, and referred. */
export const FOLLOW_UP_RESULTS: ReadonlySet<string> = new Set(['reactive', 'positive'])

/** A result whose follow-up is not recorded yet: said only on the list and on the person's own page of it. */
export const FOLLOW_UP_NOT_RECORDED = 'Follow-up not recorded'
/** What a follow-up can still miss, in words, in the order Outreach says them. */
export const FOLLOW_UP_WORDS: Readonly<Record<OutreachFollowUpField, string>> = {
  resultGivenInPerson: 'result given to them in person', posttestCounselled: 'post-test counselling', referredTo: 'where they were referred',
}
/** What of a follow-up is still missing, as Outreach says it: only the parts this page has words for, in their order. */
export function followUpMissing(missing: unknown): OutreachFollowUpField[] {
  return Array.isArray(missing) ? (Object.keys(FOLLOW_UP_WORDS) as OutreachFollowUpField[]).filter(field => missing.includes(field)) : []
}
/** "Still to record: post-test counselling, where they were referred." */
export function followUpText(missing: readonly OutreachFollowUpField[]): string {
  return missing.length ? `Still to record: ${missing.map(field => FOLLOW_UP_WORDS[field]).join(', ')}.` : 'Still to be recorded.'
}
/** The follow-up of a result whose test is switched off here: Outreach takes no change to it until the test is on again. */
export const FOLLOW_UP_OFF = 'This test is switched off here right now, so its follow-up can’t be saved. Keep it on paper. They stay on the “Follow-up needed” list.'
/** Whatever stopped a follow-up being saved, it is still to be recorded. */
export const FOLLOW_UP_STAYS = 'They stay on the “Follow-up needed” list.'

/** Where a follow-up stands: whether any of it is still to be recorded, and what. */
export interface FollowUpStanding {
  readonly needed: boolean
  readonly missing: readonly OutreachFollowUpField[]
}
export const FOLLOW_UP_RECORDED: FollowUpStanding = { needed: false, missing: [] }
/** One result's, as Outreach says it or, answered by an Outreach before hid-system#447, by the same rule. */
export function followUpOf(row: OutreachSensitiveTest): FollowUpStanding {
  if (typeof row.followUpNeeded === 'boolean') return row.followUpNeeded ? { needed: true, missing: followUpMissing(row.followUpMissing) } : FOLLOW_UP_RECORDED
  if (!FOLLOW_UP_RESULTS.has(row.result)) return FOLLOW_UP_RECORDED
  const missing = (['resultGivenInPerson', 'posttestCounselled', 'referredTo'] as const).filter(part => !row[part])
  return missing.length ? { needed: true, missing } : FOLLOW_UP_RECORDED
}
/** All of a person's results', a test this page has no words for too: they are off the list only once none needs any. */
export function followUpOfAll(saved: OutreachSensitiveTests | null | undefined): FollowUpStanding {
  const each = heldRows(saved).map(followUpOf).filter(standing => standing.needed)
  return each.length ? { needed: true, missing: followUpMissing(each.flatMap(standing => standing.missing)) } : FOLLOW_UP_RECORDED
}

/** "Follow-up not recorded", and what of it, for a saved result that still needs it. */
export function FollowUpNote({ missing }: { readonly missing: readonly OutreachFollowUpField[] }) {
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-body text-ink">
      <Badge size="sm" tone="warn">{FOLLOW_UP_NOT_RECORDED}</Badge><span>{followUpText(missing)}</span>
    </p>
  )
}

/** The words that ask for a referral or treatment today: red, and first, as in the sensitive tests (Lane D, 30 December 2026). */
const TODAY: ReadonlySet<string> = new Set([SENSITIVE_HINTS.hivInfant, SENSITIVE_HINTS.syphilisPregnant])
/**
 * What a saved result means for the person (sensitiveHints). Under 18, the safeguarding line is left out: this page says it
 * once, above everything, in words of its own.
 */
export function ResultAdvice({ code, result, repeated, context }: { readonly code: OutreachSensitiveTestCode; readonly result: string; readonly repeated: boolean
  readonly context: SensitivePerson & { readonly pregnant?: boolean; readonly pregnancyResult?: boolean } }) {
  const hints = sensitiveHints(code, result, repeated, context).filter(hint => hint !== SAFEGUARDING_TEXT)
  const urgent = hints.filter(hint => TODAY.has(hint))
  const others = hints.filter(hint => !TODAY.has(hint))
  const lines = (said: readonly string[]) => <div className="flex flex-col gap-1.5">{said.map(hint => <p key={hint} className="m-0">{hint}</p>)}</div>
  return <>
    {urgent.length ? <Alert intent="error" live={false}>{lines(urgent)}</Alert> : null}
    {others.length ? <Alert intent={FOLLOW_UP_RESULTS.has(result) ? 'warning' : 'info'} live={false}>{lines(others)}</Alert> : null}
  </>
}
/** A result in the page's words ("Non-reactive"). */
export const resultWords = (code: OutreachSensitiveTestCode, result: string) => resultChoices(code).find(choice => choice.value === result)?.label ?? ''

import { isHidApiError } from '@hid/http'
import { commerceRefusal, type CommerceResult } from '../commerce/api'

/** What each refusal says. Anything else says what the billing pages say for it (commerceRefusal). */
export const WALK_IN_WORDS: Readonly<Record<string, string>> = {
  VALIDATION_FAILED: 'This wasn’t accepted. Check what you typed, then try again.',
  WALK_IN_ACCESS_DENIED: 'You can’t open laboratory walk-ins with this role.',
  // The same key sent with other details: something was saved under it, so what is there is looked at first.
  IDEMPOTENCY_CONFLICT: 'An earlier try was already saved with other details. Look in the work list before you save it again.',
  CATALOGUE_ITEM_NOT_FOUND: 'This test isn’t on your price list any more.',
  CONSENT_NEEDED: 'The patient must agree to the tests first.',
  TESTED_ELSEWHERE: 'Only tests done here can be taken.',
  TEST_NOT_AT_COUNTER: 'Not taken at the counter.',
  TEST_NEEDS_REQUEST: 'Needs a doctor’s paper.',
  TEST_NOT_FOR_AGE: 'Not taken at the counter at this age.',
  GUARDIAN_NEEDED: 'Under 18: who is the adult?',
  WALK_IN_REQUEST_NOT_FOUND: 'This request isn’t at this laboratory.',
  // Nothing was saved: the numbers themselves can't be read at the moment, so the correction was never looked at.
  WALK_IN_PHONES_UNREADABLE: 'Phone numbers can’t be read now, so nothing was saved. Try again in a moment.',
  WALK_IN_PHONES_UNAVAILABLE: 'Phone numbers can’t be searched now. Search by name or number instead.',
  WORK_ENDED: 'This test was cancelled or ended.',
  SAMPLE_CHECKS_NEEDED: 'Answer each check first.',
  SAMPLE_TIME_NOT_ALLOWED: 'The time of this sample can’t be right. Check it, and the date and time of this device.',
  SPECIMEN_TYPE_NEEDED: 'Type the kind of sample.',
  SAMPLE_ALREADY_TAKEN: 'This sample was taken already. Can’t it be used? Press Sample no good.',
  SAMPLE_NOT_TAKEN: 'No sample was taken for this test yet.',
  RESULT_ENTERED: 'A result is saved. Correct it, or withdraw it first.',
  RESULT_CHANGED: 'There is a newer result. Look at it before you call.',
  CALL_NOT_OPEN: 'Nothing to call about any more.',
  RECEIVER_NOT_ALLOWED: 'Speak to the adult named on the request.',
  DOCTOR_NOT_AGREED: 'The patient didn’t agree that you tell the doctor.',
  WARNING_TOO_EARLY: 'Check it first.',
  REPEAT_THE_TEST: 'Repeat the test first.',
  RESULT_RELEASED: 'The result is released: make the full call.',
  RESULT_NOT_RELEASED: 'Check and release it first.',
  RESULT_WITHDRAWN: 'This result was taken back.',
  SWAP_OPEN: 'It may be someone else’s sample. Warn them without the value.',
  VALUE_NOT_BY_PHONE: 'This result isn’t told by phone.',
  VALUE_NOT_FOR_THEM: 'Don’t say this result to them.',
  READ_BACK_NEEDED: 'Say the result and ask them to read it back.',
  TIME_NOT_ALLOWED: 'This time can’t be right. Check it, and the date and time of this device.',
}
/** Said before the server looks for the key, so these say nothing of what became of a press before. */
export const WALK_IN_BEFORE_THE_KEY: ReadonlySet<string> = new Set(['WALK_IN_ACCESS_DENIED', 'WALK_IN_PHONES_UNREADABLE'])

/** What a refusal names in `errors`, [{ field, messages }]: the ids it is about, or the fields that are missing or wrong. */
function namedIn(details: unknown, fields: boolean): string[] {
  if (!Array.isArray(details)) return []
  if (fields) return details.map(entry => (entry as { field?: unknown } | null)?.field).filter((field): field is string => typeof field === 'string')
  return details.flatMap(entry => {
    const messages = (entry as { messages?: unknown } | null)?.messages
    return Array.isArray(messages) ? messages.filter((message): message is string => typeof message === 'string') : []
  })
}

/** A walk-in route's answer as the pages read one: its data, not open here (404), or a refusal in words: `words`, where the route has its own. */
export async function walkInAnswer<T>(asked: Promise<T>, words: Readonly<Record<string, string>> = WALK_IN_WORDS): Promise<CommerceResult<T>> {
  try {
    return { ok: true, data: await asked }
  } catch (caught) {
    if (!isHidApiError(caught)) return commerceRefusal(caught)
    if (Object.hasOwn(words, caught.code)) {
      return { ok: false, error: words[caught.code]!, code: caught.code, status: caught.status, named: namedIn(caught.details, caught.code === 'VALIDATION_FAILED'), rule: caught.rule, allowedAt: caught.allowedAt }
    }
    return caught.status === 404 || caught.status === 501 ? { ok: false, notAvailable: true } : commerceRefusal(caught)
  }
}

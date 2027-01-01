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
}
/** Said before the server looks for the key, so these say nothing of what became of a press before. */
export const WALK_IN_BEFORE_THE_KEY: ReadonlySet<string> = new Set(['WALK_IN_ACCESS_DENIED'])

/** What a refusal names in `errors`, [{ field, messages }]: the ids it is about, or the fields that are missing or wrong. */
function namedIn(details: unknown, fields: boolean): string[] {
  if (!Array.isArray(details)) return []
  if (fields) return details.map(entry => (entry as { field?: unknown } | null)?.field).filter((field): field is string => typeof field === 'string')
  return details.flatMap(entry => {
    const messages = (entry as { messages?: unknown } | null)?.messages
    return Array.isArray(messages) ? messages.filter((message): message is string => typeof message === 'string') : []
  })
}

/** A walk-in route's answer as the pages read one: its data, not open here (404), or a refusal in words. */
export async function walkInAnswer<T>(asked: Promise<T>): Promise<CommerceResult<T>> {
  try {
    return { ok: true, data: await asked }
  } catch (caught) {
    if (!isHidApiError(caught)) return commerceRefusal(caught)
    if (Object.hasOwn(WALK_IN_WORDS, caught.code)) {
      return { ok: false, error: WALK_IN_WORDS[caught.code]!, code: caught.code, status: caught.status, named: namedIn(caught.details, caught.code === 'VALIDATION_FAILED') }
    }
    return caught.status === 404 || caught.status === 501 ? { ok: false, notAvailable: true } : commerceRefusal(caught)
  }
}

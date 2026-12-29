import { useCallback, useRef } from 'react'
import { BILLING_WORDS, isLostAnswer, type CommerceResult } from './api'
import { NOT_SWITCHED_ON } from './NotSwitchedOn'

/** Refusals with words of their own that the server gives before it looks at the Idempotency-Key (hid-system 0158, commercial.caller). */
const BEFORE_THE_KEY: ReadonlySet<string> = new Set(['BILLING_NOT_ALLOWED', 'BILLING_SEARCH_TEXT_NOT_ALLOWED', 'BILLING_UNAVAILABLE'])

type Refused = Exclude<CommerceResult<unknown>, { ok: true }>

/**
 * Whether an answer says what became of the request it answers. The server looks for the key first and answers a request it
 * has saved as saved, so its own refusal (its version, its stock, its fields) means that nothing was saved with that key.
 * Any other refusal (too many tries, signed out, not switched on, a gateway's) was given before that, and says nothing.
 */
const settles = (result: CommerceResult<unknown>) => result.ok
  || (!result.notAvailable && !isLostAnswer(result) && result.code !== undefined && Object.hasOwn(BILLING_WORDS, result.code) && !BEFORE_THE_KEY.has(result.code))

/**
 * Whether it is still not known if a request was saved, asked with its key and each answer to it: from an answer that was
 * lost until one settles it. A page says "We don't know yet" for as long, with the last reason under it.
 */
export function useStillUnsure(): (key: string, result: CommerceResult<unknown>) => boolean {
  const lost = useRef(new Set<string>())
  return useCallback((key, result) => {
    if (isLostAnswer(result)) lost.current.add(key)
    else if (settles(result)) lost.current.delete(key)
    return lost.current.has(key)
  }, [])
}

/** Why an answer refused, in words that never say what became of a press before it. */
export const reasonOf = (result: Refused): string => result.notAvailable ? NOT_SWITCHED_ON : result.error

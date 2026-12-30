/*
 * What the staff sign-in says when Cloudflare's security check (Turnstile) gives no token, on the classic page and the
 * blue one. Cloudflare's codes: https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/
 */

const NOT_LOADED = 'The security check could not load. Check your connection, then try again.'
const IF_IT_KEEPS_FAILING = 'If it keeps failing, turn off any VPN or ad blocker, use a private window or another browser, or try another network.'
const NOT_PASSED = `The security check did not pass in this browser. Try again. ${IF_IT_KEEPS_FAILING}`
const CLOCK = 'The security check did not pass in this browser. Check that the date and time on this device are right, then try again. '
  + IF_IT_KEEPS_FAILING
/** Codes for a site key or address that Cloudflare doesn't accept: nothing on the person's device can help. */
const SET_UP_CODES: ReadonlySet<string> = new Set(['110100', '110110', '110200', '400020', '400021', '400070'])
const NOT_SET_UP = 'The security check is not working on this site. Nothing is wrong with your device. Tell Health ID support the code below.'

/** The words, and Cloudflare's code for support ('' when it gave none). */
export interface SignInCheckProblem { readonly words: string; readonly code: string }

/** Cloudflare's script did not load, so there is no code. */
export const SIGN_IN_CHECK_NOT_LOADED: SignInCheckProblem = { words: NOT_LOADED, code: '' }

/** The widget's error-callback. Its code is shown only when it is digits: nothing else Cloudflare sends reaches the page. */
export function signInCheckProblem(given: unknown): SignInCheckProblem {
  const code = /^\d{1,10}$/.exec(String(given ?? ''))?.[0] ?? ''
  if (code === '110600' || code === '200100') return { words: CLOCK, code }
  if (SET_UP_CODES.has(code)) return { words: NOT_SET_UP, code }
  return { words: code.startsWith('200') ? NOT_LOADED : NOT_PASSED, code }
}

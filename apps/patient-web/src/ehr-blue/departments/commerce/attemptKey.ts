import { useRef } from 'react'

/**
 * One Idempotency-Key per request as typed: sending the same request again (after a lost answer, a refusal) reuses it, so
 * nothing is made twice; a changed request gets its own. `next()` starts afresh: a new sale or delivery has its own keys
 * even when it is typed exactly like the one before (two customers each buying one pack of the same drug), so the server
 * makes it rather than answering with the first. In memory only.
 */
export function useAttemptKey() {
  const keys = useRef(new Map<string, string>())
  const keyFor = (signature: string) => {
    const known = keys.current.get(signature)
    if (known) return known
    const key = crypto.randomUUID()
    keys.current.set(signature, key)
    return key
  }
  keyFor.next = () => { keys.current.clear() }
  return keyFor
}

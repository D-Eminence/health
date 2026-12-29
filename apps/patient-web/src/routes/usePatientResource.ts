import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { plainErrorText } from '@hid/http'
import { PatientResourcesContext } from '../resourceCache'

/**
 * A patient read for a page. The last answer for the account signed in is kept in memory (resourceCache.ts), keyed
 * by `key` (the load itself unless given), so a page opened again shows it at once, with no loading state, while it
 * reads again; `loading` is still true until the new answer is in.
 */
export function usePatientResource<T>(load: (signal?: AbortSignal) => Promise<T>, key: unknown = load) {
  const resources = useContext(PatientResourcesContext)
  const account = resources?.account ?? null
  const [data, setData] = useState<T | null>(() => (resources?.cache.read(key, account)?.value as T | undefined) ?? null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  // A reload settles once the load it asked for has, so an action that reloads is
  // finished only when its outcome is on screen.
  const requested = useRef(0)
  const waiting = useRef<Array<{ version: number; settle: () => void }>>([])
  const settle = useCallback((version: number) => {
    const settled = waiting.current.filter(entry => entry.version <= version)
    waiting.current = waiting.current.filter(entry => entry.version > version)
    for (const entry of settled) entry.settle()
  }, [])
  const reading = useRef<{ controller: AbortController; version: number } | null>(null)
  const reload = useCallback(() => new Promise<void>(settle => {
    requested.current += 1
    waiting.current.push({ version: requested.current, settle })
    setVersion(requested.current)
  }), [])

  useEffect(() => {
    const controller = new AbortController()
    reading.current = { controller, version }
    setLoading(true)
    setError(null)
    void load(controller.signal).then(value => {
      if (controller.signal.aborted) return
      setData(value)
      resources?.cache.write(key, account, value)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(plainErrorText(reason, 'We couldn’t load this right now. Check your connection and try again.'))
    }).finally(() => {
      if (controller.signal.aborted) return
      setLoading(false)
      settle(version)
    })
    return () => controller.abort()
  }, [load, version, resources, key, account, settle])

  // What an action's own answer says the resource now is (a save answers the saved row): shown, and kept, at once. A read
  // still on its way was asked before it, and may answer with what was there before: it is left.
  const replace = useCallback((value: T) => {
    const read = reading.current
    if (read && !read.controller.signal.aborted) {
      read.controller.abort()
      setLoading(false)
      settle(read.version)
    }
    setData(value)
    setError(null)
    resources?.cache.write(key, account, value)
  }, [resources, key, account, settle])

  return { data, loading, error, reload, replace }
}

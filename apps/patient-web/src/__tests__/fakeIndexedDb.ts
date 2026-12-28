/**
 * One IndexedDB database with one store, as the kept results' store uses it: a change is one transaction, taken back
 * whole when any part of it fails. `rows` is what is really on the phone; `refuses` says which writes its storage refuses.
 * `closes`: the browser then closes the connection too, as Chromium does on a full phone; `close` does so by itself. Nothing
 * can be begun on a closed connection.
 */
export function fakeIndexedDb(keyPath: string) {
  const rows = new Map<string, unknown>()
  const refuses = { put: () => false, delete: () => false, closes: false }
  let connection = 0
  let opened = 0
  const close = () => { connection += 1 }
  let line = Promise.resolve()

  function transaction() {
    const asked: Array<() => void> = []
    const work: { error: Error | null; oncomplete?: () => void; onerror?: () => void; onabort?: () => void; abort: () => void; objectStore: () => object } = {
      error: null,
      abort: () => { aborted = true },
      objectStore: () => ({
        getAll: () => ask(() => structuredClone([...rows.values()])),
        put: (value: Record<string, string>) => ask(() => { if (refuses.put()) throw new Error('QuotaExceededError'); rows.set(value[keyPath]!, structuredClone(value)) }),
        delete: (key: string) => ask(() => { if (refuses.delete()) throw new Error('UnknownError'); rows.delete(key) }),
      }),
    }
    let aborted = false
    function ask(run: () => unknown) {
      const request: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = {}
      asked.push(() => { request.result = run(); request.onsuccess?.() })
      return request
    }
    line = line.then(async () => {
      await Promise.resolve()
      const before = [...rows]
      try {
        while (asked.length && !aborted) asked.shift()!()
      } catch (caught) { work.error = caught as Error; aborted = true }
      if (!aborted) { work.oncomplete?.(); return }
      rows.clear()
      for (const [key, value] of before) rows.set(key, value)
      if (refuses.closes) close()
      work.onabort?.()
    })
    return work
  }

  const factory = { open: () => {
    const opening: { result?: unknown; onsuccess?: () => void } = {}
    opened += 1
    const on = connection
    const begin = () => {
      if (on !== connection) throw new DOMException('The database connection is closing.', 'InvalidStateError')
      return transaction()
    }
    queueMicrotask(() => { opening.result = { objectStoreNames: { contains: () => true }, close: () => undefined, transaction: begin }; opening.onsuccess?.() })
    return opening
  } } as unknown as IDBFactory
  return { factory, rows, refuses, close, opened: () => opened }
}

/*
 * The IndexedDB plumbing the Outreach queues on this device share (offlineQueue.ts: registrations and health checks;
 * sensitiveQueue.ts: sensitive test results, each in a database of its own).
 */

/** One IndexedDB request as a promise. */
export function request<T>(open: () => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const pending = open()
    pending.onsuccess = () => resolve(pending.result)
    pending.onerror = () => reject(pending.error ?? new Error('IndexedDB request failed'))
  })
}

/** One write, once the browser has really kept it: a full phone may take the request and then refuse the transaction. */
export function kept(transaction: IDBTransaction, write: () => IDBRequest): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB request failed'))
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
    write()
  })
}

/** With `existingOnly`, this browser never kept the database: nothing is in it, which is known. Any other failure says nothing of that. */
export class NeverKept extends Error {}

/**
 * Opens one of the queue's databases at version 1, creating its one store, or throws. With `existingOnly`, throws (NeverKept)
 * where this browser never kept it: opening it then creates nothing. A tab that holds it open lets it go as soon as
 * another tab needs a newer version, so an upgrade is never blocked by an old tab.
 */
export async function openDatabase(factory: IDBFactory, name: string, storeName: string, keyPath: string, existingOnly: boolean): Promise<IDBDatabase> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    let neverKept = false
    const opening = factory.open(name, 1)
    opening.onupgradeneeded = event => {
      // Never kept here: a sweep leaves nothing behind (aborting the upgrade fails the open, and nothing is created).
      if (existingOnly && event.oldVersion === 0) { neverKept = true; opening.transaction?.abort(); return }
      if (!opening.result.objectStoreNames.contains(storeName)) opening.result.createObjectStore(storeName, { keyPath })
    }
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(neverKept ? new NeverKept() : opening.error ?? new Error('IndexedDB could not be opened'))
    opening.onblocked = () => reject(new Error('IndexedDB is blocked'))
  })
  database.onversionchange = () => database.close()
  return database
}

/** Runs `work` in a transaction on the database's one store, as soon as it is begun. */
export type WithinStore = <T>(mode: IDBTransactionMode, work: (transaction: IDBTransaction, store: IDBObjectStore) => Promise<T>) => Promise<T>

/**
 * One of the queues' databases, held for the page's life. The browser may close it at any time (its storage failed, a full
 * phone, a page long in the background), and nothing can be begun on it again: it is then opened once more, so what is kept
 * here can still be read, sent and deleted without a reload. Throws where it can't be opened, now or then.
 */
export async function holdDatabase(factory: IDBFactory, name: string, storeName: string, keyPath: string, existingOnly: boolean): Promise<WithinStore> {
  const open = () => openDatabase(factory, name, storeName, keyPath, existingOnly)
  let database = await open()
  let opening: Promise<IDBDatabase> | null = null
  return async (mode, work) => {
    let transaction: IDBTransaction
    try {
      transaction = database.transaction(storeName, mode)
    } catch {
      // Refused before it began: nothing was read or written.
      opening ??= open().finally(() => { opening = null })
      database = await opening
      transaction = database.transaction(storeName, mode)
    }
    return work(transaction, transaction.objectStore(storeName))
  }
}

/** Kept in memory in place of a database that is there and can't be opened: what that one holds isn't here. */
export interface MayStandIn { readonly standsIn?: true | undefined }

/** The one store a page uses for a queue: `opened` once it was asked for, and set by the tests. */
export interface PageStore<S> { get(): Promise<S>; set(store: S | null): void; opened(): boolean }
/**
 * The browser's database, else one in memory. Where the browser has databases and this one can't be opened (a full phone),
 * the one in memory only stands in for it, so nothing blocks recording, and it is opened again when the store is next asked
 * for: once it opens, what was kept in memory meanwhile moves there, and whoever still holds the one in memory uses it too.
 */
export function pageStore<S extends MayStandIn>(open: () => Promise<S | null>, inMemory: () => S, move: (from: S, to: S) => Promise<unknown>, hasDatabases: () => boolean): PageStore<S> {
  let shared: Promise<S> | null = null
  let standingIn: S | null = null
  const find = async (): Promise<S> => {
    const memory = standingIn
    standingIn = null
    const database = await open().catch(() => null)
    if (database && !memory) return database
    if (database && memory && await move(memory, database).then(() => true, () => false)) return Object.assign(memory, { standsIn: undefined }, database)
    if (!hasDatabases()) return inMemory()
    standingIn = memory ?? { ...inMemory(), standsIn: true }
    return standingIn
  }
  return {
    get: () => (shared = !shared || standingIn ? find() : shared),
    set: store => { shared = store ? Promise.resolve(store) : null; standingIn = null },
    opened: () => shared !== null,
  }
}

/** Whether what `open` finds kept here can't be read just now: never the same as nothing kept. Never throws. */
export async function unreadable(open: () => Promise<(MayStandIn & { list(): Promise<unknown> }) | null>): Promise<boolean> {
  try {
    const store = await open()
    if (store?.standsIn) return true
    await store?.list()
    return false
  } catch {
    return true
  }
}

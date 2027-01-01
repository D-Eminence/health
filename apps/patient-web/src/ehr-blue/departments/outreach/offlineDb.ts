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

/** Thrown with `existingOnly` where this browser never kept the database: there is nothing in it to read. */
export class NeverKept extends Error {}

/**
 * Opens one of the queue's databases at version 1, creating its one store, or throws. With `existingOnly`, throws too
 * (NeverKept) where this browser never kept it: opening it then creates nothing. A tab that holds it open lets it go as soon as
 * another tab needs a newer version, so an upgrade is never blocked by an old tab.
 */
export async function openDatabase(factory: IDBFactory, name: string, storeName: string, keyPath: string, existingOnly: boolean): Promise<IDBDatabase> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = factory.open(name, 1)
    let never = false
    opening.onupgradeneeded = event => {
      // Never kept here: a sweep leaves nothing behind (aborting the upgrade fails the open, and nothing is created).
      if (existingOnly && event.oldVersion === 0) { never = true; opening.transaction?.abort(); return }
      if (!opening.result.objectStoreNames.contains(storeName)) opening.result.createObjectStore(storeName, { keyPath })
    }
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(never ? new NeverKept() : opening.error ?? new Error('IndexedDB could not be opened'))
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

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

/**
 * Opens one of the queue's databases at version 1, creating its one store, or throws. With `existingOnly`, throws too
 * where this browser never kept it: opening it then creates nothing. A tab that holds it open lets it go as soon as
 * another tab needs a newer version, so an upgrade is never blocked by an old tab.
 */
export async function openDatabase(factory: IDBFactory, name: string, storeName: string, keyPath: string, existingOnly: boolean): Promise<IDBDatabase> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = factory.open(name, 1)
    opening.onupgradeneeded = event => {
      // Never kept here: a sweep leaves nothing behind (aborting the upgrade fails the open, and nothing is created).
      if (existingOnly && event.oldVersion === 0) { opening.transaction?.abort(); return }
      if (!opening.result.objectStoreNames.contains(storeName)) opening.result.createObjectStore(storeName, { keyPath })
    }
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(opening.error ?? new Error('IndexedDB could not be opened'))
    opening.onblocked = () => reject(new Error('IndexedDB is blocked'))
  })
  database.onversionchange = () => database.close()
  return database
}

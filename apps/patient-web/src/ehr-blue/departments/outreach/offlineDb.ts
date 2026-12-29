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
export type WithinStore = <T>(mode: IDBTransactionMode, work: (transaction: IDBTransaction, store: Pick<IDBObjectStore, 'getAll' | 'put' | 'delete'>) => Promise<T>) => Promise<T>

/**
 * One of the queues' databases, held for the page's life. The browser may close it at any time (its storage failed, a full
 * phone, a page long in the background), and nothing can be begun on it again: it is then opened once more, so what is kept
 * here can still be read, sent and deleted without a reload. Throws where it can't be opened, now or then.
 */
export async function holdDatabase(factory: IDBFactory, name: string, storeName: string, keyPath: string, existingOnly: boolean): Promise<WithinStore> {
  const open = () => openDatabase(factory, name, storeName, keyPath, existingOnly)
  let database = await open()
  let opening: Promise<IDBDatabase> | null = null
  const within: WithinStore = async (mode, work) => {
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
  return async (mode, work) => {
    if (mode === 'readonly') return within(mode, work)
    // Only a write says whether there is room. Finding nothing to write ends well on a full phone too, as may opening it, and the
    // browser may give that up on one with room.
    let wrote = false
    try {
      const done = await within(mode, (transaction, store) => work(transaction, {
        getAll: () => store.getAll(),
        put: row => { wrote = true; return store.put(row) },
        delete: id => { wrote = true; return store.delete(id) },
      }))
      if (wrote) noteRefused(name, false)
      return done
    } catch (caught) {
      if (wrote) noteRefused(name, true)
      throw caught
    }
  }
}

const refused = new Set<string>()
/**
 * Whether this browser refused the last write to one of the databases: the phone has no room for it. Nothing is lost (a
 * write is kept whole or not at all), but what waits there goes on waiting until a write is taken again. Only ever said.
 */
export const writeRefusedNow = () => refused.size > 0
function noteRefused(name: string, on: boolean): void {
  if (refused.has(name) === on) return
  if (on) refused.add(name)
  else refused.delete(name)
  for (const tell of told) tell()
}

/** What is kept to be sent, each in a database of its own. */
export type KeptQueue = 'registrations' | 'checks' | 'results'
let standIns: readonly KeptQueue[] = []
const told = new Set<() => void>()
/**
 * Those this page keeps in its own memory, until it is opened again, because this browser's database for them couldn't be
 * opened (a full phone): what that one holds isn't here. Only ever said (phoneRoom.tsx): what is kept, read and sent, and
 * where, never depends on it.
 */
export const standInsNow = () => standIns
export function noteStandIn(queue: KeptQueue, on: boolean): void {
  if (standIns.includes(queue) === on) return
  standIns = on ? [...standIns, queue] : standIns.filter(other => other !== queue)
  for (const tell of told) tell()
}
export function onStandIn(tell: () => void): () => void {
  told.add(tell)
  return () => { told.delete(tell) }
}

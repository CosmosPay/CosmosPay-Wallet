/**
 * The small IndexedDB store the kept records live in — the one browser store that can hold a
 * `CryptoKey`, which is what lets a record be sealed under a key the page can use and never
 * export. Shared by the kept session (`lib/sessionKeep.ts`) and the kept first run
 * (`lib/onboardingKeep.ts`), each in a database of its own.
 */

/** Where a record and its wrapping key live: IndexedDB in the app, anything in a test. */
export interface KeepBackend {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

const STORE = 'keep';

/** One object store in database `dbName`, opened per operation and closed after it. */
export function indexedDbBackend(dbName: string): KeepBackend {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const run = async (mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<unknown> => {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = op(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    put: async (key, value) => void (await run('readwrite', (s) => s.put(value, key))),
    del: async (key) => void (await run('readwrite', (s) => s.delete(key))),
  };
}

/**
 * One operation at a time, in call order: a drop right after a keep must remove what the keep
 * wrote, not race it and lose.
 */
export function serialQueue(): <T>(op: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(op: () => Promise<T>): Promise<T> => {
    const next = queue.then(op, op);
    queue = next.catch(() => undefined);
    return next;
  };
}

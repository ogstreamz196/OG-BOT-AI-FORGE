/**
 * Where chats live on this device: IndexedDB, or memory when the browser has none (private mode, tests).
 * Files are kept once, under the SHA-256 of their contents.
 */
type Store = "heads" | "files" | "meta";
let opening: Promise<IDBDatabase | null> | null = null;
const mem: Record<Store, Map<string, unknown>> = { heads: new Map(), files: new Map(), meta: new Map() };

function open(): Promise<IDBDatabase | null> {
  return (opening ??= new Promise((done) => {
    try {
      const r = indexedDB.open("og-chats", 1);
      r.onupgradeneeded = () => (["heads", "files", "meta"] as const).forEach((s) => r.result.createObjectStore(s));
      r.onsuccess = () => {
        r.result.onclose = () => (opening = null);
        r.result.onversionchange = () => (r.result.close(), (opening = null));
        done(r.result);
      };
      r.onerror = () => done(null);
      r.onblocked = () => done(null);
    } catch {
      done(null);
    }
  }));
}

async function run<T>(store: Store, mode: IDBTransactionMode, job: (s: IDBObjectStore) => IDBRequest<T>, fallback: () => T): Promise<T> {
  const db = await open();
  if (!db) return fallback();
  return new Promise<T>((ok, bad) => {
    const t = db.transaction(store, mode);
    const r = job(t.objectStore(store));
    t.oncomplete = () => ok(r.result);
    t.onabort = t.onerror = () => bad(t.error ?? r.error ?? new Error("This browser couldn't save it."));
  });
}

export const chatDb = {
  get: <T>(s: Store, k: string) => run<T | undefined>(s, "readonly", (o) => o.get(k), () => mem[s].get(k) as T | undefined),
  all: <T>(s: Store) => run<T[]>(s, "readonly", (o) => o.getAll(), () => [...mem[s].values()] as T[]),
  keys: (s: Store) => run<string[]>(s, "readonly", (o) => o.getAllKeys() as IDBRequest<string[]>, () => [...mem[s].keys()]),
  put: (s: Store, k: string, v: unknown) => run<unknown>(s, "readwrite", (o) => o.put(v, k) as IDBRequest<unknown>, () => mem[s].set(k, v)).then(() => {}),
  del: (s: Store, k: string) => run<unknown>(s, "readwrite", (o) => o.delete(k) as IDBRequest<unknown>, () => mem[s].delete(k)).then(() => {}),
  /** Test helper. */
  _wipe: () => Object.values(mem).forEach((m) => m.clear()),
};

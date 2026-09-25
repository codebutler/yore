// Shared IndexedDB handle for the net-web subsystem. One DB (`yore-netweb`)
// with three stores: `config` (your web-server settings — see config.js),
// `kv` (the sandboxed page-script storage — see storage.js), and
// `kv-versions` (prior values captured on overwrite/delete — see
// storage.js). All stores are created in a single onupgradeneeded so any
// module can open the DB first without racing the others into a
// missing-store error.
//
// Independent of the net-fs DB (`yore-netfs`); only the machine identity
// (hostname + pubkey) is shared, via sdk/system/neighbors/identity.js.

const DB_NAME = "yore-netweb";
const DB_VERSION = 2; // v2: kv-versions store
const STORES = ["config", "kv", "kv-versions"];

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IDB open failed"));
  });
  return dbPromise;
}

export async function idbGet(store: string, key: string) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const r = db.transaction(store, "readonly").objectStore(store).get(key);
    r.onsuccess = () => resolve(r.result === undefined ? null : r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function idbPut(store: string, key: string, value: unknown) {
  const db = await openDB();
  return new Promise<void>((resolve, reject) => {
    const t = db.transaction(store, "readwrite");
    t.objectStore(store).put(value, key);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

// All [key, value] pairs in a store, via cursor (we need the keys, not
// just getAll's values).
export async function idbEntries(store: string) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const out: unknown[] = [];
    const r = db.transaction(store, "readonly").objectStore(store).openCursor();
    r.onsuccess = () => {
      const cur = r.result;
      if (!cur) {
        resolve(out);
        return;
      }
      out.push([cur.key, cur.value]);
      cur.continue();
    };
    r.onerror = () => reject(r.error);
  });
}

export async function idbDelete(store: string, key: string) {
  const db = await openDB();
  return new Promise<void>((resolve, reject) => {
    const t = db.transaction(store, "readwrite");
    t.objectStore(store).delete(key);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function idbClear(store: string) {
  const db = await openDB();
  return new Promise<void>((resolve, reject) => {
    const t = db.transaction(store, "readwrite");
    t.objectStore(store).clear();
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

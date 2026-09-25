// Minimal IDB wrapper for Wire's partial-download state. One database
// (`wire`), one object store (`wire_partials`), keyed by `reqId`. Each
// row stores enough state to resume an interrupted download from its
// current byte offset: peer pubkey, source path, expected hash, file
// size, the bytes received so far (as a Blob), and the natural file
// name + intended save path.

const DB_NAME = "wire";
const DB_VERSION = 1;
const STORE = "wire_partials";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "reqId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return openDb().then((db) => db.transaction(STORE, mode).objectStore(STORE));
}

export interface WirePartialRecord {
  reqId: string;
  peerPubkey: string;
  peerScreenName: string;
  sourcePath: string;
  name: string;
  hash: string;
  expectedSize: number;
  receivedBytes: number;
  blob: Blob;
  updatedAt: number;
}

export async function put(record: WirePartialRecord): Promise<void> {
  const store = await tx("readwrite");
  return new Promise((resolve, reject) => {
    const r = store.put(record);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}

export async function get(reqId: string): Promise<WirePartialRecord | null> {
  const store = await tx("readonly");
  return new Promise((resolve, reject) => {
    const r = store.get(reqId);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => reject(r.error);
  });
}

export async function remove(reqId: string): Promise<void> {
  const store = await tx("readwrite");
  return new Promise((resolve, reject) => {
    const r = store.delete(reqId);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}

export async function all(): Promise<WirePartialRecord[]> {
  const store = await tx("readonly");
  return new Promise((resolve, reject) => {
    const r = store.getAll();
    r.onsuccess = () => resolve(r.result || []);
    r.onerror = () => reject(r.error);
  });
}

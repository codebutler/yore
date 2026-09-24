// Mode-isolated IndexedDB backing for Linux's large compressed disk chunks.
//
// The general-purpose /Home VFS intentionally remains a single database, but
// putting two installed Linux systems plus later reseeds into that database can
// drive Chromium's IndexedDB Blob backend into QuotaExceededError even while
// the origin-level storage estimate reports ample space. Each Linux memory mode
// therefore owns a disposable database. Tiny commit manifests remain in /Home;
// Reset Linux deletes these databases atomically without touching user files.

import type { LinuxMode } from "./mode.ts";

const DB_VERSION = 1;
const STORE = "chunks";
const connections = new Map<LinuxMode, Promise<IDBDatabase>>();

function dbName(mode: LinuxMode): string {
  return `yore-linux-disk-${mode}`;
}

function openDatabase(mode: LinuxMode): Promise<IDBDatabase> {
  const existing = connections.get(mode);
  if (existing) return existing;

  let pending: Promise<IDBDatabase>;
  pending = new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName(mode), DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        if (connections.get(mode) === pending) connections.delete(mode);
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error("Linux disk database open failed"));
  });
  connections.set(mode, pending);
  void pending.catch(() => {
    if (connections.get(mode) === pending) connections.delete(mode);
  });
  return pending;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("Linux disk database request failed"));
  });
}

async function transaction<T>(
  mode: LinuxMode,
  access: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase(mode);
  const tx = db.transaction(STORE, access);
  const complete = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Linux disk database transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("Linux disk database transaction aborted"));
  });
  const [result] = await Promise.all([requestResult(operation(tx.objectStore(STORE))), complete]);
  return result;
}

/** @wren-hidden the Linux app's disk store */
export async function writeLinuxDiskChunk(
  mode: LinuxMode,
  path: string,
  blob: Blob,
): Promise<void> {
  await transaction(mode, "readwrite", (store) => store.put(blob, path));
}

/** Commit a bounded group of disk chunks in one transaction. The caller keeps
 * batches small; this avoids one IndexedDB transaction round-trip per 4 MiB
 * journal chunk without retaining an entire state disk in Blob form. */
/** @wren-hidden the Linux app's disk store */
export async function writeLinuxDiskChunks(
  mode: LinuxMode,
  chunks: Array<{ path: string; blob: Blob }>,
): Promise<void> {
  if (!chunks.length) return;
  const db = await openDatabase(mode);
  const tx = db.transaction(STORE, "readwrite");
  const complete = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Linux disk database transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("Linux disk database transaction aborted"));
  });
  const store = tx.objectStore(STORE);
  await Promise.all([
    ...chunks.map(({ path, blob }) => requestResult(store.put(blob, path))),
    complete,
  ]);
}

/** @wren-hidden the Linux app's disk store */
export async function readLinuxDiskChunk(mode: LinuxMode, path: string): Promise<Blob | undefined> {
  return transaction<Blob | undefined>(mode, "readonly", (store) => store.get(path));
}

/** Delete one mode's complete disk store so Chromium drops its Blob backend. */
/** @wren-hidden the Linux app's disk store */
export async function deleteLinuxDiskChunks(mode: LinuxMode): Promise<void> {
  const current = connections.get(mode);
  connections.delete(mode);
  if (current) (await current).close();

  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(dbName(mode));
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error || new Error(`Linux ${mode} disk database delete failed`));
    request.onblocked = () =>
      reject(new Error(`Linux ${mode} disk database is open in another tab`));
  });
}

// Mode-isolated IndexedDB backing for Linux's large compressed disk chunks.
//
// The general-purpose /Home VFS intentionally remains a single database, but
// putting two installed Linux systems plus later reseeds into that database can
// drive Chromium's IndexedDB Blob backend into QuotaExceededError even while
// the origin-level storage estimate reports ample space. Each Linux memory mode
// therefore owns a disposable database. Tiny commit manifests remain in /Home;
// Reset Linux deletes these databases atomically without touching user files.
//
// VFS persistence: the VFS owns this storage and knows nothing of the Linux
// host, so a mode is the store's name ("mmu", "nommu") and the host's
// NixWasmMode union passes straight in. The database name must not change: it
// holds users' installed disks.

import { diskJournalHost } from "../../../platform/disk-journal-host.ts";

const DB_VERSION = 1;
const STORE = "chunks";
const connections = new Map<string, Promise<IDBDatabase>>();
let retired = false;

/** The host's own store when it bound one; otherwise this IndexedDB one,
 *  which a host without IndexedDB cannot use. */
function hostStore() {
  const host = diskJournalHost();
  if (!host && typeof indexedDB === "undefined")
    throw new Error("Linux disk storage is not available on this host (no disk journal store)");
  return host;
}

export async function closeDiskJournalDatabases(): Promise<void> {
  const host = diskJournalHost();
  if (host) return host.close();
  retired = true;
  const pending = [...connections.values()];
  connections.clear();
  const results = await Promise.allSettled(
    pending.map(async (db) => {
      (await db).close();
    }),
  );
  const failures: unknown[] = [];
  for (const result of results) {
    if (result.status === "rejected") failures.push(result.reason);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Disk journal cleanup failed");
}

function dbName(mode: string): string {
  return `yore-linux-disk-${mode}`;
}

function openDatabase(mode: string): Promise<IDBDatabase> {
  if (retired) return Promise.reject(new Error("Disk journal session has ended"));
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
    request.onerror = () => {
      reject(request.error || new Error("Linux disk database open failed"));
    };
  });
  connections.set(mode, pending);
  void pending.catch(() => {
    if (connections.get(mode) === pending) connections.delete(mode);
  });
  return pending;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error || new Error("Linux disk database request failed"));
    };
  });
}

async function transaction<T>(
  mode: string,
  access: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDatabase(mode);
  const tx = db.transaction(STORE, access);
  const complete = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error || new Error("Linux disk database transaction failed"));
    };
    tx.onabort = () => {
      reject(tx.error || new Error("Linux disk database transaction aborted"));
    };
  });
  const [result] = await Promise.all([requestResult(operation(tx.objectStore(STORE))), complete]);
  return result;
}

export async function writeLinuxDiskChunk(mode: string, path: string, blob: Blob): Promise<void> {
  const host = hostStore();
  if (host) return host.write(mode, [{ path, blob }]);
  await transaction(mode, "readwrite", (store) => store.put(blob, path));
}

/** Commit a bounded group of disk chunks in one transaction. The caller keeps
 * batches small; this avoids one IndexedDB transaction round-trip per 4 MiB
 * journal chunk without retaining an entire state disk in Blob form. */
export async function writeLinuxDiskChunks(
  mode: string,
  chunks: Array<{ path: string; blob: Blob }>,
): Promise<void> {
  if (!chunks.length) return;
  const host = hostStore();
  if (host) return host.write(mode, chunks);
  const db = await openDatabase(mode);
  const tx = db.transaction(STORE, "readwrite");
  const complete = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error || new Error("Linux disk database transaction failed"));
    };
    tx.onabort = () => {
      reject(tx.error || new Error("Linux disk database transaction aborted"));
    };
  });
  const store = tx.objectStore(STORE);
  await Promise.all([
    ...chunks.map(({ path, blob }) => requestResult(store.put(blob, path))),
    complete,
  ]);
}

export async function readLinuxDiskChunk(mode: string, path: string): Promise<Blob | undefined> {
  const host = hostStore();
  if (host) return host.read(mode, path);
  const value: unknown = await transaction<unknown>(mode, "readonly", (store) => store.get(path));
  return value instanceof Blob ? value : undefined;
}

/** Delete one mode's complete disk store so Chromium drops its Blob backend. */
export async function deleteLinuxDiskChunks(mode: string): Promise<void> {
  const host = hostStore();
  if (host) return host.delete(mode);
  const current = connections.get(mode);
  connections.delete(mode);
  if (current) (await current).close();

  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(dbName(mode));
    request.onsuccess = () => {
      resolve();
    };
    request.onerror = () => {
      reject(request.error || new Error(`Linux ${mode} disk database delete failed`));
    };
    request.onblocked = () => {
      reject(new Error(`Linux ${mode} disk database is open in another tab`));
    };
  });
}

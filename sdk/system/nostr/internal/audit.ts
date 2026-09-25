// sdk/system/nostr/internal/audit.ts — local audit log of Blossom (and future) media uploads.
// IndexedDB-backed in the browser; in-memory Map under bun test (no IDB).
// Settings → Nostr lists these rows and can request per-server DELETE;
// (Settings → YoreNet panel). Chirp/other apps only append via recordUpload()
// after a successful PUT.

const DB_NAME = "yore-nostr";
const DB_VERSION = 1;
const STORE = "uploads";

export interface UploadAuditRow {
  /** Stable row id (uuid). */
  id: string;
  sha256: string;
  url: string;
  /** Blossom server origin, e.g. https://cdn.example.com */
  server: string;
  mime: string;
  size: number;
  uploadedAt: number;
  /** App id that performed the upload (chirp, settings-yorenet, …). */
  sourceApp: string;
  /** Set when a delete was requested successfully on this server. */
  deletedAt?: number;
}

const memory = new Map<string, UploadAuditRow>();
const useMemory = typeof indexedDB === "undefined";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("uploadedAt", "uploadedAt");
        store.createIndex("sha256", "sha256");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("yore-nostr open failed"));
  });
  return dbPromise;
}

function reqP<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sortNewest(rows: UploadAuditRow[]): UploadAuditRow[] {
  return rows.sort((a, b) => b.uploadedAt - a.uploadedAt);
}

/** Append a successful upload. Returns the stored row. */
export async function recordUpload(
  input: Omit<UploadAuditRow, "id" | "deletedAt">,
): Promise<UploadAuditRow> {
  const row: UploadAuditRow = { ...input, id: newId() };
  if (useMemory) {
    memory.set(row.id, row);
    return row;
  }
  const db = await openDb();
  await reqP(db.transaction(STORE, "readwrite").objectStore(STORE).put(row));
  return row;
}

/** Newest first. Includes deleted rows unless `includeDeleted` is false. */
export async function listUploads(opts?: { includeDeleted?: boolean }): Promise<UploadAuditRow[]> {
  const includeDeleted = opts?.includeDeleted !== false;
  let rows: UploadAuditRow[];
  if (useMemory) {
    rows = [...memory.values()];
  } else {
    const db = await openDb();
    const all = await reqP(db.transaction(STORE).objectStore(STORE).getAll());
    rows = (all || []) as UploadAuditRow[];
  }
  const filtered = includeDeleted ? rows : rows.filter((r) => !r.deletedAt);
  return sortNewest(filtered);
}

export async function getUpload(id: string): Promise<UploadAuditRow | null> {
  if (useMemory) return memory.get(id) || null;
  const db = await openDb();
  const row = await reqP(db.transaction(STORE).objectStore(STORE).get(id));
  return (row as UploadAuditRow | undefined) || null;
}

/** Mark a row deleted after a successful Blossom DELETE (keeps history). */
export async function markUploadDeleted(id: string, deletedAt = Date.now()): Promise<void> {
  if (useMemory) {
    const row = memory.get(id);
    if (!row) return;
    memory.set(id, { ...row, deletedAt });
    return;
  }
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  const row = (await reqP(store.get(id))) as UploadAuditRow | undefined;
  if (!row) return;
  row.deletedAt = deletedAt;
  await reqP(store.put(row));
}

/** Hard-remove the audit row (does not call Blossom). */
export async function removeUploadRow(id: string): Promise<void> {
  if (useMemory) {
    memory.delete(id);
    return;
  }
  const db = await openDb();
  await reqP(db.transaction(STORE, "readwrite").objectStore(STORE).delete(id));
}

/** Test helper — clear memory / drop the DB. */
export async function _resetAuditDbForTests(): Promise<void> {
  memory.clear();
  if (useMemory) return;
  if (dbPromise) {
    try {
      const db = await dbPromise;
      db.close();
    } catch {
      /* ignore */
    }
    dbPromise = null;
  }
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

// IndexedDB storage adapter for the shared createUserFs inode/history engine.
// The browser composition mounts its userFS result as the writable
// subtree of the global VFS (/Home today). The vfs/index.js dispatcher
// peels off the mount prefix and calls these methods with sub-paths.
//
// ── Identity model: inodes ────────────────────────────────────────
// Every record has a stable string `id` (UUID, assigned on first
// write). Records are keyed by id; the sub-path is *derived* from a
// walk up the parent chain. Renames mutate `name` and `parentId` on
// the same id, so anyone holding the id keeps working when their file
// gets moved or renamed.
//
// IDB schema (version 5):
//   db:           'yore-vfs'
//   objectStore:  'files', keyPath: 'id'
//   indexes:
//     byParent      → parentId            (all children of a folder)
//     byParentName  → [parentId, name]    (sub-path resolution)
//   objectStore:  'versions', keyPath: 'vid' (autoIncrement)
//   indexes:
//     byRecord      → recordId            (all versions of a record)
//   objectStore:  'sessions', keyPath: 'sid'        (v4)
//   indexes:
//     byRecord      → recordId            (all sessions on a record)
//   objectStore:  'versionState', keyPath: 'recordId' (v4 — burst bookkeeping)
//   objectStore:  'chunks', keyPath: 'hash'          (v5 — version content)
//   objectStore:  'packQueue', keyPath: 'vid'        (v5 — versions to pack)
//   objectStore:  'pendingPayload', keyPath: 'vid'   (v5 — an unpacked version's bytes)
//
// ── Version history (issue #59) ──────────────────────────────────
// A content-changing overwrite of an existing record (write / writeById /
// patchById — patch routes through write) MAY snapshot the *prior* record
// into `versions` before the put, in the same tx:
//   { vid, recordId, ts, size, snapshot, session, reason, label }
// ts is the prior record's modifiedAt (when that content was authored),
// size its payload byte count, snapshot the full prior record (Blobs
// structured-clone into IDB), session the session whose write produced
// it. Whether it does is the burst policy (versions-policy.ts): a burst of
// writes by one session keeps only its pre-burst state. Explicit moments
// always keep one — a session opening/closing, a rename/move, a restore,
// checkpoint(). The capture engine is version-ledger.ts, run here over an
// IDB-backed store. New records create no version; metadata writes (icon,
// x/y) don't either — see contentChanged(). Records opt out with
// `versioning: false`. Deleting a record (remove / clobbering
// move/rename) purges its versions and sessions; Trash is a plain move,
// so a trashed record's history rides along for free.
//
// Version content is content-addressed (v5, version-pack.ts): the write
// transaction stores the prior record as a full clone and queues it; a
// background packer chunks its payload (held meanwhile in
// `pendingPayload`, so version rows stay small to list and prune) (FastCDC + SHA-256 + deflate-raw,
// in the chunk worker), stores each chunk once in `chunks` with a
// reference count, and rewrites the version as chunk lists. Chunks are
// shared across versions and across files; deleting a version releases
// its chunks in the same transaction. Upgrading to v5 queues every
// existing version, so the same packer converts them.
//
// Sessions (`sessions` store) record who worked on a file: one app (one
// window, or one script/source) from open to close, several possibly at
// once. See versions-policy.ts SessionRow.
//
// Record shape:
//   { id, parentId, name, type, modifiedAt, ...payload }
//
// Type-specific payload:
//   folder:  {}
//   alias:   { target: '/Apps/Calc.app', x?, y? }    (x/y for /Desktop/*)
//   note:    { body: string }                        (Notes content)
//   image:   { body: string }                        (data: URL — PNG bytes)
//   music:   { file: 'music/x.mid' }                 (seeded MIDI — fetched), OR
//            { blob: Blob, mime, size, kind:'audio', (OS-dragged mp3/wav/…)
//              title, origName }
//   movie:   { blob: Blob, mime, size, kind:'video', (OS-dragged mp4/webm/…)
//              title, origName }
//   file:    { blob: Blob, mime, size, kind?,        (catch-all for OS drops
//              origName, icon }                       that don't fit a real
//                                                     editor — PDF, .zip, etc.)
//            OR { blobs: Blob[], mime, size, … }     (append-built via
//                                                     vfs.openWrite — each
//                                                     write adds one part;
//                                                     readBlob coalesces)
//
// ── Named alternate streams (`forks`) ────────────────────────────
// Any record may additionally carry `forks: { <name>: Blob }` — named
// byte streams alongside the main payload (NTFS-ADS-shaped; the classic
// Mac resource fork lives at forks.rsrc, written by the classic-mac VFS
// plugin). The bag is generic: user-fs stores it like any other field,
// versions-policy counts it as content (a fork write must install a NEW
// forks object — identity compare), and vfs.readFork(path, name) is the
// read seam. VFS plugins (sdk/system/files/internal/plugins.ts) own the semantics.
//
// Apps don't reach into these fields directly — vfs.readBlob() /
// vfs.readURL() / vfs.readFork() abstract over the backing.
//
// EROFS is the dispatcher's concern — userFS itself is fully read/write.
//
// ── Migration v1 → v2 ───────────────────────────────────────────
// onupgradeneeded reads every v1 record (keyed by path, with `parent`
// field), tears down the old store, recreates it with id as keyPath,
// and re-inserts each record with a freshly-assigned UUID. parentId
// is resolved from a path→id map built in depth order. The root inode
// (id: ROOT_ID, parentId: null, name: '') is always inserted first.

import { promiseFrom } from "../../../std/promise.ts";
import type { RecordVersionState, SessionRow } from "./versions-policy.ts";
import { pruneRecord, type LedgerStore } from "./version-ledger.ts";
import {
  commitPack,
  flatParts,
  releaseChunks,
  shouldPack,
  sourceBytes,
  streamSources,
  stripStreams,
  unpackSnapshot,
  type ChunkRow,
  type PackStore,
  type StreamRef,
} from "./version-pack.ts";
import { decodeChunk } from "./chunk-codec.ts";
import { encodeStreams, disposeChunkWorker } from "./chunk-client.ts";
import { homeDatabaseError } from "./home-database.ts";
import { readLocalStorage } from "../../../platform/storage.ts";

export type {
  UserRecord,
  VersionRow,
  VersionListRow,
  SessionInfo,
  SessionParticipant,
  WriteCtx,
} from "./file-records.ts";
import type { UserRecord, VersionRow } from "./file-records.ts";
import { createUserFs } from "./user-fs-core.ts";
import { inventoryUserFs } from "./user-fs-inventory.ts";
import {
  UserFsTransactionInactiveError,
  type UserFsStorage,
  type UserFsWriteTransaction,
} from "./user-fs-contract.ts";

// v1 (pre-inode) record shape, seen only inside the upgrade migration.
type V1Record = {
  path?: string;
  parent?: string;
  name?: string;
  type?: string;
  modifiedAt?: number;
  [key: string]: unknown;
};

const DB_NAME = "yore-vfs";
const DB_VERSION = 5;
const STORE = "files";
const INDEX_PARENT = "byParent";
const INDEX_PARENT_NAME = "byParentName";
const VERSIONS = "versions";
const INDEX_BY_RECORD = "byRecord";
const SESSIONS = "sessions";
const STATE = "versionState";
const CHUNKS = "chunks";
const PACK_QUEUE = "packQueue";
const PENDING = "pendingPayload";
const ALL_STORES = [STORE, VERSIONS, SESSIONS, STATE, CHUNKS, PACK_QUEUE, PENDING];

// This page's id: its explicit sessions carry it, and it holds a Web Lock
// named after it for its lifetime, so a later boot can tell a session whose
// tab is gone (crashed, reloaded without closing) from one still open in
// another tab.
const TAB_ID = newId();
const TAB_LOCK_PREFIX = "yore.files.tab.";

// `localStorage["yore.files.versionsDebug"]="1"` traces every capture
// decision, session open/close and sweep as `[vfs-versions]`.
function dbg(...args: unknown[]) {
  if (readLocalStorage("yore.files.versionsDebug") === "1") console.log("[vfs-versions]", ...args);
}

// Well-known root id for the userFS mount. Records whose parentId is
// ROOT_ID live at the top of the writable subtree (sub-path '/<name>').
export const ROOT_ID = "__root__";

function newId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback — fine for our scale.
  return "r-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

let dbPromise: Promise<IDBDatabase> | null = null;

let closing = false;
let closed = false;
let disposal: Promise<void> | null = null;
/** The owning dispatcher has drained app operations before retiring storage. */
export function closeUserFileSystem(): Promise<void> {
  if (disposal) return disposal;
  closing = true;
  if (packTimer) clearTimeout(packTimer);
  packTimer = null;
  disposal = (async () => {
    const failures: unknown[] = [];
    try {
      await packing;
    } catch (error) {
      failures.push(error);
    }
    closed = true;
    // Retain asynchronous cleanup results in this heterogeneous list.
    const stops: readonly (() => void | Promise<void>)[] = [
      disposeChunkWorker,
      async () => {
        // One that did not open has nothing to close, and its error is told already.
        (await dbPromise?.catch(() => null))?.close();
      },
      async () => {
        releaseTabLock?.();
        await tabLockTask;
      },
    ];
    for (const stop of stops) {
      try {
        await stop();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "IndexedDB filesystem cleanup failed");
  })();
  return disposal;
}

function openDB() {
  if (closed) throw new Error("IndexedDB user filesystem is disposed");
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      upgradeFn(e);
    };
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(homeDatabaseError(req.error));
    };
  });
  return dbPromise;
}

function upgradeFn(e: IDBVersionChangeEvent) {
  const req = e.target as IDBOpenDBRequest;
  const db = req.result;
  const upgradeTx = req.transaction;
  if (!upgradeTx) throw new Error("IndexedDB upgrade has no transaction");

  // The v1→v2 keyPath migration only applies when coming from v1 — a v2
  // store also `contains(STORE)`, but its records carry no `path` field,
  // so re-running the migrator on them would drop everything.
  if (e.oldVersion < 2) {
    if (db.objectStoreNames.contains(STORE)) {
      // v1 store exists with path as keyPath. Read everything first, then
      // tear down + recreate. The chained .onsuccess handlers all run
      // within the same upgrade tx so they complete atomically.
      // upgradeTx is always non-null inside onupgradeneeded.
      const oldStore = upgradeTx.objectStore(STORE);
      const getAll = oldStore.getAll();
      getAll.onsuccess = () => {
        const oldRecords = getAll.result as V1Record[];
        db.deleteObjectStore(STORE);
        const next = createV2Store(db);
        migrateRecordsInto(next, oldRecords);
      };
    } else {
      // Fresh DB — create the v2 store + seed the root inode.
      const next = createV2Store(db);
      next.add({
        id: ROOT_ID,
        parentId: null,
        name: "",
        type: "folder",
        modifiedAt: Date.now(),
      });
    }
  }

  // v3: version-history store (fresh DBs get it too).
  if (!db.objectStoreNames.contains(VERSIONS)) {
    const versions = db.createObjectStore(VERSIONS, { keyPath: "vid", autoIncrement: true });
    versions.createIndex(INDEX_BY_RECORD, "recordId", { unique: false });
  }
  // v4: sessions + per-record burst state. Existing versions keep their
  // rows; they simply carry no session/reason/label.
  if (!db.objectStoreNames.contains(SESSIONS)) {
    const sessions = db.createObjectStore(SESSIONS, { keyPath: "sid" });
    sessions.createIndex(INDEX_BY_RECORD, "recordId", { unique: false });
  }
  if (!db.objectStoreNames.contains(STATE)) {
    db.createObjectStore(STATE, { keyPath: "recordId" });
  }
  // v5: content-addressed version storage. Every existing version (a full
  // clone of the record) is queued; the packer converts it to chunk lists
  // after boot. Its bytes stay readable in the meantime — nothing is
  // dropped.
  if (!db.objectStoreNames.contains(CHUNKS)) {
    db.createObjectStore(CHUNKS, { keyPath: "hash" });
  }
  if (!db.objectStoreNames.contains(PENDING)) {
    db.createObjectStore(PENDING, { keyPath: "vid" });
  }
  if (!db.objectStoreNames.contains(PACK_QUEUE)) {
    const queue = db.createObjectStore(PACK_QUEUE, { keyPath: "vid" });
    const keys = upgradeTx.objectStore(VERSIONS).getAllKeys();
    keys.onsuccess = () => {
      for (const vid of keys.result) queue.put({ vid });
    };
  }
}

function createV2Store(db: IDBDatabase) {
  const store = db.createObjectStore(STORE, { keyPath: "id" });
  store.createIndex(INDEX_PARENT, "parentId", { unique: false });
  // [parentId, name] should be functionally unique, but we don't enforce
  // it at the index level — the migration tolerates v1 collisions (last
  // write wins) and conflict-handling in write() lives at the API layer.
  store.createIndex(INDEX_PARENT_NAME, ["parentId", "name"], { unique: false });
  return store;
}

function migrateRecordsInto(store: IDBObjectStore, oldRecords: V1Record[]) {
  // Always seed the root inode first.
  store.add({
    id: ROOT_ID,
    parentId: null,
    name: "",
    type: "folder",
    modifiedAt: Date.now(),
  });
  if (oldRecords.length === 0) return;
  // Map sub-path → assigned id. Build it in depth order so parents are
  // resolved before children. Root is '/'.
  const byPath = new Map<string, string>();
  byPath.set("/", ROOT_ID);
  const records = oldRecords.slice().sort((a, b) => {
    return (a.path || "").split("/").length - (b.path || "").split("/").length;
  });
  for (const r of records) {
    if (!r.path) continue;
    const id = newId();
    byPath.set(r.path, id);
    const parentPath = r.parent || dirname(r.path);
    const parentId = byPath.get(parentPath) || ROOT_ID;
    const next: Record<string, unknown> = {
      id,
      parentId,
      name: r.name || basename(r.path),
      type: r.type || "folder",
      modifiedAt: r.modifiedAt || Date.now(),
    };
    // Preserve every other field verbatim except the dropped denormalizations.
    for (const k of Object.keys(r)) {
      if (k === "path" || k === "parent" || k === "name" || k === "type" || k === "modifiedAt")
        continue;
      next[k] = r[k];
    }
    try {
      store.add(next);
    } catch {
      /* skip on dupe */
    }
  }
}

// Promisified IDB transaction helper. mode = 'readonly' or 'readwrite'.
// Spans both stores so version capture lands atomically with the write
// it snapshots; `fn` gets the files store plus the tx for reaching the
// versions store. IMPORTANT: only await IDB requests inside `fn` — any
// other await yields the event loop and auto-commits the tx.
async function tx<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore, t: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await openDB();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(ALL_STORES, mode);
    const store = databaseStore(t, STORE);
    let result: T;
    Promise.resolve(fn(store, t))
      .then((r) => {
        result = r;
      })
      .catch((error: unknown) => {
        try {
          t.abort();
        } catch {
          /* transaction already retired */
        }
        // Propagate the original acquired failure; wrapping would change error identity.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(error);
      });
    t.oncomplete = () => {
      resolve(result);
    };
    t.onerror = () => {
      // Preserve the native IndexedDB failure, including its nullable error value.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(t.error);
    };
    t.onabort = () => {
      reject(t.error || new Error("IDB tx aborted"));
    };
  });
}

function reqAsync<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      // Preserve the native IndexedDB failure, including its nullable error value.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(req.error);
    };
  });
}

function basename(path: string) {
  if (path === "/" || !path) return "";
  return path.slice(path.lastIndexOf("/") + 1);
}
function dirname(path: string) {
  if (path === "/" || !path) return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}
// ── Version capture / purge (same-tx as the triggering mutation) ────

// A version row as stored: a ledger version, possibly packed. A version
// captured since v5 and not yet packed has `pending: true` and its payload
// in the pendingPayload store; one from before v5 still carries its whole
// snapshot inline until the packer converts it.
// Unlike the generic ledger, this database always snapshots complete UserRecords;
// packing removes byte payloads, but retains all inode metadata.
type StoredVersion = VersionRow & {
  streams?: StreamRef[];
  pending?: boolean;
  [key: string]: unknown;
};
type PendingPayload = { vid: number; payload: Record<string, unknown> };

// IndexedDB's DOM declarations erase every object-store result to any. These
// are this adapter's own persisted schemas (including the v1 migration above),
// not a generic caller-selected assertion about an arbitrary database.
interface DatabaseRows {
  files: UserRecord;
  versions: StoredVersion;
  sessions: SessionRow;
  versionState: RecordVersionState;
  chunks: ChunkRow;
  packQueue: { vid: number };
  pendingPayload: PendingPayload;
}
type TypedIndex<Row> = Omit<IDBIndex, "get" | "getAll"> & {
  get(query: IDBValidKey | IDBKeyRange): IDBRequest<Row | undefined>;
  getAll(query?: IDBValidKey | IDBKeyRange | null, count?: number): IDBRequest<Row[]>;
};
type TypedStore<Row> = Omit<IDBObjectStore, "get" | "getAll" | "index"> & {
  get(query: IDBValidKey | IDBKeyRange): IDBRequest<Row | undefined>;
  getAll(query?: IDBValidKey | IDBKeyRange | null, count?: number): IDBRequest<Row[]>;
  index(name: string): TypedIndex<Row>;
};
function databaseStore<K extends keyof DatabaseRows>(
  transaction: IDBTransaction,
  name: K,
): TypedStore<DatabaseRows[K]> {
  return transaction.objectStore(name) as TypedStore<DatabaseRows[K]>;
}
function webLocks(): LockManager | undefined {
  const host = globalThis as { navigator?: { locks?: LockManager } };
  return host.navigator?.locks;
}

// A version's full snapshot while it waits to be packed.
async function pendingSnapshot(t: IDBTransaction, row: StoredVersion) {
  if (!row.pending) return row.snapshot as Record<string, unknown>;
  const p = await reqAsync<PendingPayload | undefined>(databaseStore(t, PENDING).get(row.vid));
  return { ...row.snapshot, ...p?.payload } as Record<string, unknown>;
}

// The chunk store's side of packing over one transaction.
function packStore(t: IDBTransaction): PackStore {
  const versions = () => databaseStore(t, VERSIONS);
  const chunks = () => databaseStore(t, CHUNKS);
  return {
    getVersion: (vid) => reqAsync(versions().get(vid)),
    putVersion: async (row) => void (await reqAsync(versions().put(row))),
    getChunk: (hash) => reqAsync<ChunkRow | undefined>(chunks().get(hash)),
    putChunk: async (row) => void (await reqAsync(chunks().put(row))),
    deleteChunk: async (hash) => {
      await reqAsync(chunks().delete(hash));
    },
  };
}

// Delete a version row, releasing its chunks and its queue entry — the one
// way a version leaves the store (prune, delete, purge).
async function deleteVersionRow(t: IDBTransaction, vid: number) {
  const row = await reqAsync<StoredVersion | undefined>(databaseStore(t, VERSIONS).get(vid));
  if (!row) return;
  await releaseChunks(packStore(t), row.streams);
  await reqAsync(databaseStore(t, PACK_QUEUE).delete(vid));
  await reqAsync(databaseStore(t, PENDING).delete(vid));
  await reqAsync(databaseStore(t, VERSIONS).delete(vid));
}

// The version ledger's store over one transaction.
function ledger(t: IDBTransaction): LedgerStore {
  const versions = () => databaseStore(t, VERSIONS);
  const sessions = () => databaseStore(t, SESSIONS);
  const state = () => databaseStore(t, STATE);
  return {
    newId,
    getState: (id) => reqAsync<RecordVersionState | undefined>(state().get(id)),
    putState: async (row) => void (await reqAsync(state().put(row))),
    addVersion: async (row) => {
      // A payload worth chunking waits for the packer (after this
      // transaction commits) in its own store.
      if (!shouldPack(row.snapshot)) return (await reqAsync(versions().add(row))) as number;
      const full = row.snapshot as Record<string, unknown>;
      const meta = stripStreams(full);
      const payload: Record<string, unknown> = {};
      for (const k of Object.keys(full)) if (!(k in meta)) payload[k] = full[k];
      const vid = (await reqAsync(
        versions().add({ ...row, snapshot: meta, pending: true }),
      )) as number;
      await reqAsync(databaseStore(t, PENDING).put({ vid, payload }));
      await reqAsync(databaseStore(t, PACK_QUEUE).put({ vid }));
      schedulePack();
      return vid;
    },
    getVersion: (vid) => reqAsync(versions().get(vid)),
    putVersion: async (row) => void (await reqAsync(versions().put(row))),
    deleteVersion: (vid) => deleteVersionRow(t, vid),
    versionMeta: async (id) => {
      const all = await reqAsync<StoredVersion[]>(versions().index(INDEX_BY_RECORD).getAll(id));
      return all.map((v) => ({
        vid: v.vid,
        ts: v.ts,
        size: v.size,
        label: v.label ?? null,
        session: v.session ?? null,
        parts: flatParts(v.streams),
        pending: !!v.pending || (!v.streams && shouldPack(v.snapshot)),
      }));
    },
    getSession: (sid) => reqAsync<SessionRow | undefined>(sessions().get(sid)),
    putSession: async (row) => void (await reqAsync(sessions().put(row))),
    deleteSession: async (sid) => {
      await reqAsync(sessions().delete(sid));
    },
    sessionsOf: (id) => reqAsync<SessionRow[]>(sessions().index(INDEX_BY_RECORD).getAll(id)),
  };
}

// Drop every version, session and burst state of a record — called
// wherever the record itself is deleted (remove/removeById and clobbering
// move/renameById).
async function purgeVersions(t: IDBTransaction, recordId: string) {
  const versions = databaseStore(t, VERSIONS);
  const keys = await reqAsync(versions.index(INDEX_BY_RECORD).getAllKeys(recordId));
  for (const k of keys) await deleteVersionRow(t, k as number);
  const sessions = databaseStore(t, SESSIONS);
  const sids = await reqAsync(sessions.index(INDEX_BY_RECORD).getAllKeys(recordId));
  for (const k of sids) await reqAsync(sessions.delete(k));
  await reqAsync(databaseStore(t, STATE).delete(recordId));
}

// Hold this tab's lock for the page's lifetime (see TAB_ID); resolves once
// it is granted. Browsers without Web Locks report no liveness.
let tabLock: Promise<boolean> | null = null;
let releaseTabLock: (() => void) | null = null;
let tabLockTask: Promise<unknown> | null = null;
function holdTabLock(): Promise<boolean> {
  if (tabLock) return tabLock;
  tabLock = new Promise((resolve) => {
    const locks = webLocks();
    if (!locks) {
      resolve(false);
      return;
    }
    tabLockTask = locks
      .request(TAB_LOCK_PREFIX + TAB_ID, () => {
        resolve(true);
        return new Promise<void>((release) => {
          releaseTabLock = release;
          if (closing) release();
        });
      })
      .catch(() => {
        resolve(false);
      });
  });
  return tabLock;
}

async function aliveTabs(): Promise<Set<string> | null> {
  const locks = webLocks();
  if (!locks || !(await holdTabLock())) return null;
  const q = await locks.query();
  const out = new Set<string>();
  for (const l of q.held ?? []) {
    if (l.name?.startsWith(TAB_LOCK_PREFIX)) out.add(l.name.slice(TAB_LOCK_PREFIX.length));
  }
  return out;
}

// ── The packer ──────────────────────────────────────────────────────
// Runs after write transactions commit (and at boot): one queued version
// at a time — read it (one transaction), chunk its payload in the worker
// (no transaction open), commit the chunk lists (another transaction),
// then prune the record again now that its real cost is known.

// Packing waits for captures to go idle: a pack transaction shares the
// version stores with every write, so packing between two quick saves
// would make the second one wait (measured: 5 MB checkpoints went from
// 121 ms to 245 ms median when packing ran alongside them).
const PACK_IDLE_MS = 1500;
let packTimer: ReturnType<typeof setTimeout> | null = null;
let packing: Promise<void> | null = null;
let lastCaptureAt = 0;

function schedulePack() {
  if (closing || typeof setTimeout !== "function") return;
  lastCaptureAt = Date.now();
  if (packTimer) clearTimeout(packTimer);
  packTimer = setTimeout(() => {
    packTimer = null;
    void packAll();
  }, PACK_IDLE_MS);
}

function packAll(): Promise<void> {
  if (packing) return packing;
  packing = (async () => {
    try {
      const isClosing = () => closing;
      for (; !isClosing(); ) {
        const vids = await tx("readonly", async (_s, t) =>
          reqAsync(databaseStore(t, PACK_QUEUE).getAllKeys()),
        );
        if (!vids.length) break;
        for (const vid of vids) {
          if (isClosing()) return;
          // A capture arrived meanwhile: step aside; its timer resumes us.
          if (packTimer && Date.now() - lastCaptureAt < PACK_IDLE_MS) return;
          await packOne(vid as number);
        }
      }
    } catch (e) {
      console.warn("[vfs-versions] packing stopped:", e);
    } finally {
      packing = null;
    }
  })();
  return packing;
}

async function packOne(vid: number) {
  const started = performance.now();
  const got = await tx("readonly", async (_s, t) => {
    const row = await reqAsync<StoredVersion | undefined>(databaseStore(t, VERSIONS).get(vid));
    return row ? { row, snapshot: await pendingSnapshot(t, row) } : null;
  });
  if (!got || got.row.streams || !shouldPack(got.snapshot)) {
    await tx("readwrite", async (_s, t) => reqAsync(databaseStore(t, PACK_QUEUE).delete(vid)));
    return;
  }
  const { row, snapshot } = got;
  const sources = streamSources(snapshot);
  const buffers = await Promise.all(sources.map(sourceBytes));
  const encoded = await encodeStreams(buffers);
  if (encoded.length !== sources.length)
    throw new Error("Version pack encoder returned an incomplete source list");
  const encodedSources = sources.map((source, i) => {
    const chunks = encoded[i];
    if (!chunks) throw new Error(`Version pack encoder omitted source ${String(i)}`);
    return { source, chunks };
  });
  const encodedAt = performance.now();
  await tx("readwrite", async (_s, t) => {
    const done = await commitPack(packStore(t), vid, encodedSources);
    await reqAsync(databaseStore(t, PACK_QUEUE).delete(vid));
    await reqAsync(databaseStore(t, PENDING).delete(vid));
    if (done) await pruneRecord(ledger(t), row.recordId, Date.now());
  });
  dbg("pack", vid, {
    bytes: row.size,
    chunks: encoded.reduce((n, e) => n + e.length, 0),
    encodeMs: Math.round(encodedAt - started),
    totalMs: Math.round(performance.now() - started),
  });
}

async function readStoredVersion(vid: number): Promise<VersionRow | null> {
  const got = await tx("readonly", async (_store, t) => {
    const stored = await reqAsync<StoredVersion | undefined>(databaseStore(t, VERSIONS).get(vid));
    if (!stored) return null;
    const v = stored.pending ? { ...stored, snapshot: await pendingSnapshot(t, stored) } : stored;
    const chunks = new Map<string, ChunkRow>();
    for (const s of v.streams ?? []) {
      for (const c of s.chunks) {
        if (chunks.has(c.hash)) continue;
        const row = await reqAsync<ChunkRow | undefined>(databaseStore(t, CHUNKS).get(c.hash));
        if (row) chunks.set(c.hash, row);
      }
    }
    return { v, chunks };
  });
  if (!got) return null;
  const { v, chunks } = got;
  if (!v.streams) {
    const { pending: _pending, ...row } = v;
    return row as unknown as VersionRow;
  }
  const snapshot = await unpackSnapshot(v.snapshot, v.streams, async (hash) => {
    const c = chunks.get(hash);
    if (!c) throw new Error("ENOENT: chunk " + hash + " of version " + String(vid));
    return decodeChunk(c.data, c.enc);
  });
  const { streams: _streams, pending: _pending, ...row } = v;
  return { ...row, snapshot } as unknown as VersionRow;
}

function transactionStore(t: IDBTransaction, writable: boolean): UserFsWriteTransaction {
  let active = true;
  t.addEventListener("complete", () => {
    active = false;
  });
  t.addEventListener("abort", () => {
    active = false;
  });
  const check = () => {
    if (!active) throw new UserFsTransactionInactiveError();
  };
  const files = databaseStore(t, STORE);
  const rawLedger = ledger(t);
  const wrappedLedger = Object.fromEntries(
    Object.entries(rawLedger).map(([name, fn]) => [
      name,
      (...args: never[]) => {
        check();
        return (fn as (...args: never[]) => unknown)(...args);
      },
    ]),
  ) as unknown as LedgerStore;
  return {
    ledger: wrappedLedger,
    allRecordHeaders: async () => {
      check();
      return new Promise<Pick<UserRecord, "id" | "parentId" | "name" | "type" | "modifiedAt">[]>(
        (resolve, reject) => {
          const headers: Pick<UserRecord, "id" | "parentId" | "name" | "type" | "modifiedAt">[] =
            [];
          const request = files.openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
              resolve(headers);
              return;
            }
            const { id, parentId, name, type, modifiedAt } = cursor.value as UserRecord;
            headers.push({ id, parentId, name, type, modifiedAt });
            cursor.continue();
          };
          request.onerror = () => {
            // Preserve the native IndexedDB failure, including its nullable error value.
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors
            reject(request.error);
          };
        },
      );
    },
    allVersionIds: async () => {
      check();
      return reqAsync<number[]>(databaseStore(t, VERSIONS).getAllKeys() as IDBRequest<number[]>);
    },
    allVersionStates: async () => {
      check();
      return reqAsync<RecordVersionState[]>(databaseStore(t, STATE).getAll());
    },
    allSessions: async () => {
      check();
      return reqAsync<SessionRow[]>(databaseStore(t, SESSIONS).getAll());
    },
    getRecord: async (id) => {
      check();
      return (await reqAsync<UserRecord | undefined>(files.get(id))) ?? null;
    },
    getChild: async (parent, name) => {
      check();
      return (
        (await reqAsync<UserRecord | undefined>(
          files.index(INDEX_PARENT_NAME).get([parent as string, name]),
        )) ?? null
      );
    },
    listChildren: async (id) => {
      check();
      return reqAsync<UserRecord[]>(files.index(INDEX_PARENT).getAll(id));
    },
    getVersion: async (vid) => {
      check();
      return (await reqAsync<VersionRow | undefined>(databaseStore(t, VERSIONS).get(vid))) ?? null;
    },
    listVersions: async (id) => {
      check();
      return reqAsync<VersionRow[]>(databaseStore(t, VERSIONS).index(INDEX_BY_RECORD).getAll(id));
    },
    versionSizes: async () => {
      check();
      const rows = await reqAsync<StoredVersion[]>(databaseStore(t, VERSIONS).getAll());
      return rows.map(({ vid, recordId, label, streams, size }) => ({
        recordId,
        named: !!label,
        // One still to be packed is whole.
        parts: (streams && flatParts(streams)) ?? [{ hash: `version ${String(vid)}`, bytes: size }],
      }));
    },
    putRecord: async (rec) => {
      check();
      if (!writable) throw new Error("Readonly transaction");
      await reqAsync(files.put(rec));
      return rec;
    },
    deleteRecord: async (id) => {
      check();
      await reqAsync(files.delete(id));
    },
    addVersionSnapshot: (row) => wrappedLedger.addVersion(row),
    deleteVersion: (vid) => wrappedLedger.deleteVersion(vid),
    purgeVersions: (id) => {
      check();
      return purgeVersions(t, id);
    },
  };
}
const storage: UserFsStorage = {
  name: "indexeddb:yore-vfs",
  ownerId: TAB_ID,
  aliveOwners: aliveTabs,
  ready: async () => {
    await openDB();
  },
  prepareInput: (input) => promiseFrom(() => structuredClone(input) as Record<string, unknown>),
  read: (operation) => tx("readonly", async (_store, t) => operation(transactionStore(t, false))),
  write: (operation) => tx("readwrite", async (_store, t) => operation(transactionStore(t, true))),
  readVersion: readStoredVersion,
  dispose: closeUserFileSystem,
};
const inode = createUserFs({ storage });
export const userFS = {
  ...inode,
  async init() {
    await inode.init();
    schedulePack();
  },
  async packVersions() {
    if (packTimer) clearTimeout(packTimer);
    packTimer = null;
    await packing;
    await packAll();
  },

  // What the chunk store holds, for measurement and the Properties view.
  async storageStats(): Promise<{
    versions: number;
    packed: number;
    chunks: number;
    chunkBytes: number;
    rawBytes: number;
  }> {
    return tx("readonly", async (_store, t) => {
      const vs = await reqAsync<StoredVersion[]>(databaseStore(t, VERSIONS).getAll());
      const cs = await reqAsync<ChunkRow[]>(databaseStore(t, CHUNKS).getAll());
      return {
        versions: vs.length,
        packed: vs.filter((v) => v.streams).length,
        chunks: cs.length,
        chunkBytes: cs.reduce((n, c) => n + c.data.byteLength, 0),
        rawBytes: vs.reduce((n, v) => n + (v.size || 0), 0),
      };
    });
  },
};

/** Browser profile export seam. Finish pending version packing, then enumerate
 * the logical records; the caller must keep file mutations idle through the
 * returned version iterator. */
export async function inventoryBrowserUserFs() {
  await userFS.packVersions();
  return inventoryUserFs(storage);
}

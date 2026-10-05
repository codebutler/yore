// userFS — IndexedDB-backed read/write filesystem. Owns the writable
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
//   movie:   { file: 'movies/x' }                    (seeded asciimation), OR
//            { blob: Blob, mime, size, kind:'video', (OS-dragged mp4/webm/…)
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
// read seam. VFS plugins (sdk/system/files/internal/plugins.js) own the semantics.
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

import type {
  CaptureReason,
  RecordVersionState,
  SessionParticipantRow,
  SessionRow,
} from "./versions-policy.ts";
import {
  addParticipants,
  beginSession,
  captureLive,
  endSession,
  labelVersion,
  pruneRecord,
  recordWrite,
  resolveWriteSession,
  sweepSessions,
  type LedgerRecord,
  type LedgerStore,
  type LedgerVersion,
} from "./version-ledger.ts";
import { contentChanged } from "./versions-policy.ts";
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
  type PackableRow,
  type StreamRef,
} from "./version-pack.ts";
import { decodeChunk } from "./chunk-codec.ts";
import { encodeStreams } from "./chunk-client.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import type { FileEntry } from "./entries.ts";

// A stored files-store row: any FileEntry payload plus the invariants
// every persisted record carries (see "Record shape" above).
/**
 * A stored file's record as a version saved it: its fields, id and name included.
 *
 * @wren-name StoredRecord
 */
export type UserRecord = FileEntry & {
  id: string;
  parentId: string | null;
  name: string;
  type: string;
  modifiedAt: number;
};

// Rows of the `versions` store (vid is IDB-assigned autoIncrement).
/**
 * One saved version of a file, with the record as it was.
 *
 * @wren-name FileVersionRecord
 */
export type VersionRow = {
  /** The version's number (Files.restoreVersionById takes it). */
  vid: number;
  /** The id of the file it is a version of. */
  recordId: string;
  /** When it was saved, in milliseconds since 1970. */
  ts: number;
  /** Its size in bytes. */
  size: number;
  /** The file's record as it was. */
  snapshot: UserRecord;
  /** The id of the session whose work it is (null when unknown). */
  session?: string | null;
  /** Why it was kept: "burst", "open", "close", "checkpoint", "rename", "restore". */
  reason?: string;
  /** Its name, when someone named it (named versions are kept for good). */
  label?: string | null;
};

// What listVersionsById returns per version (metadata only — the
// snapshot stays in IDB until readVersionById fetches it).
/**
 * One saved version of a file: its number, when it was saved, and its size.
 *
 * @wren-name FileVersion
 */
export type VersionListRow = {
  /** The version's number (Files.restoreVersionById takes it). */
  vid: number;
  /** When it was saved, in milliseconds since 1970. */
  ts: number;
  /** Its size in bytes. */
  size: number;
  /** The file's type then. */
  type?: string;
  /** The id of the session whose work it is (null when unknown). */
  session?: string | null;
  /** Why it was kept: "burst", "open", "close", "checkpoint", "rename", "restore". */
  reason?: string;
  /** Its name, when someone named it (named versions are kept for good). */
  label?: string | null;
};

/**
 * One app's time with a file, from opening it to closing it.
 *
 * A document window is one; a script or Filer writing the file outside any
 * window gets one per source that ends after a few quiet minutes. Several
 * may overlap on one file.
 *
 * @wren-name FileSessionInfo
 */
export type SessionInfo = {
  /** The session's id (a version's `session` names it). */
  sid: string;
  /** The id of the file. */
  recordId: string;
  /** The app (or script source) that had the file open. */
  app: string;
  /** True when no window opened it: writes from a script, Filer, a neighbor. */
  implicit: boolean;
  /** When it opened, in milliseconds since 1970. */
  startedAt: number;
  /** When it closed (null while it is still open). */
  endedAt: number | null;
  /** How it ended: "close", "quiet" (an implicit session), or "crash" (its tab went away). */
  endReason?: string;
  /** When it last changed the file (null if it never did). */
  lastWriteAt: number | null;
  /** How many times it changed the file. */
  writes: number;
  /** The version holding the file as it was when the session opened (null: none). */
  openVid: number | null;
  /** The version holding the file as it was when the session closed (null: none yet). */
  closeVid: number | null;
  /** Who took part: this user, and anyone who joined a shared session. */
  participants: SessionParticipant[];
};

/** Someone who took part in a session. */
export type SessionParticipant = {
  /** Their screen name. */
  name: string;
  /** Their public key, when known. */
  pubkey?: string | null;
};

// How a write names its session and source (files.ts builds it).
export type WriteCtx = {
  /** The session id the caller named, or found for its window. */
  session?: string | null;
  /** The session for a record id (a window's open sessions). */
  sessionFor?: (recordId: string) => string | undefined;
  /** Who is writing when no session is named: an app id or "script". */
  source?: string;
  /** An explicit moment (restore): always keep the prior state. */
  force?: boolean;
  reason?: CaptureReason;
};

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

/** Terminal browser shutdown: apps have finished their last writes. */
export async function closeUserFileSystem(): Promise<void> {
  if (dbPromise) (await dbPromise).close();
}

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => upgradeFn(e);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IDB open failed"));
  });
  return dbPromise;
}

function upgradeFn(e: IDBVersionChangeEvent) {
  const req = e.target as IDBOpenDBRequest;
  const db = req.result;
  const upgradeTx = req.transaction;

  // The v1→v2 keyPath migration only applies when coming from v1 — a v2
  // store also `contains(STORE)`, but its records carry no `path` field,
  // so re-running the migrator on them would drop everything.
  if (e.oldVersion < 2) {
    if (db.objectStoreNames.contains(STORE)) {
      // v1 store exists with path as keyPath. Read everything first, then
      // tear down + recreate. The chained .onsuccess handlers all run
      // within the same upgrade tx so they complete atomically.
      // upgradeTx is always non-null inside onupgradeneeded.
      const oldStore = upgradeTx!.objectStore(STORE);
      const getAll = oldStore.getAll();
      getAll.onsuccess = () => {
        const oldRecords = getAll.result;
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
    const keys = upgradeTx!.objectStore(VERSIONS).getAllKeys();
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
  if (!oldRecords || oldRecords.length === 0) return;
  // Map sub-path → assigned id. Build it in depth order so parents are
  // resolved before children. Root is '/'.
  const byPath = new Map<string, string>();
  byPath.set("/", ROOT_ID);
  const records = oldRecords.slice().sort((a, b) => {
    return (a.path || "").split("/").length - (b.path || "").split("/").length;
  });
  for (const r of records) {
    if (!r || !r.path) continue;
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
    const store = t.objectStore(STORE);
    let result: T;
    Promise.resolve(fn(store, t))
      .then((r) => {
        result = r;
      })
      .catch(reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("IDB tx aborted"));
  });
}

function reqAsync<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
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
function splitPath(subPath: string) {
  // '/Foo/Bar/Baz' → ['Foo', 'Bar', 'Baz']
  if (!subPath || subPath === "/") return [];
  return subPath.replace(/^\/+/, "").split("/");
}

// ── Internal helpers ─────────────────────────────────────────────────

// Find a record by [parentId, name] using the byParentName index.
// Returns null if no match.
function findChildByName(store: IDBObjectStore, parentId: string | null, name: string) {
  const idx = store.index(INDEX_PARENT_NAME);
  return reqAsync<UserRecord | undefined>(idx.get([parentId as string, name]));
}

// Walk a sub-path down from the root, returning the record at the
// leaf, or null at any miss along the way. Uses one tx for the whole
// walk so it's atomic.
async function resolveSubPath(store: IDBObjectStore, subPath: string) {
  if (!subPath || subPath === "/") {
    return reqAsync<UserRecord | undefined>(store.get(ROOT_ID));
  }
  const segs = splitPath(subPath);
  let cur = await reqAsync<UserRecord | undefined>(store.get(ROOT_ID));
  for (const seg of segs) {
    if (!cur) return null;
    cur = await findChildByName(store, cur.id, seg);
  }
  return cur || null;
}

// Build the sub-path of a record by walking up the parent chain.
// Returns '/' for the root, '/foo/bar' for a depth-2 record.
async function pathOf(
  store: IDBObjectStore,
  record: { id: string; parentId: string | null; name: string } | null | undefined,
) {
  if (!record) return null;
  if (record.id === ROOT_ID) return "/";
  const segs = [record.name];
  let cur: { id: string; parentId: string | null; name: string } | undefined = record;
  while (cur && cur.parentId && cur.parentId !== ROOT_ID) {
    cur = await reqAsync<UserRecord | undefined>(store.get(cur.parentId));
    if (!cur) return null; // orphan
    segs.unshift(cur.name);
  }
  return "/" + segs.join("/");
}

// Return the record with `path` populated (sub-path within this mount).
async function withPath<T extends { id: string; parentId: string | null; name: string }>(
  store: IDBObjectStore,
  record: T | null | undefined,
) {
  if (!record) return null;
  const path = await pathOf(store, record);
  return { ...record, path };
}

// ── Version capture / purge (same-tx as the triggering mutation) ────

// A version row as stored: a ledger version, possibly packed. A version
// captured since v5 and not yet packed has `pending: true` and its payload
// in the pendingPayload store; one from before v5 still carries its whole
// snapshot inline until the packer converts it.
type StoredVersion = LedgerVersion & { streams?: StreamRef[]; pending?: boolean };
type PendingPayload = { vid: number; payload: Record<string, unknown> };

// A version's full snapshot while it waits to be packed.
async function pendingSnapshot(t: IDBTransaction, row: StoredVersion) {
  if (!row.pending) return row.snapshot as Record<string, unknown>;
  const p = await reqAsync<PendingPayload | undefined>(t.objectStore(PENDING).get(row.vid));
  return { ...row.snapshot, ...p?.payload } as Record<string, unknown>;
}

// The chunk store's side of packing over one transaction.
function packStore(t: IDBTransaction): PackStore {
  const versions = () => t.objectStore(VERSIONS);
  const chunks = () => t.objectStore(CHUNKS);
  return {
    getVersion: (vid) => reqAsync<PackableRow | undefined>(versions().get(vid)),
    putVersion: async (row) => void (await reqAsync(versions().put(row))),
    getChunk: (hash) => reqAsync<ChunkRow | undefined>(chunks().get(hash)),
    putChunk: async (row) => void (await reqAsync(chunks().put(row))),
    deleteChunk: async (hash) => void (await reqAsync(chunks().delete(hash))),
  };
}

// Delete a version row, releasing its chunks and its queue entry — the one
// way a version leaves the store (prune, delete, purge).
async function deleteVersionRow(t: IDBTransaction, vid: number) {
  const row = await reqAsync<StoredVersion | undefined>(t.objectStore(VERSIONS).get(vid));
  if (!row) return;
  await releaseChunks(packStore(t), row.streams);
  await reqAsync(t.objectStore(PACK_QUEUE).delete(vid));
  await reqAsync(t.objectStore(PENDING).delete(vid));
  await reqAsync(t.objectStore(VERSIONS).delete(vid));
}

// The version ledger's store over one transaction.
function ledger(t: IDBTransaction): LedgerStore {
  const versions = () => t.objectStore(VERSIONS);
  const sessions = () => t.objectStore(SESSIONS);
  const state = () => t.objectStore(STATE);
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
      await reqAsync(t.objectStore(PENDING).put({ vid, payload }));
      await reqAsync(t.objectStore(PACK_QUEUE).put({ vid }));
      schedulePack();
      return vid;
    },
    getVersion: (vid) => reqAsync<LedgerVersion | undefined>(versions().get(vid)),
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
    deleteSession: async (sid) => void (await reqAsync(sessions().delete(sid))),
    sessionsOf: (id) => reqAsync<SessionRow[]>(sessions().index(INDEX_BY_RECORD).getAll(id)),
  };
}

// Account for an overwrite (or a create) in the version ledger, before the
// put. `prior` is null for a create.
async function accountWrite(
  t: IDBTransaction,
  prior: UserRecord | null | undefined,
  next: FileEntry & { id: string; modifiedAt: number },
  ctx: WriteCtx | undefined,
) {
  if (prior?.type === "folder" || next.type === "folder") return;
  // Records that keep no history (disc images, progressive downloads)
  // stay out of the ledger entirely; so do metadata-only writes.
  if (next.versioning === false) return;
  if (prior && !contentChanged(prior, next)) return;
  const store = ledger(t);
  const now = next.modifiedAt;
  const source =
    ctx?.source ||
    (typeof next.creator === "string" && next.creator) ||
    (typeof prior?.creator === "string" && prior.creator) ||
    "unknown";
  const session = await resolveWriteSession(store, next.id, {
    sid: ctx?.session ?? ctx?.sessionFor?.(next.id) ?? null,
    source,
    now,
    tab: TAB_ID,
  });
  const r = await recordWrite(store, prior as LedgerRecord | null, next as LedgerRecord, {
    session,
    now,
    force: ctx?.force,
    reason: ctx?.reason,
  });
  dbg("write", next.id, session.app, session.implicit ? "implicit" : "explicit", {
    captured: r.captured,
  });
}

// Drop every version, session and burst state of a record — called
// wherever the record itself is deleted (remove/removeById and clobbering
// move/renameById).
async function purgeVersions(t: IDBTransaction, recordId: string) {
  const versions = t.objectStore(VERSIONS);
  const keys = await reqAsync(versions.index(INDEX_BY_RECORD).getAllKeys(recordId));
  for (const k of keys) await deleteVersionRow(t, k as number);
  const sessions = t.objectStore(SESSIONS);
  const sids = await reqAsync(sessions.index(INDEX_BY_RECORD).getAllKeys(recordId));
  for (const k of sids) await reqAsync(sessions.delete(k));
  await reqAsync(t.objectStore(STATE).delete(recordId));
}

// Hold this tab's lock for the page's lifetime (see TAB_ID); resolves once
// it is granted. Browsers without Web Locks report no liveness.
let tabLock: Promise<boolean> | null = null;
function holdTabLock(): Promise<boolean> {
  if (tabLock) return tabLock;
  tabLock = new Promise((resolve) => {
    const locks = globalThis.navigator?.locks;
    if (!locks) return resolve(false);
    locks
      .request(TAB_LOCK_PREFIX + TAB_ID, () => {
        resolve(true);
        return new Promise<void>(() => {});
      })
      .catch(() => resolve(false));
  });
  return tabLock;
}

async function aliveTabs(): Promise<Set<string> | null> {
  const locks = globalThis.navigator?.locks;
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
  if (typeof setTimeout !== "function") return;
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
      for (;;) {
        const vids = await tx("readonly", async (_s, t) =>
          reqAsync(t.objectStore(PACK_QUEUE).getAllKeys()),
        );
        if (!vids.length) break;
        for (const vid of vids) {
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
    const row = await reqAsync<StoredVersion | undefined>(t.objectStore(VERSIONS).get(vid));
    return row ? { row, snapshot: await pendingSnapshot(t, row) } : null;
  });
  if (!got || got.row.streams || !shouldPack(got.snapshot)) {
    await tx("readwrite", async (_s, t) => reqAsync(t.objectStore(PACK_QUEUE).delete(vid)));
    return;
  }
  const { row, snapshot } = got;
  const sources = streamSources(snapshot);
  const buffers = await Promise.all(sources.map(sourceBytes));
  const encoded = await encodeStreams(buffers);
  const encodedAt = performance.now();
  await tx("readwrite", async (_s, t) => {
    const done = await commitPack(
      packStore(t),
      vid,
      sources.map((source, i) => ({ source, chunks: encoded[i] })),
    );
    await reqAsync(t.objectStore(PACK_QUEUE).delete(vid));
    await reqAsync(t.objectStore(PENDING).delete(vid));
    if (done) await pruneRecord(ledger(t), row.recordId, Date.now());
  });
  dbg("pack", vid, {
    bytes: row.size,
    chunks: encoded.reduce((n, e) => n + e.length, 0),
    encodeMs: Math.round(encodedAt - started),
    totalMs: Math.round(performance.now() - started),
  });
}

function listRow(v: LedgerVersion): VersionListRow {
  return {
    vid: v.vid,
    ts: v.ts,
    size: v.size,
    type: v.snapshot?.type,
    session: v.session ?? null,
    reason: v.reason ?? "legacy",
    label: v.label ?? null,
  };
}

function sessionInfo(row: SessionRow): SessionInfo {
  return {
    sid: row.sid,
    recordId: row.recordId,
    app: row.app,
    implicit: row.implicit,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    ...(row.endReason ? { endReason: row.endReason } : {}),
    lastWriteAt: row.lastWriteAt,
    writes: row.writes,
    openVid: row.openVid,
    closeVid: row.closeVid,
    participants: row.participants.map((p) => ({ ...p })),
  };
}

// ── Public API ────────────────────────────────────────────────────────

export const userFS = {
  name: "userFS",

  async init() {
    await openDB();
    // Drop phantom empty-name children of ROOT left by the pre-fix
    // write("/") path (basename("/") → "" → new sibling of the root
    // inode). Safe every boot: only removes name:"" under ROOT_ID, never
    // the root inode itself (parentId: null).
    await this.purgePhantomRootChildren();
    await this.sweepSessions();
    // Convert versions from before chunking, and anything left queued by a
    // tab that closed mid-pack.
    schedulePack();
  },

  // End sessions nobody closed: a tab that crashed or reloaded with a
  // document open, an implicit session gone quiet.
  async sweepSessions() {
    const alive = await aliveTabs();
    return tx("readwrite", async (store, t) => {
      const all = await reqAsync<SessionRow[]>(
        t.objectStore(SESSIONS).index(INDEX_BY_RECORD).getAll(),
      );
      const open = all.filter((s) => s.endedAt === null);
      if (!open.length) return [];
      const ended = await sweepSessions(ledger(t), open, {
        now: Date.now(),
        aliveTabs: alive,
        liveOf: async (id) =>
          ((await reqAsync<UserRecord | undefined>(store.get(id))) as LedgerRecord) ?? null,
      });
      if (ended.length) dbg("sweep", ended);
      return ended;
    });
  },

  async purgePhantomRootChildren() {
    return tx("readwrite", async (store, t) => {
      const kids = await reqAsync<UserRecord[]>(store.index(INDEX_PARENT).getAll(ROOT_ID));
      for (const c of kids) {
        if (c.name !== "" || c.id === ROOT_ID) continue;
        await purgeVersions(t, c.id);
        await reqAsync(store.delete(c.id));
      }
    });
  },

  // ── Sub-path API (used by the vfs/index.js dispatcher) ──────────

  async list(subPath: string) {
    return tx("readonly", async (store) => {
      const parent = await resolveSubPath(store, subPath);
      if (!parent) return [];
      const children = await reqAsync<UserRecord[]>(store.index(INDEX_PARENT).getAll(parent.id));
      // Decorate each with its full sub-path. parent's sub-path is
      // known; child paths are parent + '/' + name.
      //
      // Skip empty-name children — `name: ""` is reserved for the root
      // inode (parentId: null). A prior write("/") bug could mint a
      // phantom child of ROOT with name "" (shows as a blank row in
      // Filer / nests Home under itself in the places tree).
      const parentPath = await pathOf(store, parent);
      return children
        .filter((c) => c.name !== "")
        .map((c) => ({
          ...c,
          path: parentPath === "/" ? "/" + c.name : parentPath + "/" + c.name,
        }));
    });
  },

  async stat(subPath: string) {
    return tx("readonly", async (store) => {
      const rec = await resolveSubPath(store, subPath);
      if (!rec) return null;
      return withPath(store, rec);
    });
  },

  async read(subPath: string) {
    const r = await this.stat(subPath);
    if (!r) throw new Error("ENOENT: " + subPath);
    return r;
  },

  // Write (insert or replace by sub-path). If a record already exists
  // at this sub-path, its id is preserved (this is what makes rename-
  // free saves work). Parent must exist as a folder.
  //
  // Sub-path "/" is the mount root inode (ROOT_ID, parentId: null,
  // name: ""). Updating it must NOT go through the child-by-name path:
  // basename("/") is "" and findChildByName(ROOT, "") misses the root
  // itself, so a naive write would mint a phantom empty-named sibling
  // under ROOT (Filer's blank Home row / Home>Home tree nesting).
  async write(subPath: string, record: object, ctx?: WriteCtx) {
    return tx("readwrite", async (store, t) => {
      if (!subPath || subPath === "/") {
        const existing = await reqAsync<UserRecord | undefined>(store.get(ROOT_ID));
        if (!existing) throw new Error("ENOENT: root");
        const full = {
          ...existing,
          ...record,
          id: ROOT_ID,
          parentId: null,
          name: "",
          modifiedAt: Date.now(),
        };
        await reqAsync(store.put(full));
        return { ...full, path: "/" };
      }
      const name = basename(subPath);
      if (!name) throw new Error("EINVAL: empty path segment: " + subPath);
      const parentPath = dirname(subPath);
      const parent = await resolveSubPath(store, parentPath);
      if (!parent || parent.type !== "folder") {
        throw new Error("ENOENT: parent not found: " + parentPath);
      }
      const existing = await findChildByName(store, parent.id, name);
      const id = existing?.id || newId();
      const full = {
        ...record,
        id,
        parentId: parent.id,
        name,
        modifiedAt: Date.now(),
      };
      await accountWrite(t, existing, full, ctx);
      await reqAsync(store.put(full));
      return { ...full, path: subPath };
    });
  },

  async mkdir(subPath: string, init?: object) {
    const existing = await this.stat(subPath);
    if (existing) {
      if (existing.type === "folder") return existing;
      throw new Error("EEXIST: " + subPath + " (not a folder)");
    }
    if (!subPath || subPath === "/") {
      throw new Error("EEXIST: / (root)");
    }
    return this.write(subPath, { type: "folder", ...init });
  },

  async patch(subPath: string, partial: object, ctx?: WriteCtx) {
    const existing = await this.read(subPath);
    return this.write(subPath, { ...existing, ...partial }, ctx);
  },

  async remove(subPath: string) {
    return tx("readwrite", async (store, t) => {
      const rec = await resolveSubPath(store, subPath);
      if (!rec) return;
      await purgeVersions(t, rec.id);
      await reqAsync(store.delete(rec.id));
    });
  },

  // Move/rename. Updates the record's name + parentId. **Id stays the
  // same** — that's the point: any caller holding the id keeps working.
  // For folders, the descendants' paths change implicitly (their stored
  // parentId still points at this folder; the parent's id never moved).
  async move(srcSubPath: string, dstSubPath: string) {
    return tx("readwrite", async (store, t) => {
      const rec = await resolveSubPath(store, srcSubPath);
      if (!rec) throw new Error("ENOENT: " + srcSubPath);
      const dstName = basename(dstSubPath);
      const dstParentPath = dirname(dstSubPath);
      const dstParent = await resolveSubPath(store, dstParentPath);
      if (!dstParent || dstParent.type !== "folder") {
        throw new Error("ENOENT: dst parent not found: " + dstParentPath);
      }
      // If something already lives at the destination, replace it (move
      // semantics — caller is responsible for clobber avoidance).
      const dstExisting = await findChildByName(store, dstParent.id, dstName);
      if (dstExisting && dstExisting.id !== rec.id) {
        await purgeVersions(t, dstExisting.id);
        await reqAsync(store.delete(dstExisting.id));
      }
      const updated = {
        ...rec,
        parentId: dstParent.id,
        name: dstName,
        modifiedAt: Date.now(),
      };
      // A rename or move is a moment worth a version (the state it had
      // under its old name).
      if (rec.type !== "folder") await captureLive(ledger(t), rec, "rename", updated.modifiedAt);
      await reqAsync(store.put(updated));
      return { ...updated, path: dstSubPath };
    });
  },

  // ── Id-keyed API (used by editor apps that hold a long-lived ref) ──

  async statById(id: string) {
    return tx("readonly", async (store) => {
      const rec = await reqAsync<UserRecord | undefined>(store.get(id));
      if (!rec) return null;
      return withPath(store, rec);
    });
  },

  async readById(id: string) {
    const r = await this.statById(id);
    if (!r) throw new Error("ENOENT: id " + id);
    return r;
  },

  // Update the record at `id` with `record`'s fields. Keeps the
  // existing parentId/name (use renameById to change those).
  async writeById(id: string, record: object, ctx?: WriteCtx) {
    return tx("readwrite", async (store, t) => {
      const existing = await reqAsync<UserRecord | undefined>(store.get(id));
      if (!existing) throw new Error("ENOENT: id " + id);
      const next = {
        ...record,
        id: existing.id,
        parentId: existing.parentId,
        name: existing.name,
        modifiedAt: Date.now(),
      };
      await accountWrite(t, existing, next, ctx);
      await reqAsync(store.put(next));
      return withPath(store, next);
    });
  },

  async patchById(id: string, partial: object, ctx?: WriteCtx) {
    return tx("readwrite", async (store, t) => {
      const existing = await reqAsync<UserRecord | undefined>(store.get(id));
      if (!existing) throw new Error("ENOENT: id " + id);
      const next = { ...existing, ...partial, id, modifiedAt: Date.now() };
      // Ignore parentId/name overrides via patchById — use renameById.
      next.parentId = existing.parentId;
      next.name = existing.name;
      await accountWrite(t, existing, next, ctx);
      await reqAsync(store.put(next));
      return withPath(store, next);
    });
  },

  async removeById(id: string) {
    return tx("readwrite", async (store, t) => {
      await purgeVersions(t, id);
      await reqAsync(store.delete(id));
    });
  },

  async pathFor(id: string) {
    return tx("readonly", async (store) => {
      const rec = await reqAsync<UserRecord | undefined>(store.get(id));
      if (!rec) return null;
      return pathOf(store, rec);
    });
  },

  // Rename within the same parent OR move to a new parent — both
  // expressible as { parentId?, name? }. Defaults preserve the current
  // value.
  async renameById(
    id: string,
    { parentId, name }: { parentId?: string | null; name?: string } = {},
  ) {
    return tx("readwrite", async (store, t) => {
      const rec = await reqAsync<UserRecord | undefined>(store.get(id));
      if (!rec) throw new Error("ENOENT: id " + id);
      const nextParentId = parentId !== undefined ? parentId : rec.parentId;
      const nextName = name !== undefined ? name : rec.name;
      // Validate destination parent.
      if (nextParentId !== rec.parentId) {
        const dstParent = await reqAsync<UserRecord | undefined>(store.get(nextParentId as string));
        if (!dstParent || dstParent.type !== "folder") {
          throw new Error("ENOENT: dst parent id " + nextParentId);
        }
      }
      // Clobber any existing child at the destination.
      const clash = await findChildByName(store, nextParentId, nextName);
      if (clash && clash.id !== id) {
        await purgeVersions(t, clash.id);
        await reqAsync(store.delete(clash.id));
      }
      const updated = {
        ...rec,
        parentId: nextParentId,
        name: nextName,
        modifiedAt: Date.now(),
      };
      if (rec.type !== "folder") await captureLive(ledger(t), rec, "rename", updated.modifiedAt);
      await reqAsync(store.put(updated));
      return withPath(store, updated);
    });
  },

  // ── Version history (see header comment) ────────────────────────

  // Newest-first version metadata for a record. Snapshots stay in IDB —
  // callers fetch one via readVersionById when they need the payload.
  async listVersionsById(id: string): Promise<VersionListRow[]> {
    return tx("readonly", async (_store, t) => {
      const all = await reqAsync<VersionRow[]>(
        t.objectStore(VERSIONS).index(INDEX_BY_RECORD).getAll(id),
      );
      return all
        .map((v) => ({
          vid: v.vid,
          ts: v.ts,
          size: v.size,
          type: v.snapshot?.type,
          session: v.session ?? null,
          reason: v.reason ?? "legacy",
          label: v.label ?? null,
        }))
        .sort((a, b) => b.ts - a.ts || b.vid - a.vid);
    });
  },

  // Full version row ({ vid, recordId, ts, size, snapshot, … }) or null.
  // A packed version's payload is reassembled from its chunks here, on
  // read: the chunk rows are fetched in one transaction, decompressed
  // after it.
  async readVersionById(id: string, vid: number): Promise<VersionRow | null> {
    const got = await tx("readonly", async (_store, t) => {
      const stored = await reqAsync<StoredVersion | undefined>(t.objectStore(VERSIONS).get(vid));
      if (!stored || stored.recordId !== id) return null;
      const v = stored.pending ? { ...stored, snapshot: await pendingSnapshot(t, stored) } : stored;
      const chunks = new Map<string, ChunkRow>();
      for (const s of v.streams ?? []) {
        for (const c of s.chunks) {
          if (chunks.has(c.hash)) continue;
          const row = await reqAsync<ChunkRow | undefined>(t.objectStore(CHUNKS).get(c.hash));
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
      if (!c) throw new Error("ENOENT: chunk " + hash + " of version " + vid);
      return decodeChunk(c.data, c.enc);
    });
    const { streams: _streams, pending: _pending, ...row } = v;
    return { ...row, snapshot } as unknown as VersionRow;
  },

  async deleteVersionById(id: string, vid: number) {
    return tx("readwrite", async (_store, t) => {
      const v = await reqAsync<VersionRow | undefined>(t.objectStore(VERSIONS).get(vid));
      if (v && v.recordId === id) await deleteVersionRow(t, vid);
    });
  },

  // Pack every queued version (see the header). Resolves when the queue is
  // empty; safe to call repeatedly — one packer runs at a time.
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
      const vs = await reqAsync<StoredVersion[]>(t.objectStore(VERSIONS).getAll());
      const cs = await reqAsync<ChunkRow[]>(t.objectStore(CHUNKS).getAll());
      return {
        versions: vs.length,
        packed: vs.filter((v) => v.streams).length,
        chunks: cs.length,
        chunkBytes: cs.reduce((n, c) => n + c.data.byteLength, 0),
        rawBytes: vs.reduce((n, v) => n + (v.size || 0), 0),
      };
    });
  },

  // Restore a version's content onto the live record. Routes through
  // writeById as an explicit moment, so the current state is kept as a
  // version first — restore is always undoable. Identity/location fields
  // stay current (restore changes content, not where the file lives).
  async restoreVersionById(id: string, vid: number, ctx?: WriteCtx) {
    const version = await this.readVersionById(id, vid);
    if (!version) throw new Error("ENOENT: version " + vid + " of id " + id);
    const cur = await this.readById(id);
    const next: Record<string, unknown> = { ...version.snapshot };
    for (const k of ["id", "parentId", "name", "path"]) delete next[k];
    const curRec = cur as Record<string, unknown>;
    for (const k of ["x", "y", "originalPath"]) {
      if (curRec[k] !== undefined) next[k] = curRec[k];
      else delete next[k];
    }
    return this.writeById(id, next, { ...ctx, force: true, reason: "restore" });
  },

  // Keep the live state as a version now (optionally named). Returns the
  // version's metadata, or null for a record that keeps no history.
  async checkpointById(id: string, label?: string | null): Promise<VersionListRow | null> {
    return tx("readwrite", async (store, t) => {
      const rec = await reqAsync<UserRecord | undefined>(store.get(id));
      if (!rec) throw new Error("ENOENT: id " + id);
      if (rec.type === "folder") return null;
      const l = ledger(t);
      const vid = await captureLive(l, rec as LedgerRecord, "checkpoint", Date.now(), label);
      if (vid == null) return null;
      const v = (await l.getVersion(vid))!;
      dbg("checkpoint", id, vid, label ?? "");
      return listRow(v);
    });
  },

  // Name (or with "" un-name) a version.
  async labelVersionById(id: string, vid: number, label: string) {
    return tx("readwrite", async (_store, t) => {
      const v = await labelVersion(ledger(t), id, vid, label, Date.now());
      if (!v) throw new Error("ENOENT: version " + vid + " of id " + id);
      return listRow(v);
    });
  },

  // ── Sessions ──

  async beginSessionById(
    id: string,
    opts: { app: string; participants?: SessionParticipantRow[] },
  ): Promise<SessionInfo> {
    return tx("readwrite", async (store, t) => {
      const rec = await reqAsync<UserRecord | undefined>(store.get(id));
      if (!rec) throw new Error("ENOENT: id " + id);
      const row = await beginSession(ledger(t), rec as LedgerRecord, {
        app: opts.app,
        now: Date.now(),
        tab: TAB_ID,
        participants: opts.participants,
      });
      dbg("begin", id, opts.app, row.sid, "open vid", row.openVid);
      return sessionInfo(row);
    });
  },

  async endSession(sid: string): Promise<SessionInfo | null> {
    return tx("readwrite", async (store, t) => {
      const l = ledger(t);
      const row = await l.getSession(sid);
      if (!row) return null;
      const rec = await reqAsync<UserRecord | undefined>(store.get(row.recordId));
      const ended = await endSession(l, sid, (rec as LedgerRecord) ?? null, { now: Date.now() });
      dbg("end", row.recordId, row.app, sid, "close vid", ended?.closeVid);
      if (ended) await pruneRecord(l, row.recordId, Date.now());
      return ended ? sessionInfo(ended) : null;
    });
  },

  async addSessionParticipants(sid: string, people: SessionParticipantRow[]) {
    return tx("readwrite", async (_store, t) => addParticipants(ledger(t), sid, people));
  },

  async getSession(sid: string): Promise<SessionInfo | null> {
    return tx("readonly", async (_store, t) => {
      const row = await ledger(t).getSession(sid);
      return row ? sessionInfo(row) : null;
    });
  },

  // Newest-first sessions on a record.
  async listSessionsById(id: string): Promise<SessionInfo[]> {
    return tx("readonly", async (_store, t) => {
      const rows = await ledger(t).sessionsOf(id);
      return rows.map(sessionInfo).sort((a, b) => b.startedAt - a.startedAt);
    });
  },

  // Root inode is well-known.
  rootId: ROOT_ID,
};

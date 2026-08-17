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
// IDB schema (version 3):
//   db:           'yore-vfs'
//   objectStore:  'files', keyPath: 'id'
//   indexes:
//     byParent      → parentId            (all children of a folder)
//     byParentName  → [parentId, name]    (sub-path resolution)
//   objectStore:  'versions', keyPath: 'vid' (autoIncrement)
//   indexes:
//     byRecord      → recordId            (all versions of a record)
//
// ── Version history (issue #59) ──────────────────────────────────
// Every content-changing overwrite of an existing record (write /
// writeById / patchById — patch routes through write) snapshots the
// *prior* record into `versions` before the put, in the same tx:
//   { vid, recordId, ts, size, snapshot }
// ts is the prior record's modifiedAt (when that content was authored),
// size its payload byte count, snapshot the full prior record (Blobs
// structured-clone into IDB). New records create no version; metadata
// writes (rename/move/icon/x/y) don't either — see contentChanged() in
// versions-policy.js, which also owns the retention pruning run after
// each capture. Records opt out with `versioning: false`. Deleting a
// record (remove / clobbering move/rename) purges its versions; Trash
// is a plain move, so a trashed record's history rides along for free.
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
// read seam. VFS plugins (js/vfs/plugins.js) own the semantics.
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

import { contentChanged, payloadSize, pruneVersions } from "./versions-policy.ts";
import type { VfsEntry } from "./entries.ts";

// A stored files-store row: any VfsEntry payload plus the invariants
// every persisted record carries (see "Record shape" above).
export type UserRecord = VfsEntry & {
  id: string;
  parentId: string | null;
  name: string;
  type: string;
  modifiedAt: number;
};

// Rows of the `versions` store (vid is IDB-assigned autoIncrement).
export type VersionRow = {
  vid: number;
  recordId: string;
  ts: number;
  size: number;
  snapshot: UserRecord;
};

// What listVersionsById returns per version (metadata only — the
// snapshot stays in IDB until readVersionById fetches it).
export type VersionListRow = { vid: number; ts: number; size: number; type?: string };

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
const DB_VERSION = 3;
const STORE = "files";
const INDEX_PARENT = "byParent";
const INDEX_PARENT_NAME = "byParentName";
const VERSIONS = "versions";
const INDEX_BY_RECORD = "byRecord";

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

function requestDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => upgradeFn(e);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IDB open failed"));
  });
}

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = requestDB();
  return dbPromise;
}

/**
 * Close and reopen the shared connection after a bulk delete. Chromium can
 * retain deleted IndexedDB Blob backing files (and keep charging them against
 * quota) until every connection that observed them closes. Chaining the next
 * open through the close also keeps concurrent VFS callers from receiving the
 * connection while it is being recycled.
 */
async function releaseDeletedStorage(): Promise<void> {
  const prior = dbPromise;
  const reopened = (async () => {
    if (prior) (await prior).close();
    // Give Chromium's Blob cleanup/quota bookkeeping a task boundary before
    // opening the database again.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return requestDB();
  })();
  dbPromise = reopened;
  await reopened;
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
    const t = db.transaction([STORE, VERSIONS], mode);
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

// Snapshot `prior` into the versions store if overwriting it with
// `next` counts as a content change, then prune per the retention
// policy. No-op for folders, opted-out records, and metadata writes.
async function maybeCaptureVersion(
  t: IDBTransaction,
  prior: UserRecord | null | undefined,
  next: VfsEntry,
) {
  if (!prior || prior.type === "folder") return;
  if (prior.versioning === false || next?.versioning === false) return;
  if (!contentChanged(prior, next)) return;
  const versions = t.objectStore(VERSIONS);
  await reqAsync(
    versions.add({
      recordId: prior.id,
      ts: prior.modifiedAt || Date.now(),
      size: payloadSize(prior),
      snapshot: { ...prior },
    }),
  );
  const all = await reqAsync<VersionRow[]>(versions.index(INDEX_BY_RECORD).getAll(prior.id));
  const drop = pruneVersions(
    all.map((v) => ({ vid: v.vid, ts: v.ts, size: v.size })),
    Date.now(),
  );
  for (const vid of drop) await reqAsync(versions.delete(vid));
}

// Drop every version of a record — called wherever the record itself is
// deleted (remove/removeById and clobbering move/renameById).
async function purgeVersions(t: IDBTransaction, recordId: string) {
  const versions = t.objectStore(VERSIONS);
  const keys = await reqAsync(versions.index(INDEX_BY_RECORD).getAllKeys(recordId));
  for (const k of keys) await reqAsync(versions.delete(k));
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
  },

  releaseDeletedStorage,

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
  async write(subPath: string, record: object) {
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
        if (existing) await maybeCaptureVersion(t, existing, full);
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
      if (existing) await maybeCaptureVersion(t, existing, full);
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

  async patch(subPath: string, partial: object) {
    const existing = await this.read(subPath);
    return this.write(subPath, { ...existing, ...partial });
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
  async writeById(id: string, record: object) {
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
      await maybeCaptureVersion(t, existing, next);
      await reqAsync(store.put(next));
      return withPath(store, next);
    });
  },

  async patchById(id: string, partial: object) {
    return tx("readwrite", async (store, t) => {
      const existing = await reqAsync<UserRecord | undefined>(store.get(id));
      if (!existing) throw new Error("ENOENT: id " + id);
      const next = { ...existing, ...partial, id, modifiedAt: Date.now() };
      // Ignore parentId/name overrides via patchById — use renameById.
      next.parentId = existing.parentId;
      next.name = existing.name;
      await maybeCaptureVersion(t, existing, next);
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
        .map((v) => ({ vid: v.vid, ts: v.ts, size: v.size, type: v.snapshot?.type }))
        .sort((a, b) => b.ts - a.ts || b.vid - a.vid);
    });
  },

  // Full version row ({ vid, recordId, ts, size, snapshot }) or null.
  async readVersionById(id: string, vid: number): Promise<VersionRow | null> {
    return tx("readonly", async (_store, t) => {
      const v = await reqAsync<VersionRow | undefined>(t.objectStore(VERSIONS).get(vid));
      return v && v.recordId === id ? v : null;
    });
  },

  async deleteVersionById(id: string, vid: number) {
    return tx("readwrite", async (_store, t) => {
      const v = await reqAsync<VersionRow | undefined>(t.objectStore(VERSIONS).get(vid));
      if (v && v.recordId === id) await reqAsync(t.objectStore(VERSIONS).delete(vid));
    });
  },

  // Restore a version's content onto the live record. Routes through
  // writeById, so the current state is itself captured as a new version
  // first — restore is always undoable. Identity/location fields stay
  // current (restore changes content, not where the file lives).
  async restoreVersionById(id: string, vid: number) {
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
    return this.writeById(id, next);
  },

  // Root inode is well-known.
  rootId: ROOT_ID,
};

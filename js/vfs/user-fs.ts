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
//   db:           'cb-vfs'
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
//              title, origName, handle? }
//   movie:   { file: 'movies/x' }                    (seeded asciimation), OR
//            { blob: Blob, mime, size, kind:'video', (OS-dragged mp4/webm/…)
//              title, origName, handle? }
//   file:    { blob: Blob, mime, size, kind?,        (catch-all for OS drops
//              origName, icon, handle? }              that don't fit a real
//                                                     editor — PDF, .zip, etc.)
//
// Apps don't reach into these fields directly — vfs.readBlob() /
// vfs.readURL() abstract over file:/ blob:/ body: backing.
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

const DB_NAME = "cb-vfs";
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

let dbPromise: Promise<unknown> = null;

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
  const db = e.target.result;
  const upgradeTx = e.target.transaction;

  // The v1→v2 keyPath migration only applies when coming from v1 — a v2
  // store also `contains(STORE)`, but its records carry no `path` field,
  // so re-running the migrator on them would drop everything.
  if (e.oldVersion < 2) {
    if (db.objectStoreNames.contains(STORE)) {
      // v1 store exists with path as keyPath. Read everything first, then
      // tear down + recreate. The chained .onsuccess handlers all run
      // within the same upgrade tx so they complete atomically.
      const oldStore = upgradeTx.objectStore(STORE);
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

function createV2Store(db: { createObjectStore: (arg0: string, arg1: { keyPath: string; }) => any; }) {
  const store = db.createObjectStore(STORE, { keyPath: "id" });
  store.createIndex(INDEX_PARENT, "parentId", { unique: false });
  // [parentId, name] should be functionally unique, but we don't enforce
  // it at the index level — the migration tolerates v1 collisions (last
  // write wins) and conflict-handling in write() lives at the API layer.
  store.createIndex(INDEX_PARENT_NAME, ["parentId", "name"], { unique: false });
  return store;
}

function migrateRecordsInto(store: { add: (arg0: { id: string; parentId: any; name: any; type: any; modifiedAt: any; }) => void; }, oldRecords: any[]) {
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
  const byPath = new Map();
  byPath.set("/", ROOT_ID);
  const records = oldRecords.slice().sort((a: { path: any; }, b: { path: any; }) => {
    return (a.path || "").split("/").length - (b.path || "").split("/").length;
  });
  for (const r of records) {
    if (!r || !r.path) continue;
    const id = newId();
    byPath.set(r.path, id);
    const parentPath = r.parent || dirname(r.path);
    const parentId = byPath.get(parentPath) || ROOT_ID;
    const next = {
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
async function tx(mode: string, fn: { (store: any): Promise<any>; (store: any): Promise<any>; (store: any, t: any): Promise<any>; (store: any, t: any): Promise<void>; (store: any, t: any): Promise<any>; (store: any): Promise<any>; (store: any, t: any): Promise<any>; (store: any, t: any): Promise<any>; (store: any, t: any): Promise<void>; (store: any): Promise<string>; (store: any, t: any): Promise<any>; (_store: any, t: any): Promise<any>; (_store: any, t: any): Promise<unknown>; (_store: any, t: any): Promise<void>; (arg0: any, arg1: any): any; }) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE, VERSIONS], mode);
    const store = t.objectStore(STORE);
    let result: unknown;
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

function reqAsync(req: { onsuccess: () => void; result: unknown; onerror: () => void; error: any; }) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function basename(path: string | string[]) {
  if (path === "/" || !path) return "";
  return path.slice(path.lastIndexOf("/") + 1);
}
function dirname(path: string | string[]) {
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
function findChildByName(store: { index: (arg0: string) => any; }, parentId: any, name: any) {
  const idx = store.index(INDEX_PARENT_NAME);
  return reqAsync(idx.get([parentId, name]));
}

// Walk a sub-path down from the root, returning the record at the
// leaf, or null at any miss along the way. Uses one tx for the whole
// walk so it's atomic.
async function resolveSubPath(store: { get: (arg0: string) => any; }, subPath: string) {
  if (!subPath || subPath === "/") {
    return reqAsync(store.get(ROOT_ID));
  }
  const segs = splitPath(subPath);
  let cur = await reqAsync(store.get(ROOT_ID));
  for (const seg of segs) {
    if (!cur) return null;
    cur = await findChildByName(store, cur.id, seg);
  }
  return cur || null;
}

// Build the sub-path of a record by walking up the parent chain.
// Returns '/' for the root, '/foo/bar' for a depth-2 record.
async function pathOf(store: { get: (arg0: any) => any; }, record: unknown) {
  if (!record) return null;
  if (record.id === ROOT_ID) return "/";
  const segs = [record.name];
  let cur = record;
  while (cur && cur.parentId && cur.parentId !== ROOT_ID) {
    cur = await reqAsync(store.get(cur.parentId));
    if (!cur) return null; // orphan
    segs.unshift(cur.name);
  }
  return "/" + segs.join("/");
}

// Return the record with `path` populated (sub-path within this mount).
async function withPath(store: any, record: unknown) {
  if (!record) return null;
  const path = await pathOf(store, record);
  return { ...record, path };
}

// ── Version capture / purge (same-tx as the triggering mutation) ────

// Snapshot `prior` into the versions store if overwriting it with
// `next` counts as a content change, then prune per the retention
// policy. No-op for folders, opted-out records, and metadata writes.
async function maybeCaptureVersion(t: { objectStore: (arg0: string) => any; }, prior: unknown, next: { versioning: boolean; }) {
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
  const all = await reqAsync(versions.index(INDEX_BY_RECORD).getAll(prior.id));
  const drop = pruneVersions(
    all.map((v: { vid: any; ts: any; size: any; }) => ({ vid: v.vid, ts: v.ts, size: v.size })),
    Date.now(),
  );
  for (const vid of drop) await reqAsync(versions.delete(vid));
}

// Drop every version of a record — called wherever the record itself is
// deleted (remove/removeById and clobbering move/renameById).
async function purgeVersions(t: { objectStore: (arg0: string) => any; }, recordId: any) {
  const versions = t.objectStore(VERSIONS);
  const keys = await reqAsync(versions.index(INDEX_BY_RECORD).getAllKeys(recordId));
  for (const k of keys) await reqAsync(versions.delete(k));
}

// ── Public API ────────────────────────────────────────────────────────

export const userFS = {
  name: "userFS",

  async init() {
    await openDB();
  },

  // ── Sub-path API (used by the vfs/index.js dispatcher) ──────────

  async list(subPath: any) {
    return tx("readonly", async (store: { index: (arg0: string) => { (): any; new(): any; getAll: { (arg0: any): any; new(): any; }; }; }) => {
      const parent = await resolveSubPath(store, subPath);
      if (!parent) return [];
      const children = await reqAsync(store.index(INDEX_PARENT).getAll(parent.id));
      // Decorate each with its full sub-path. parent's sub-path is
      // known; child paths are parent + '/' + name.
      const parentPath = await pathOf(store, parent);
      return children.map((c: { name: string; }) => ({
        ...c,
        path: parentPath === "/" ? "/" + c.name : parentPath + "/" + c.name,
      }));
    });
  },

  async stat(subPath: any) {
    return tx("readonly", async (store: any) => {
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
  async write(subPath: any, record: any) {
    return tx("readwrite", async (store: { put: (arg0: any) => any; }, t: any) => {
      const name = basename(subPath);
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

  async mkdir(subPath: string, init: any) {
    const existing = await this.stat(subPath);
    if (existing) {
      if (existing.type === "folder") return existing;
      throw new Error("EEXIST: " + subPath + " (not a folder)");
    }
    return this.write(subPath, { type: "folder", ...init });
  },

  async patch(subPath: any, partial: any) {
    const existing = await this.read(subPath);
    return this.write(subPath, { ...existing, ...partial });
  },

  async remove(subPath: any) {
    return tx("readwrite", async (store: { delete: (arg0: any) => any; }, t: any) => {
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
  async move(srcSubPath: string, dstSubPath: any) {
    return tx("readwrite", async (store: { delete: (arg0: any) => any; put: (arg0: any) => any; }, t: any) => {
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

  async statById(id: any) {
    return tx("readonly", async (store: { get: (arg0: any) => any; }) => {
      const rec = await reqAsync(store.get(id));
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
  async writeById(id: string, record: any) {
    return tx("readwrite", async (store: { get: (arg0: any) => any; put: (arg0: any) => any; }, t: any) => {
      const existing = await reqAsync(store.get(id));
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

  async patchById(id: string, partial: any) {
    return tx("readwrite", async (store: { get: (arg0: any) => any; put: (arg0: any) => any; }, t: any) => {
      const existing = await reqAsync(store.get(id));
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

  async removeById(id: any) {
    return tx("readwrite", async (store: { delete: (arg0: any) => any; }, t: any) => {
      await purgeVersions(t, id);
      await reqAsync(store.delete(id));
    });
  },

  async pathFor(id: any) {
    return tx("readonly", async (store: { get: (arg0: any) => any; }) => {
      const rec = await reqAsync(store.get(id));
      if (!rec) return null;
      return pathOf(store, rec);
    });
  },

  // Rename within the same parent OR move to a new parent — both
  // expressible as { parentId?, name? }. Defaults preserve the current
  // value.
  /**
   * @param {any} id
   * @param {{ parentId?: any, name?: any }} [opts]
   */
  async renameById(id: any, { parentId, name }: { parentId?: any; name?: any; } = {}) {
    return tx("readwrite", async (store: { get: (arg0: any) => any; delete: (arg0: any) => any; put: (arg0: any) => any; }, t: any) => {
      const rec = await reqAsync(store.get(id));
      if (!rec) throw new Error("ENOENT: id " + id);
      const nextParentId = parentId !== undefined ? parentId : rec.parentId;
      const nextName = name !== undefined ? name : rec.name;
      // Validate destination parent.
      if (nextParentId !== rec.parentId) {
        const dstParent = await reqAsync(store.get(nextParentId));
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
  async listVersionsById(id: any) {
    return tx("readonly", async (_store: any, t: { objectStore: (arg0: string) => { (): any; new(): any; index: { (arg0: string): { (): any; new(): any; getAll: { (arg0: any): any; new(): any; }; }; new(): any; }; }; }) => {
      const all = await reqAsync(t.objectStore(VERSIONS).index(INDEX_BY_RECORD).getAll(id));
      return all
        .map((v: { vid: any; ts: any; size: any; snapshot: { type: any; }; }) => ({ vid: v.vid, ts: v.ts, size: v.size, type: v.snapshot?.type }))
        .sort((a: { ts: number; vid: number; }, b: { ts: number; vid: number; }) => b.ts - a.ts || b.vid - a.vid);
    });
  },

  // Full version row ({ vid, recordId, ts, size, snapshot }) or null.
  async readVersionById(id: any, vid: any) {
    return tx("readonly", async (_store: any, t: { objectStore: (arg0: string) => { (): any; new(): any; get: { (arg0: any): any; new(): any; }; }; }) => {
      const v = await reqAsync(t.objectStore(VERSIONS).get(vid));
      return v && v.recordId === id ? v : null;
    });
  },

  async deleteVersionById(id: any, vid: any) {
    return tx("readwrite", async (_store: any, t: { objectStore: (arg0: string) => { (): any; new(): any; get: { (arg0: any): any; new(): any; }; delete: { (arg0: any): any; new(): any; }; }; }) => {
      const v = await reqAsync(t.objectStore(VERSIONS).get(vid));
      if (v && v.recordId === id) await reqAsync(t.objectStore(VERSIONS).delete(vid));
    });
  },

  // Restore a version's content onto the live record. Routes through
  // writeById, so the current state is itself captured as a new version
  // first — restore is always undoable. Identity/location fields stay
  // current (restore changes content, not where the file lives).
  async restoreVersionById(id: string, vid: string) {
    const version = await this.readVersionById(id, vid);
    if (!version) throw new Error("ENOENT: version " + vid + " of id " + id);
    const cur = await this.readById(id);
    const next = { ...version.snapshot };
    for (const k of ["id", "parentId", "name", "path"]) delete next[k];
    for (const k of ["x", "y", "originalPath"]) {
      if (cur[k] !== undefined) next[k] = cur[k];
      else delete next[k];
    }
    return this.writeById(id, next);
  },

  // Root inode is well-known.
  rootId: ROOT_ID,
};

// userFS — IndexedDB-backed read/write filesystem. Owns /User in the
// global VFS mount table. Records stored with sub-paths (without the
// /User prefix); the vfs/index.js dispatcher re-prepends the prefix
// before returning entries to callers.
//
// IDB schema (version 1):
//   db:           'cb-vfs'
//   objectStore:  'files', keyPath: 'path'
//   index:        'byParent' on 'parent' (for fast directory listings)
//
// Record shape:
//   { path, parent, name, type, modifiedAt, ...payload }
//
//   path        sub-path within the userFS mount, e.g. '/Desktop/about.md'
//   parent      sub-path of the containing folder, e.g. '/Desktop'
//   name        last segment of path, e.g. 'about.md'
//   type        'folder' | 'alias' | 'doc' | 'image'
//   modifiedAt  ms epoch
//
// Type-specific payload:
//   folder:  {}
//   alias:   { target: '/Pages/about.md', x?, y? }   (x/y for /Desktop/*)
//   doc:     { body: string }                                (Notes content)
//   image:   { body: string }                       (data: URL — PNG bytes)
//
// EROFS is the dispatcher's concern — userFS itself is fully read/write.

const DB_NAME = 'cb-vfs';
const DB_VERSION = 1;
const STORE = 'files';
const INDEX_PARENT = 'byParent';

// Single shared connection. Opened lazily on first call; init() returns
// the same promise so callers can await readiness.
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'path' });
        store.createIndex(INDEX_PARENT, 'parent', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IDB open failed'));
  });
  return dbPromise;
}

// Promisified IDB transaction helper. mode = 'readonly' or 'readwrite'.
async function tx(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    Promise.resolve(fn(store, t))
      .then((r) => { result = r; })
      .catch(reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('IDB tx aborted'));
  });
}

function reqAsync(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function basename(path) {
  if (path === '/' || !path) return '';
  return path.slice(path.lastIndexOf('/') + 1);
}
function dirname(path) {
  if (path === '/' || !path) return '/';
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

// ── Public API ────────────────────────────────────────────────────────

export const userFS = {
  async init() {
    await openDB();
  },

  // List the immediate children of `subPath`. Returns [] for empty
  // folders, [] for non-existent folders (caller can check stat first
  // if it cares about the distinction).
  async list(subPath) {
    return tx('readonly', (store) => {
      const idx = store.index(INDEX_PARENT);
      return reqAsync(idx.getAll(subPath));
    });
  },

  // Fetch a single record by sub-path. Returns null if missing.
  async stat(subPath) {
    return tx('readonly', async (store) => {
      const r = await reqAsync(store.get(subPath));
      return r || null;
    });
  },

  // Same as stat but rejects on missing. Reserved for callers that
  // expect the file to be there.
  async read(subPath) {
    const r = await this.stat(subPath);
    if (!r) throw new Error('ENOENT: ' + subPath);
    return r;
  },

  // Write (insert or replace). `record` must include name/type/payload;
  // path/parent/modifiedAt are filled in here.
  async write(subPath, record) {
    const full = {
      ...record,
      path: subPath,
      parent: dirname(subPath),
      name: basename(subPath),
      modifiedAt: Date.now(),
    };
    await tx('readwrite', async (store) => {
      await reqAsync(store.put(full));
    });
    return full;
  },

  // Create an empty folder. Idempotent — no-op if already a folder;
  // throws if the path exists as a non-folder.
  async mkdir(subPath) {
    const existing = await this.stat(subPath);
    if (existing) {
      if (existing.type === 'folder') return existing;
      throw new Error('EEXIST: ' + subPath + ' (not a folder)');
    }
    return this.write(subPath, { type: 'folder' });
  },

  // Patch fields on an existing record (e.g. updating {x, y} after a
  // desktop-icon drop). Throws ENOENT if missing.
  async patch(subPath, patch) {
    const existing = await this.read(subPath);
    return this.write(subPath, { ...existing, ...patch });
  },

  async remove(subPath) {
    await tx('readwrite', async (store) => {
      await reqAsync(store.delete(subPath));
    });
  },

  // Move/rename = atomic delete + insert under the new path. Caller
  // typically uses this for both rename within a folder and move
  // across folders.
  async move(srcSubPath, dstSubPath) {
    const src = await this.read(srcSubPath);
    const renamed = {
      ...src,
      path: dstSubPath,
      parent: dirname(dstSubPath),
      name: basename(dstSubPath),
      modifiedAt: Date.now(),
    };
    await tx('readwrite', async (store) => {
      await reqAsync(store.delete(srcSubPath));
      await reqAsync(store.put(renamed));
    });
    return renamed;
  },

  // Bulk insert — used by the dispatcher's init seed.
  async seed(records) {
    await tx('readwrite', async (store) => {
      for (const r of records) {
        const full = {
          ...r,
          parent: dirname(r.path),
          name: basename(r.path),
          modifiedAt: r.modifiedAt ?? Date.now(),
        };
        await reqAsync(store.put(full));
      }
    });
  },
};

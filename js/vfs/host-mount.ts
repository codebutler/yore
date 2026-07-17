// Host-folder mounting service — "mounts" a folder from the real host
// computer into the VFS via the File System Access API (Chromium-only:
// showDirectoryPicker). The picked FileSystemDirectoryHandle backs a
// read/write hostFS mount at /<Folder Name>, next to where ISO volumes
// land; Eject lives in the icon context menu, same as discs.
//
// Unlike ISO mounts, host mounts SURVIVE reloads: handles are structured-
// cloneable, so each one is persisted in a tiny IndexedDB store and
// re-mounted at boot (remountRemembered, called from main.js). Permission
// doesn't always survive with it — the browser may drop back to "prompt"
// — so each backend op re-checks and, inside a user gesture (the double-
// click that triggered it), re-requests. Eject forgets the stored handle.

import { stat, mount, unmount, invalidate } from "./index.ts";
import { createHostFs } from "./backends/host-fs.ts";

const DB_NAME = "cb-host-mounts";
const STORE = "handles";
const VOLUME_ICON = "px-monitor";

/** @type {Map<string, { key: string, handle?: any }>} */
const active: Map<string, { key: string; handle?: any; }> = new Map(); // mountPath → { key, handle }

export function supportsHostMounts() {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

// ── Remembered handles (IDB) ─────────────────────────────────────────

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbOp(mode: string, run: { (s: any): any; (s: any): any; (s: any): any; (arg0: any): any; }) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const out = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(out.result ?? out);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const rememberHandle = (rec: { key: `${string}-${string}-${string}-${string}-${string}`; name: any; handle: any; }) => idbOp("readwrite", (s: { put: (arg0: any) => any; }) => s.put(rec));
const forgetHandle = (key: string) => idbOp("readwrite", (s: { delete: (arg0: any) => any; }) => s.delete(key));
const listRemembered = () => idbOp("readonly", (s: { getAll: () => any; }) => s.getAll());

// ── Permission ───────────────────────────────────────────────────────

// Verify (and if needed re-request) permission on `handle`. Query is
// silent; request needs a user gesture — backend ops run inside the
// double-click / menu action that triggered them, so in practice the
// prompt can show. Denial (or a gesture-less request) throws EACCES.
async function ensurePermission(handle: { queryPermission: (arg0: { mode: any; }) => any; requestPermission: (arg0: { mode: any; }) => any; }, mode: string) {
  if (typeof handle.queryPermission !== "function") return; // fakes / OPFS
  let state = await handle.queryPermission({ mode });
  if (state === "prompt" && typeof handle.requestPermission === "function") {
    try {
      state = await handle.requestPermission({ mode });
    } catch {
      state = "prompt"; // no user activation — treated as not granted
    }
  }
  if (state !== "granted") {
    const err = new Error(
      "EACCES: permission to access the host folder was not granted — double-click the volume to re-authorize",
    );
    err.code = "EACCES";
    throw err;
  }
}

// ── Mounting ─────────────────────────────────────────────────────────

function volumeName(handle: { name: any; }) {
  const name = (handle.name || "").trim().replace(/[/\\]/g, "_").slice(0, 64);
  return name || "Host Folder";
}

async function freeMountPath(name: string) {
  let candidate = "/" + name;
  for (let n = 2; await stat(candidate); n++) candidate = "/" + name + " " + n;
  return candidate;
}

async function mountHandle(handle: any, key: string) {
  const path = await freeMountPath(volumeName(handle));
  const fs = createHostFs({
    root: handle,
    key,
    rootName: path.slice(1),
    icon: VOLUME_ICON,
    ensurePermission: (mode) => ensurePermission(handle, mode),
  });
  mount(path, fs, { xattrs: { "/": { icon: VOLUME_ICON } } });
  active.set(path, { key, handle });
  return path;
}

// Pick a host folder and mount it. Resolves to the mounted volume path,
// or null when the user cancels the picker. Re-picking an already-
// mounted folder returns the existing volume path. Pass `handle` to
// skip the picker (tests use an OPFS directory handle).
/** @param {{ handle?: any }} [opts] */
export async function mountHostFolder({ handle }: { handle?: any; } = {}) {
  if (!handle) {
    if (!supportsHostMounts()) {
      throw new Error("This browser can't mount host folders (File System Access API missing)");
    }
    try {
      handle = await /** @type {any} */ (window).showDirectoryPicker({ mode: "readwrite" });
    } catch (err) {
      if (err?.name === "AbortError") return null; // user cancelled
      throw err;
    }
  }
  for (const [path, info] of active) {
    if (info.handle && (await info.handle.isSameEntry?.(handle))) return path;
  }
  const key = crypto.randomUUID();
  const path = await mountHandle(handle, key);
  try {
    await rememberHandle({ key, name: handle.name || "", handle });
  } catch (err) {
    console.warn("[host-mount] could not persist handle (mount is session-only):", err);
  }
  return path;
}

// Re-mount every remembered handle at boot. Silent: no permission
// requests here (no user gesture yet) — the volume icon appears and the
// first double-click re-authorizes. Handles whose mount fails are kept
// remembered; Eject is the way to forget one.
export async function remountRemembered() {
  if (!supportsHostMounts()) return;
  let rows;
  try {
    rows = await listRemembered();
  } catch {
    return;
  }
  for (const row of rows || []) {
    if (!row?.handle) continue;
    try {
      await mountHandle(row.handle, row.key);
    } catch (err) {
      console.warn("[host-mount] remount failed for", row.name, err);
    }
  }
  if (rows?.length) invalidate("/", { kind: "mount" });
}

// Eject the host volume at `path` AND forget its remembered handle.
// Returns true if one was ejected.
export function ejectHostMount(path: string) {
  const info = active.get(path);
  if (!info) return false;
  unmount(path);
  active.delete(path);
  forgetHandle(info.key).catch(() => {});
  return true;
}

// True when `path` is the root of a mounted host folder.
export function isHostMount(path: string) {
  return active.has(path);
}

// True when `entry`/id lives on any host mount (used by the shell to
// swap Move to Trash for a real Delete — the trash can't cross mounts).
export function isHostEntryId(id: string) {
  return typeof id === "string" && id.startsWith("host:");
}

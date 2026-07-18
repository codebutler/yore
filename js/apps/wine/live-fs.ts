// The Wine⇄pc-VFS WRITE-THROUGH adapter (#660) — the pure, DOM-free half of the
// worker runner's live filesystem. It replaces the old two-way `createVfsMirror`
// (debounced `mirror-ops` → `persistMirrorOps` write-back) with a SYNCHRONOUS
// write-through: every guest mutation to the exe's folder lands in pc's VFS
// immediately, over the same SharedArrayBuffer/servicer substrate TIC-80 and
// ScummVM use (js/kernel/wasi/futex.ts's SyncVfsClient + js/sync-fs/
// vfs-backing.ts's servicer). No shadow map, no debounce, no divergence window.
//
// Scope, and why READS stay seeded: Wine's guest FS is the vendored Map-based
// VirtualFS (vendor/wine-assembly/lib/filesystem.js), whose read path
// (findFirstFile's basename/8.3/DX-CD fallbacks, MapViewOfFile reading
// entry.data directly, the RCT natural-sort enumeration) is fragile Win32
// emulation. importSiblings still bulk-seeds it at boot (a one-shot RO import,
// exactly what the plan sanctions), so the vendored read logic runs on
// byte-identical data and cannot regress; only the OUTBOUND mirror is replaced.
// Live lazy reads over the client are a possible follow-up gated on being able
// to verify the whole Wine game matrix headless (docs/vfs-sync-api-plan.md).
//
// Pure/bun-testable: no DOM, no runtime imports — just method-wrapping over the
// GuestFs surface + a small synchronous client interface. Path mapping (guest
// `c:\sub\f` ⇄ rel `sub/f`, and the MIRROR_EXCLUDE win98-tree/exe-alias filter)
// is shared with mirror.ts.

import { guestPathToRel, type GuestFs } from "./mirror.ts";

/** The synchronous client the write-through drives — the slice of futex.ts's
 *  SyncVfsClient this adapter needs. `write`/`truncate`/`remove`/`mkdir`/`move`
 *  block the worker on Atomics.wait while the main-thread servicer persists to
 *  the async VFS; each throws on a non-zero status. `capacity` is the per-round
 *  byte ceiling (writes larger than it are chunked). Rel paths are mount-
 *  relative to the exe's pc folder (what vfsSyncBacking is confined to). */
export interface WriteThroughClient {
  readonly capacity: number;
  stat(rel: string): { type: "file" | "dir"; size: number } | null;
  write(rel: string, offset: number, bytes: Uint8Array): unknown;
  truncate(rel: string, size: number): unknown;
  remove(rel: string): unknown;
  mkdir(rel: string): unknown;
  move(src: string, dst: string): unknown;
}

/** GuestFs plus the extra members the write-through wraps (mirror.ts's GuestFs
 *  covers only the outbound-mirror subset). */
export interface LiveGuestFs extends GuestFs {
  closeHandle(handle: number): unknown;
  copyFile(src: string, dst: string, failIfExists?: number): unknown;
  _resolvePath(p: string): string;
}

export interface LiveFsHandle {
  /** Persist every still-dirty file — call on guest exit / teardown so a file
   *  the program left open (installers keep the source EXE handle open) still
   *  lands on disk. */
  flush(): void;
}

const EMPTY = new Uint8Array(0);

/**
 * Wrap the vendored VirtualFS's mutating methods so each guest write/delete/
 * rename/mkdir to the exe's folder writes straight through to pc's VFS via
 * `client`. File writes flush on `closeHandle` (the natural whole-file
 * boundary) — the vendored `writeFile` grows `entry.data` in place across
 * calls, so a per-write flush would be both wrong (partial) and chatty.
 * Excluded paths (guestPathToRel → null: the win98 system tree + the exe
 * alias) are never persisted. Returns a handle whose `flush()` drains anything
 * still open.
 */
export function wrapVfsWriteThrough(vfs: LiveGuestFs, client: WriteThroughClient): LiveFsHandle {
  const dirty = new Set<string>(); // normalized guest paths pending persist

  const resolve = (p: string): string => {
    try {
      return vfs._resolvePath(p);
    } catch {
      return p.toLowerCase().replace(/\//g, "\\");
    }
  };

  // Best-effort: a persist failure (quota, a racing eject) must not crash the
  // guest — the in-memory op already succeeded, this is a side effect. Matches
  // the old async mirror's fire-and-forget durability.
  const safe = (label: string, fn: () => void): void => {
    try {
      fn();
    } catch (e) {
      console.warn(`[wine] write-through ${label} failed:`, e);
    }
  };

  // Replace the whole on-disk file with the entry's current bytes. Chunked to
  // stay under the client's per-round capacity, and the trailing truncate only
  // runs when the file actually shrank (the backing write is a read-modify-
  // write, so a shrink would leave a stale tail) — so a new / same-size / grown
  // save is a single write, i.e. one version snapshot, not two.
  const flushPath = (normGuestPath: string): void => {
    dirty.delete(normGuestPath);
    const rel = guestPathToRel(normGuestPath);
    if (!rel) return; // excluded (win98 tree / exe alias) — never persisted
    const data = vfs.files.get(normGuestPath)?.data ?? EMPTY;
    safe("write", () => {
      let prevSize = -1;
      try {
        prevSize = client.stat(rel)?.size ?? -1;
      } catch {
        prevSize = -1;
      }
      const cap = Math.max(1, client.capacity);
      if (data.length === 0) {
        client.write(rel, 0, EMPTY); // create / keep an empty file
      } else {
        for (let off = 0; off < data.length; off += cap) {
          client.write(rel, off, data.subarray(off, Math.min(off + cap, data.length)));
        }
      }
      if (prevSize > data.length) client.truncate(rel, data.length);
    });
  };

  const oCreate = vfs.createFile.bind(vfs);
  vfs.createFile = (path, access, creation) => {
    const existed = vfs.files.has(resolve(path));
    const h = oCreate(path, access, creation);
    // The content changed (so an immediate close must persist it) when the call
    // created a new file or truncated an existing one — NOT on a plain open,
    // which would re-persist unchanged bytes and spam version history.
    //   1 CREATE_NEW / 4 OPEN_ALWAYS → changed only if it didn't exist
    //   2 CREATE_ALWAYS / 5 TRUNCATE_EXISTING → always truncates to empty
    //   3 OPEN_EXISTING → never
    const changed =
      creation === 2 || creation === 5 || ((creation === 1 || creation === 4) && !existed);
    if (h && changed) {
      const fh = vfs.handles.get(h >>> 0);
      if (fh) dirty.add(fh.path);
    }
    return h;
  };

  const oWrite = vfs.writeFile.bind(vfs);
  vfs.writeFile = (h, d, n) => {
    const r = oWrite(h, d, n);
    if (r?.ok) {
      const fh = vfs.handles.get(h >>> 0);
      if (fh) dirty.add(fh.path);
    }
    return r;
  };

  const oClose = vfs.closeHandle.bind(vfs);
  vfs.closeHandle = (h) => {
    const fh = vfs.handles.get(h >>> 0);
    if (fh && dirty.has(fh.path)) flushPath(fh.path);
    return oClose(h);
  };

  const oDelete = vfs.deleteFile.bind(vfs);
  vfs.deleteFile = (path) => {
    const norm = resolve(path);
    const r = oDelete(path);
    const rel = guestPathToRel(norm);
    if (rel) safe("remove", () => client.remove(rel));
    dirty.delete(norm);
    return r;
  };

  const oMove = vfs.moveFile.bind(vfs);
  vfs.moveFile = (src, dst) => {
    const nSrc = resolve(src);
    const nDst = resolve(dst);
    const r = oMove(src, dst);
    const relSrc = guestPathToRel(nSrc);
    const relDst = guestPathToRel(nDst);
    if (relSrc && relDst) safe("move", () => client.move(relSrc, relDst));
    else if (relDst)
      flushPath(nDst); // renamed in from the excluded tree → write dst
    else if (relSrc) safe("remove", () => client.remove(relSrc)); // renamed out → drop src
    dirty.delete(nSrc);
    return r;
  };

  const oCopy = vfs.copyFile.bind(vfs);
  vfs.copyFile = (src, dst, failIfExists) => {
    const r = oCopy(src, dst, failIfExists);
    if (r) flushPath(resolve(dst));
    return r;
  };

  const oMkdir = vfs.createDirectory.bind(vfs);
  vfs.createDirectory = (path) => {
    const r = oMkdir(path);
    const rel = guestPathToRel(resolve(path));
    if (rel) safe("mkdir", () => client.mkdir(rel));
    return r;
  };

  const oRmdir = vfs.removeDirectory.bind(vfs);
  vfs.removeDirectory = (path) => {
    const r = oRmdir(path);
    const rel = guestPathToRel(resolve(path));
    if (rel) safe("rmdir", () => client.remove(rel));
    return r;
  };

  return {
    flush: () => {
      for (const p of Array.from(dirty)) flushPath(p);
    },
  };
}

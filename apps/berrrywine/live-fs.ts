// The Wine⇄YoreFS live-filesystem adapter (#660) — the pure, DOM-free half of
// the worker runner's guest filesystem. Two drives ride the same
// SharedArrayBuffer/servicer substrate TIC-80 and ScummVM use (a SyncVfsClient
// per drive, sdk/system/kernel/futex.ts, over sdk/lib/wasm-fs/internal/vfs-backing.ts):
//
//   • C:\  = the exe's Yore folder. WRITE-THROUGH only: every guest mutation
//     persists straight to YoreFS (replacing the old debounced createVfsMirror
//     / mirror-ops / persistMirrorOps write-back). READS stay the importSiblings
//     boot seed — Wine's guest FS is the vendored Map-based VirtualFS
//     (vendor/berrry-wine/lib/filesystem.js) whose read path (findFirstFile's
//     basename/8.3/DX-CD fallbacks, MapViewOfFile reading entry.data directly,
//     RCT's natural-sort enumeration) is fragile Win32 emulation we can't verify
//     across the whole game matrix headless. Seeding runs it on byte-identical
//     data, so it can't regress; only the OUTBOUND mirror is replaced.
//
//   • Z:\  = the user's home folder at its VFS path (Z:\Home\…), browsable LIVE
//     (like real Wine's Z: → the unix root). This drive is NEW — no shipped game depends on it — so live
//     reads are safe here: on demand the adapter lists / stats / reads through
//     the client and injects the results into the vendored Map, so that same
//     fragile read path runs against real bytes. Writes persist through the
//     VFS, whose own policy decides writability — a guest is no more and no
//     less restricted than a native Yore app. Because YoreFS is
//     CASE-SENSITIVE ("Home/Documents") while the VirtualFS lowercases every
//     path, a case map (lowercase guest path → real VFS rel path) is built during
//     enumeration and consulted for every stat/read/write.
//
// Pure/bun-testable: no DOM, no runtime imports — just method-wrapping over the
// GuestFs surface + small synchronous client interfaces. C: path mapping (guest
// `c:\sub\f` ⇄ rel `sub/f`, MIRROR_EXCLUDE win98-tree/exe-alias filter) is shared
// with mirror.ts.

import { guestPathToRel, type GuestFs } from "./mirror.ts";

/** The synchronous write slice of futex.ts's SyncVfsClient (C:\ write-through).
 *  Each op blocks the worker on Atomics.wait while the main-thread servicer
 *  persists to the async VFS, and throws on a non-zero status. `capacity` is the
 *  per-round byte ceiling (larger writes are chunked). Rel paths are mount-
 *  relative to what the servicer's vfsSyncBacking is confined to. */
export interface WriteThroughClient {
  readonly capacity: number;
  stat(rel: string): { type: "file" | "dir"; size: number } | null;
  write(rel: string, offset: number, bytes: Uint8Array): unknown;
  truncate(rel: string, size: number): unknown;
  remove(rel: string): unknown;
  mkdir(rel: string): unknown;
  move(src: string, dst: string): unknown;
}

/** The read+write client the Z:\ (host) drive drives — adds the live-read ops
 *  (`list`/`read`) to the write slice. */
export interface HostFsClient extends WriteThroughClient {
  list(rel: string): Array<{ name: string; type: "file" | "dir" }>;
  read(rel: string, offset: number, length: number): Uint8Array;
}

/** GuestFs plus the members the live adapter wraps beyond the outbound-mirror
 *  subset mirror.ts's GuestFs covers. */
export interface LiveGuestFs extends GuestFs {
  closeHandle(handle: number): unknown;
  copyFile(src: string, dst: string, failIfExists?: number): unknown;
  getFileAttributes(path: string): number;
  findFirstFile(pattern: string): { handle: number; entry: unknown };
  _resolvePath(p: string): string;
  _parentDir(p: string): string;
  _fileName(p: string): string;
  /** Drive letter → GetDriveType value for drives beyond C: and D:; what
   *  GetLogicalDrives and the Open dialog's drive list enumerate. */
  driveTypes?: Map<string, number>;
}

export interface LiveFsHandle {
  /** Persist every still-dirty file — call on guest exit / teardown so a file
   *  the program left open (installers keep the source EXE handle open) still
   *  lands on disk. */
  flush(): void;
}

const EMPTY = new Uint8Array(0);
const FILE_ATTR = 0x20; // FILE_ATTRIBUTE_ARCHIVE (what VirtualFS uses for real files)
const DRIVE_FIXED = 3; // GetDriveType

/** Where a routed guest path persists: which client + the client-relative path. */
interface Route {
  client: WriteThroughClient;
  rel: string;
}

/**
 * Wrap the vendored VirtualFS for the live two-drive filesystem. `exe` (when
 * present) is the C:\ write-through client; `host` (when present) is the Z:\ →
 * /Home live client. Returns a handle whose `flush()` drains anything still
 * dirty on either drive.
 */
export function wrapLiveFs(
  vfs: LiveGuestFs,
  clients: { exe?: WriteThroughClient; host?: HostFsClient },
): LiveFsHandle {
  const { exe, host } = clients;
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
      console.warn(`[wine] live-fs ${label} failed:`, e);
    }
  };

  // ── Z:\ (host) drive: live reads + a case map ──────────────────────────────
  // The Z: drive maps onto YoreFS root, which is case-sensitive, so every guest path
  // (lowercased by the VirtualFS) resolves to its real-case VFS rel through
  // `caseMap`, populated as directories are listed. Seeded with the drive root.
  const hostDrive = host ? { client: host, drive: makeHostDrive(vfs, host) } : null;

  const isHostPath = (norm: string): boolean => norm === "z:" || norm.startsWith("z:\\");

  // Route a normalized guest path to its persisting client + client-rel path,
  // or null (excluded win98 tree / exe alias, or a drive with no client).
  const route = (norm: string): Route | null => {
    if (hostDrive && isHostPath(norm)) {
      const rel = hostDrive.drive.relFor(norm);
      return rel === null ? null : { client: hostDrive.client, rel };
    }
    if (exe) {
      const rel = guestPathToRel(norm);
      if (rel) return { client: exe, rel };
    }
    return null;
  };

  // Replace the whole on-disk file with the entry's current bytes. Chunked to
  // stay under the client's per-round capacity; the trailing truncate only runs
  // when the file actually shrank (the backing write is a read-modify-write, so
  // a shrink would leave a stale tail) — so a new / same-size / grown save is a
  // single write (one version snapshot), not two.
  const flushPath = (norm: string): void => {
    dirty.delete(norm);
    const r = route(norm);
    if (!r) return; // excluded / no client — never persisted
    const data = vfs.files.get(norm)?.data ?? EMPTY;
    safe("write", () => {
      let prevSize = -1;
      try {
        prevSize = r.client.stat(r.rel)?.size ?? -1;
      } catch {
        prevSize = -1;
      }
      const cap = Math.max(1, r.client.capacity);
      if (data.length === 0) {
        r.client.write(r.rel, 0, EMPTY); // create / keep an empty file
      } else {
        for (let off = 0; off < data.length; off += cap) {
          r.client.write(r.rel, off, data.subarray(off, Math.min(off + cap, data.length)));
        }
      }
      if (prevSize > data.length) r.client.truncate(r.rel, data.length);
    });
  };

  // ── Read-hydration wrappers (Z:\ only — skipped when there's no host drive,
  // so the C:-only path never touches these vendored methods) ─────────────────
  if (hostDrive) {
    const hd = hostDrive.drive;
    const oFindFirst = vfs.findFirstFile.bind(vfs);
    vfs.findFirstFile = (pattern) => {
      const dir = vfs._parentDir(resolve(pattern));
      if (isHostPath(dir))
        safe("list", () => {
          hd.listDir(dir);
        });
      return oFindFirst(pattern);
    };

    const oAttrs = vfs.getFileAttributes.bind(vfs);
    vfs.getFileAttributes = (path) => {
      const norm = resolve(path);
      if (isHostPath(norm) && !vfs.files.has(norm) && !vfs.dirs.has(norm)) {
        safe("attrs", () => {
          hd.hydrateExistence(norm);
        });
      }
      return oAttrs(path);
    };
  }

  // ── Write-through wrappers (both drives) ────────────────────────────────────

  // Every open goes through createFileResult: the guest's CreateFileA/W import
  // calls it directly, and VirtualFS.createFile is `this.createFileResult(…)
  // .handle`. Wrapping createFile alone missed every guest open once the
  // engine's import moved to createFileResult: a Z: file listed by the open
  // dialog stayed an empty stub, so Winamp read Amp's songs as 0 bytes.
  const oCreate = vfs.createFileResult.bind(vfs);
  vfs.createFileResult = (path, access, creation) => {
    const norm = resolve(path);
    // Z:\ live read: an open of an existing host file pulls its real bytes into
    // the Map so the vendored read path (readFile / MapViewOfFile) sees them.
    // OPEN_EXISTING(3)/OPEN_ALWAYS(4) only — a create/truncate makes fresh bytes.
    if (hostDrive && isHostPath(norm) && (creation === 3 || creation === 4)) {
      safe("read", () => {
        hostDrive.drive.hydrateFile(norm);
      });
    }
    const existed = vfs.files.has(norm);
    const result = oCreate(path, access, creation);
    const h = result.handle;
    // Content changed (so an immediate close must persist) when the call created
    // a new file or truncated an existing one — NOT a plain open, which would
    // re-persist unchanged bytes and spam version history.
    //   1 CREATE_NEW / 4 OPEN_ALWAYS → changed only if it didn't exist
    //   2 CREATE_ALWAYS / 5 TRUNCATE_EXISTING → always truncates to empty
    //   3 OPEN_EXISTING → never
    const changed =
      creation === 2 || creation === 5 || ((creation === 1 || creation === 4) && !existed);
    if (h && changed) {
      const fh = vfs.handles.get(h >>> 0);
      if (fh) dirty.add(fh.path);
    }
    return result;
  };

  const oWrite = vfs.writeFile.bind(vfs);
  vfs.writeFile = (h, d, n) => {
    const r = oWrite(h, d, n);
    if (r.ok) {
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
    const rt = route(norm);
    if (rt) safe("remove", () => rt.client.remove(rt.rel));
    dirty.delete(norm);
    return r;
  };

  const oMove = vfs.moveFile.bind(vfs);
  vfs.moveFile = (src, dst) => {
    const nSrc = resolve(src);
    const nDst = resolve(dst);
    const r = oMove(src, dst);
    const rSrc = route(nSrc);
    const rDst = route(nDst);
    if (rSrc && rDst && rSrc.client === rDst.client) {
      safe("move", () => rSrc.client.move(rSrc.rel, rDst.rel));
    } else {
      if (rDst) flushPath(nDst); // renamed in from an excluded/other area → write dst
      if (rSrc) safe("remove", () => rSrc.client.remove(rSrc.rel)); // src no longer here → drop it
    }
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
    const rt = route(resolve(path));
    if (rt) safe("mkdir", () => rt.client.mkdir(rt.rel));
    return r;
  };

  const oRmdir = vfs.removeDirectory.bind(vfs);
  vfs.removeDirectory = (path) => {
    const r = oRmdir(path);
    const rt = route(resolve(path));
    if (rt) safe("rmdir", () => rt.client.remove(rt.rel));
    return r;
  };

  // Register the Z: drive: its root, so paths under it resolve, and its
  // drive type, so GetLogicalDrives reports it and the Open dialog lists it
  // ("[-z-]") beside C: and D:. Fixed, as Wine's own Z: is.
  if (host) {
    vfs.dirs.add("z:");
    vfs.dirs.add("z:\\");
    (vfs.driveTypes ??= new Map()).set("z", DRIVE_FIXED);
  }

  return {
    flush: () => {
      for (const p of Array.from(dirty)) flushPath(p);
    },
  };
}

/**
 * The Z:\ → VFS-root host drive: resolves case-sensitive real VFS paths for
 * the lowercased guest paths, and hydrates the vendored Map lazily from
 * `client`. `caseMap` maps a lowercase guest path (`z:\home\documents`) to its
 * real, "/"-separated VFS rel path (`Home/Documents`) relative to the VFS root;
 * the drive root maps to "" (the root itself).
 */
function makeHostDrive(vfs: LiveGuestFs, client: HostFsClient) {
  const caseMap = new Map<string, string>([
    ["z:", ""],
    ["z:\\", ""],
  ]);
  const stubs = new Set<string>(); // listed-but-not-yet-read placeholder files

  const withSlash = (dir: string): string => (dir.endsWith("\\") ? dir : dir + "\\");

  // Real VFS rel path for a DIRECTORY guest path, listing ancestors as needed to
  // fill caseMap. null if it can't be resolved (not a host path / missing chain).
  function dirRealRel(dirNorm: string): string | null {
    const known = caseMap.get(dirNorm);
    if (known !== undefined) return known;
    const parent = vfs._parentDir(dirNorm);
    if (parent === dirNorm) return null; // reached a root that wasn't seeded
    listDir(parent); // populates caseMap for dirNorm if it exists under parent
    return caseMap.get(dirNorm) ?? null;
  }

  // List a host directory through the client and inject its children into the
  // vendored Map/Set (files as read-on-open stubs) + caseMap (real case).
  function listDir(dirNorm: string): void {
    const realRel = dirRealRel(dirNorm);
    if (realRel === null) return;
    let entries: Array<{ name: string; type: "file" | "dir" }>;
    try {
      entries = client.list(realRel); // "" ⇒ /Home root (normPath("") === "/")
    } catch {
      return; // dir missing / unreadable — leave the Map as-is
    }
    vfs.dirs.add(dirNorm);
    const prefix = withSlash(dirNorm);
    for (const e of entries) {
      if (!e.name) continue;
      const lower = prefix + e.name.toLowerCase();
      caseMap.set(lower, realRel === "" ? e.name : realRel + "/" + e.name);
      if (e.type === "dir") {
        vfs.dirs.add(lower);
      } else if (!vfs.files.has(lower) || stubs.has(lower)) {
        vfs.files.set(lower, { data: EMPTY, attrs: FILE_ATTR });
        stubs.add(lower);
      }
    }
  }

  // Real VFS rel for a FILE (or a not-yet-created path): consult caseMap, else
  // list the parent, else derive from the parent's real rel + the (lowercase)
  // basename — so a brand-new save target resolves too.
  function fileRealRel(norm: string): string | null {
    const known = caseMap.get(norm);
    if (known !== undefined) return known;
    const parent = vfs._parentDir(norm);
    listDir(parent);
    const afterList = caseMap.get(norm);
    if (afterList !== undefined) return afterList;
    const parentRel = dirRealRel(parent);
    if (parentRel === null) return null;
    const base = vfs._fileName(norm);
    return parentRel === "" ? base : parentRel + "/" + base;
  }

  return {
    /** Rel path for any host guest path (existing or new), or null. */
    relFor: (norm: string): string | null => fileRealRel(norm),

    /** Populate the vendored Map for a directory before the guest enumerates it. */
    listDir,

    /** Pull an existing host file's real bytes into the Map (open time), so the
     *  vendored readFile / MapViewOfFile read live /Home content. */
    hydrateFile(norm: string): void {
      const existing = vfs.files.get(norm);
      if (existing && !stubs.has(norm)) return; // already have real bytes
      const rel = fileRealRel(norm);
      if (rel === null) return;
      const st = client.stat(rel);
      if (!st || st.type !== "file") return;
      const bytes = readAll(client, rel, st.size);
      vfs.files.set(norm, { data: bytes, attrs: FILE_ATTR });
      stubs.delete(norm);
    },

    /** Make a host path's existence visible to getFileAttributes (dir vs file). */
    hydrateExistence(norm: string): void {
      const rel = fileRealRel(norm);
      if (rel === null) return;
      const st = client.stat(rel);
      if (!st) return;
      if (st.type === "dir") vfs.dirs.add(norm);
      else if (!vfs.files.has(norm)) {
        vfs.files.set(norm, { data: EMPTY, attrs: FILE_ATTR });
        stubs.add(norm);
      }
    },
  };
}

/** Read a file whole through the client, looping under the per-round capacity so
 *  a file larger than one SAB payload still hydrates completely. */
function readAll(client: HostFsClient, rel: string, size: number): Uint8Array {
  if (size <= 0) return EMPTY;
  const cap = Math.max(1, client.capacity);
  const out = new Uint8Array(size);
  let off = 0;
  while (off < size) {
    const chunk = client.read(rel, off, Math.min(cap, size - off));
    if (!chunk.length) break; // short read — stop rather than spin
    out.set(chunk.subarray(0, Math.min(chunk.length, size - off)), off);
    off += chunk.length;
  }
  return off === size ? out : out.subarray(0, off);
}

/**
 * Back-compat: the C:\-only write-through (the original #660 shape). Equivalent
 * to wrapLiveFs with just the exe drive.
 */
export function wrapVfsWriteThrough(vfs: LiveGuestFs, client: WriteThroughClient): LiveFsHandle {
  return wrapLiveFs(vfs, { exe: client });
}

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
  list(rel: string): Array<{ name: string; type: "file" | "dir" }>;
}

/** The read+write client the Z:\ (host) drive drives — adds the live read to
 *  the write slice. */
export interface HostFsClient extends WriteThroughClient {
  read(rel: string, offset: number, length: number): Uint8Array;
}

/** GuestFs plus the members the live adapter wraps beyond the outbound-mirror
 *  subset mirror.ts's GuestFs covers. */
export interface LiveGuestFs extends GuestFs {
  closeHandle(handle: number): unknown;
  copyFile(src: string, dst: string, failIfExists?: number | boolean): unknown;
  getFileAttributes(path: string): number;
  findFirstFile(pattern: string): { handle: number; entry: unknown };
  _resolvePath(p: string): string;
  _parentDir(p: string): string;
  _fileName(p: string): string;
  /** What SHFileOperation finds at a path: "file", "dir" or "". */
  _shellPathKind(p: string): string;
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
const CREATE_NEW = 1; // CreateFile's disposition
const ERROR_READ_FAULT = 30;
const ERROR_FILE_EXISTS = 80;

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
  // guest. What the guest is then told is each caller's: an operation that
  // takes something away afterwards needs to know.
  const safe = (label: string, fn: () => void): boolean => {
    try {
      fn();
      return true;
    } catch (e) {
      console.warn(`[wine] live-fs ${label} failed:`, e);
      return false;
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
  // False when it could not be written: it then stays dirty, and is tried again
  // at the next close and at the end.
  const flushPath = (norm: string): boolean => {
    dirty.delete(norm);
    const r = route(norm);
    if (!r) return true; // excluded / no client — never persisted
    const data = vfs.files.get(norm)?.data ?? EMPTY;
    const put = (): void => {
      let prevSize = -1;
      const prev = statAt(r);
      if (prev?.type === "dir") throw new Error(`a folder is in the way: ${r.rel}`);
      if (prev) prevSize = prev.size;
      const cap = Math.max(1, r.client.capacity);
      if (data.length === 0) {
        r.client.write(r.rel, 0, EMPTY); // create / keep an empty file
      } else {
        for (let off = 0; off < data.length; off += cap) {
          r.client.write(r.rel, off, data.subarray(off, Math.min(off + cap, data.length)));
        }
      }
      if (prevSize > data.length) r.client.truncate(r.rel, data.length);
    };
    const written = safe("write", () => {
      try {
        put();
      } catch (e) {
        // The shell's copy makes folders that only the guest knows of.
        if (!makeParents(r)) throw e;
        put();
      }
    });
    if (!written) dirty.add(norm);
    return written;
  };

  const statAt = (r: Route): ReturnType<WriteThroughClient["stat"]> => {
    try {
      return r.client.stat(r.rel);
    } catch {
      return null;
    }
  };

  // Whether a folder on the way to `r` was missing and is there now.
  const makeParents = (r: Route): boolean => {
    let made = false;
    for (let at = r.rel.indexOf("/"); at > 0; at = r.rel.indexOf("/", at + 1)) {
      const dir = r.rel.slice(0, at);
      try {
        if (r.client.stat(dir)) continue;
        r.client.mkdir(dir);
        made = true;
      } catch {
        return false;
      }
    }
    return made;
  };

  // What the desktop has at a guest path now. The guest's own Map can be behind
  // it: C:\ was read when the program started, Z:\ when it was last listed.
  const onDesktop = (norm: string): "file" | "dir" | null => {
    const r = route(norm);
    return (r && statAt(r)?.type) ?? null;
  };

  // Whether a name the guest takes for free is taken on the desktop.
  const takenUnseen = (norm: string): boolean =>
    !vfs.files.has(norm) && !vfs.dirs.has(norm) && onDesktop(norm) !== null;

  // Have a file's bytes in the Map before they are copied or moved off. Those
  // of a Z:\ file are the desktop's, unless the guest has it open or has
  // written to it. False when they cannot be had.
  const fetched = (norm: string): boolean => {
    if (!hostDrive || !isHostPath(norm)) return true;
    const { drive } = hostDrive;
    if (!drive.isUnread(norm)) {
      if (dirty.has(norm)) return true;
      for (const h of vfs.handles.values()) if (h.path === norm && !h.closed) return true;
    }
    return safe("read", () => {
      drive.fetchFile(norm);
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

    const oKind = vfs._shellPathKind.bind(vfs);
    vfs._shellPathKind = (path) => {
      vfs.getFileAttributes(path); // (for what it brings in)
      return oKind(path);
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
      // Opened all the same it would read as empty, and be saved as that.
      if (hostDrive.drive.isUnread(norm)) return { handle: 0, error: ERROR_READ_FAULT };
    }
    if (creation === CREATE_NEW && takenUnseen(norm))
      return { handle: 0, error: ERROR_FILE_EXISTS };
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
      if (fh) {
        dirty.add(fh.path);
        hostDrive?.drive.own(fh.path);
      }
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

  // The desktop's file goes only where the guest's delete is one of a file:
  // `remove` takes a folder too, with all that is in it.
  const oDelete = vfs.deleteFile.bind(vfs);
  vfs.deleteFile = (path) => {
    const norm = resolve(path);
    const deleted = Boolean(oDelete(path));
    if (deleted) dirty.delete(norm);
    const rt = route(norm);
    if (!rt || onDesktop(norm) !== "file") return deleted;
    safe("remove", () => rt.client.remove(rt.rel));
    return true;
  };

  // A file is taken from the desktop only once it is written at its new place.
  const oMove = vfs.moveFile.bind(vfs);
  vfs.moveFile = (src, dst) => {
    const nSrc = resolve(src);
    const nDst = resolve(dst);
    if (nSrc === nDst) return oMove(src, dst); // another case, which is not kept
    vfs.getFileAttributes(src); // (a Z:\ file not listed so far)
    if (!vfs.files.has(nSrc) || onDesktop(nDst) === "dir") return false;
    const rSrc = route(nSrc);
    const rDst = route(nDst);
    if (
      rSrc &&
      rDst &&
      rSrc.client === rDst.client &&
      !dirty.has(nSrc) && // unwritten bytes are not there to be moved
      safe("move", () => rSrc.client.move(rSrc.rel, rDst.rel))
    ) {
      dirty.delete(nDst);
      hostDrive?.drive.renamed(nSrc, nDst);
      return oMove(src, dst);
    }
    if (!fetched(nSrc)) return false;
    const was = vfs.files.get(nDst);
    const wasDirty = dirty.has(nDst);
    if (!oMove(src, dst)) return false;
    if (!flushPath(nDst)) {
      oMove(dst, src);
      if (was) vfs.files.set(nDst, was);
      if (!wasDirty) dirty.delete(nDst);
      return false;
    }
    dirty.delete(nSrc);
    hostDrive?.drive.own(nDst);
    // What moves to where nothing is kept (C:\WINDOWS, C:\TEMP) stays here too.
    if (rSrc && rDst) safe("remove", () => rSrc.client.remove(rSrc.rel));
    return true;
  };

  // A copy that could not be written is none: the original may go next.
  const oCopy = vfs.copyFile.bind(vfs);
  vfs.copyFile = (src, dst, failIfExists) => {
    const nDst = resolve(dst);
    if (!fetched(resolve(src)) || (failIfExists && takenUnseen(nDst))) return false;
    const was = vfs.files.get(nDst);
    const wasDirty = dirty.has(nDst);
    if (!oCopy(src, dst, failIfExists)) return false;
    if (!flushPath(nDst)) {
      if (was) vfs.files.set(nDst, was);
      else vfs.files.delete(nDst);
      if (!wasDirty) dirty.delete(nDst);
      return false;
    }
    hostDrive?.drive.own(nDst);
    return true;
  };

  const oMkdir = vfs.createDirectory.bind(vfs);
  vfs.createDirectory = (path) => {
    const r = oMkdir(path);
    const rt = route(resolve(path));
    if (rt) safe("mkdir", () => rt.client.mkdir(rt.rel));
    return r;
  };

  // An empty one only, as RemoveDirectory has it: the desktop's `remove` takes
  // what is inside too, and the guest may not know of it.
  const isEmpty = (r: Route): boolean => {
    try {
      return r.client.list(r.rel).length === 0;
    } catch {
      return false;
    }
  };
  const oRmdir = vfs.removeDirectory.bind(vfs);
  vfs.removeDirectory = (path) => {
    const norm = resolve(path);
    vfs.getFileAttributes(path); // (a Z:\ folder not listed so far)
    const rt = onDesktop(norm) === "dir" ? route(norm) : null;
    if (rt && !isEmpty(rt)) return false;
    const removed = oRmdir(path);
    if (removed && rt) safe("rmdir", () => rt.client.remove(rt.rel));
    return removed;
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

  // A host file's bytes as they are now. Throws when they cannot be read.
  function fetchFile(norm: string): void {
    const rel = fileRealRel(norm);
    if (rel === null) return;
    if (client.stat(rel)?.type !== "file") {
      // Gone since it was listed. What the guest read of it, it may keep.
      if (stubs.delete(norm)) vfs.files.delete(norm);
      return;
    }
    const data = readAll(client, rel);
    vfs.files.set(norm, { data, attrs: vfs.files.get(norm)?.attrs ?? FILE_ATTR });
    stubs.delete(norm);
  }

  return {
    /** Rel path for any host guest path (existing or new), or null. */
    relFor: (norm: string): string | null => fileRealRel(norm),

    /** Populate the vendored Map for a directory before the guest enumerates it. */
    listDir,

    /** Pull an existing host file's real bytes into the Map (open time), so the
     *  vendored readFile / MapViewOfFile read live /Home content. */
    hydrateFile(norm: string): void {
      if (vfs.files.has(norm) && !stubs.has(norm)) return; // already have real bytes
      fetchFile(norm);
    },

    fetchFile,

    /** Whether the Map has only the name of a file, and no bytes. */
    isUnread: (norm: string): boolean => stubs.has(norm) && vfs.files.has(norm),

    /** What the guest put at a path is no placeholder. */
    own(norm: string): void {
      stubs.delete(norm);
    },

    /** A file moved within the drive, its bytes read or not. */
    renamed(src: string, dst: string): void {
      if (stubs.delete(src)) stubs.add(dst);
      else stubs.delete(dst);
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

/** Read a file whole through the client, a round's capacity at a time, until it
 *  gives no more: a size that was noted down may be an old one. */
function readAll(client: HostFsClient, rel: string): Uint8Array {
  const cap = Math.max(1, client.capacity);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = client.read(rel, size, cap);
    if (!part.length) break;
    parts.push(part);
    size += part.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * Back-compat: the C:\-only write-through (the original #660 shape). Equivalent
 * to wrapLiveFs with just the exe drive.
 */
export function wrapVfsWriteThrough(vfs: LiveGuestFs, client: WriteThroughClient): LiveFsHandle {
  return wrapLiveFs(vfs, { exe: client });
}

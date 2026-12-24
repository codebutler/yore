// The Wine⇄YoreFS live-filesystem adapter (#660) — the pure, DOM-free half of
// the worker runner's guest filesystem. Two drives ride the same
// SharedArrayBuffer/servicer substrate TIC-80 and ScummVM use (a SyncVfsClient
// per drive, sdk/system/kernel/futex.ts, over sdk/lib/wasm-fs/internal/vfs-backing.ts):
//
//   • C:\  = the exe's Yore folder. Every guest mutation persists straight to
//     YoreFS. READS stay the importSiblings boot seed — Wine's guest FS is the
//     vendored Map-based VirtualFS (vendor/berrry-wine/lib/filesystem.js) whose
//     read path (findFirstFile's basename/8.3/DX-CD fallbacks, MapViewOfFile
//     reading entry.data directly, RCT's natural-sort enumeration) is fragile
//     Win32 emulation we can't verify across the whole game matrix headless.
//     The seed is not the whole folder, nor its present state, so what the guest
//     is about to replace, copy or remove is looked up on the desktop first.
//
//   • Z:\  = the user's home folder at its VFS path (Z:\Home\…), browsable LIVE
//     (like real Wine's Z: → the unix root). On demand the adapter lists / stats
//     / reads through the client and injects the results into the vendored Map,
//     so that same read path runs against real bytes. Writes persist through the
//     VFS, whose own policy decides writability — a guest is no more and no
//     less restricted than a native Yore app.
//
// YoreFS is CASE-SENSITIVE ("Home/Documents") while the VirtualFS lowercases
// every path, so `desktopNames` finds the real name of each path by listing.
//
// Pure/bun-testable: no DOM — just method-wrapping over the GuestFs surface +
// a small synchronous client interface. C: path mapping (guest `c:\sub\f` ⇄ rel
// `sub/f`, MIRROR_EXCLUDE win98-tree/exe-alias filter) is shared with mirror.ts.

import type { ReplaceAnswer } from "../../sdk/system/kernel/futex.ts";
import { guestPathToRel, type GuestFs } from "./mirror.ts";
import { isCode } from "./pe.ts";
import type { UnsavedFile } from "./worker/protocol.ts";

type Listing = Array<{ name: string; type: "file" | "dir" }>;

/** The synchronous slice of futex.ts's SyncVfsClient a drive works through.
 *  Each op blocks the worker on Atomics.wait while the main-thread servicer
 *  asks the async VFS, and throws on a non-zero status. `capacity` is the
 *  per-round byte ceiling (larger transfers are chunked). Rel paths are mount-
 *  relative to what the servicer's vfsSyncBacking is confined to. */
export interface DriveClient {
  readonly capacity: number;
  stat(rel: string): { type: "file" | "dir"; size: number } | null;
  list(rel: string): Listing;
  read(rel: string, offset: number, length: number): Uint8Array;
  write(rel: string, offset: number, bytes: Uint8Array): unknown;
  truncate(rel: string, size: number): unknown;
  remove(rel: string): unknown;
  mkdir(rel: string): unknown;
  move(src: string, dst: string): unknown;
  /** Saves what `write` and `truncate` made of a file, all of it or nothing. */
  sync(): unknown;
  /** Moves an item to the Trash, a folder with all that is in it. False where
   *  there is no Trash for it. */
  throwAway(rel: string): boolean;
  /** Asks the user whether the file there may be replaced. */
  mayReplace(rel: string): ReplaceAnswer;
}

/** GuestFs plus the members the live adapter wraps beyond the outbound-mirror
 *  subset mirror.ts's GuestFs covers. */
export interface LiveGuestFs extends GuestFs {
  closeHandle(handle: number): boolean;
  /** 0, or the Win32 error. */
  flushFileBuffers(handle: number): number;
  /** 0, or the Win32 error. */
  setEndOfFileResult(handle: number): number;
  copyFile(src: string, dst: string, failIfExists?: number | boolean): boolean;
  /** MoveFile: 0, or the Win32 error (183 where the new name is taken and is not
   *  to be replaced). It moves through `moveFile`. */
  moveFileResult(src: string, dst: string, replace: boolean): number;
  getFileAttributes(path: string): number;
  findFirstFile(pattern: string): { handle: number; entry: unknown };
  /** SHFileOperation (1 move, 2 copy, 3 delete, 4 rename): 0, or the shell's
   *  error. It goes through the methods below it here, and `moveFile`,
   *  `copyFile` and `deleteFile`. */
  shellFileOperation(func: number, from: string[], to: string[], flags: number): number;
  _shellPathKind(p: string): string;
  _shellPathChildren(p: string): { files: string[]; dirs: string[] };
  _shellExpandSource(p: string, filesOnly: boolean): string[] | null;
  _shellCopyPath(src: string, dst: string, recursive: boolean): number;
  _shellDeletePath(p: string, recursive: boolean): number;
  _shellMovePath(src: string, dst: string, recursive: boolean): number;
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
   *  lands on disk. Gives those that could not be saved. */
  flush(): UnsavedFile[];
  /** What is at `rel` on C:\, or in it, was changed on the desktop: the guest's
   *  copy of it is an old one. */
  changed(rel: string): void;
}

const EMPTY = new Uint8Array(0);
const FILE_ATTR = 0x20; // FILE_ATTRIBUTE_ARCHIVE (what VirtualFS uses for real files)
const DRIVE_FIXED = 3; // GetDriveType
const WRITES = 0x50000006; // GENERIC_ALL, GENERIC_WRITE, FILE_APPEND_DATA, FILE_WRITE_DATA
// CreateFile's dispositions
const CREATE_NEW = 1;
const CREATE_ALWAYS = 2;
const OPEN_EXISTING = 3;
const OPEN_ALWAYS = 4;
const TRUNCATE_EXISTING = 5;
// Win32 errors
const ERROR_ACCESS_DENIED = 5;
const ERROR_WRITE_FAULT = 29;
const ERROR_READ_FAULT = 30;
const ERROR_FILE_EXISTS = 80;
const ERROR_ALREADY_EXISTS = 183;
const DE_FAILED = 0x402; // SHFileOperation's "an unknown error occurred"
const DE_OPCANCELLED = 0x75; // the user said no
const FO_DELETE = 3;
const FOF_NOCONFIRMATION = 0x10;
const FOF_ALLOWUNDO = 0x40;
const FOF_FILESONLY = 0x80;
const FOF_NORECURSION = 0x1000;
/** How long a folder's listing is trusted for the names in it. */
const LISTING_MS = 2000;

/** Where a routed guest path persists: which client + the client-relative path. */
interface Route {
  client: DriveClient;
  rel: string;
}

interface Drive {
  client: DriveClient;
  names: ReturnType<typeof desktopNames>;
}

/**
 * Wrap the vendored VirtualFS for the live two-drive filesystem. `exe` (when
 * present) is the C:\ write-through client; `host` (when present) is the Z:\ →
 * /Home live client. Returns a handle whose `flush()` drains anything still
 * dirty on either drive.
 *
 * The guest's file table (`vfs.files`, `vfs.dirs`) can be behind the desktop:
 * C:\ was read when the program started, and not all of it, and Z:\ when it was
 * last listed. So three rules hold for everything here:
 *   • what the guest does not know is looked up, never taken for free;
 *   • what cannot be looked up is an error, never "there is none";
 *   • nothing is taken from the desktop, and no success told, before the
 *     desktop has what takes its place.
 */
export function wrapLiveFs(
  vfs: LiveGuestFs,
  clients: { exe?: DriveClient; host?: DriveClient },
): LiveFsHandle {
  const { exe, host } = clients;
  const dirty = new Set<string>(); // normalized guest paths pending persist
  // Files opened for writing: a digest of the bytes when guest and desktop last had
  // the same. A program that writes through a mapped view changes the bytes and
  // calls nothing here.
  const same = new Map<string, number>();
  const stubs = new Set<string>(); // Z:\ files known by name only, not read yet
  const stale = new Set<string>(); // C:\ files changed on the desktop since they were read
  const withheld = new Set<string>(); // C:\ files known by name only (`byName`)
  let calls = 0;
  // What the shell operation under way was told, and what came of it.
  let shell: { toTrash: boolean; mayReplace: boolean; cancelled: boolean } | null = null;
  const exeDrive: Drive | null = exe ? { client: exe, names: desktopNames(exe) } : null;
  const hostDrive: Drive | null = host ? { client: host, names: desktopNames(host) } : null;

  const resolve = (p: string): string => {
    try {
      return vfs._resolvePath(p);
    } catch {
      return p.toLowerCase().replace(/\//g, "\\");
    }
  };

  // The desktop failing (quota, a racing eject, a neighbor gone) must not crash
  // the guest: the operation is one that failed.
  const attempt = (label: string, fn: () => boolean): boolean => {
    try {
      return fn();
    } catch (e) {
      console.warn(`[wine] live-fs ${label} failed:`, e);
      return false;
    }
  };
  const safe = (label: string, fn: () => void): boolean =>
    attempt(label, () => {
      fn();
      return true;
    });

  // What a program may load was looked at before it started (`mayStart`), and code
  // that came to C:\ later is not given to it. A call that copies, moves or removes
  // such a file has it in the Map by its name for as long as it runs; its bytes go
  // from place to place on the desktop.
  const byName = <T>(call: () => T): T => {
    calls++;
    try {
      return call();
    } finally {
      if (--calls === 0) {
        for (const norm of withheld) {
          vfs.files.delete(norm);
          exeDrive?.names.put(relOf(norm) ?? "");
        }
        withheld.clear();
      }
    }
  };

  const isHostPath = (norm: string): boolean => norm === "z:" || norm.startsWith("z:\\");
  const isKnown = (norm: string): boolean => vfs.files.has(norm) || vfs.dirs.has(norm);
  // The lowercase "/"-separated path within its drive; null for what the guest
  // alone has.
  const relOf = (norm: string): string | null =>
    isHostPath(norm) || norm.length <= 3 ? norm.slice(3).replace(/\\/g, "/") : guestPathToRel(norm);

  // Route a normalized guest path to its persisting client + client-rel path,
  // or null for one that is not kept (excluded win98 tree / exe alias, or a
  // drive with no client). Throws when the desktop's name for it cannot be told.
  const route = (norm: string): Route | null => {
    const drive = isHostPath(norm) ? hostDrive : norm.startsWith("c:") ? exeDrive : null;
    const lower = relOf(norm);
    if (!drive || lower === null) return null;
    const rel = drive.names.find(lower);
    if (rel === null) throw new Error(`cannot tell what the desktop has at ${norm}`);
    return { client: drive.client, rel };
  };

  // What the desktop has at a guest path now.
  const look = (norm: string): "file" | "dir" | "unknown" | null => {
    let there: "file" | "dir" | "unknown" | null = "unknown";
    safe("look", () => {
      const r = route(norm);
      there = r && (r.client.stat(r.rel)?.type ?? null);
    });
    return there;
  };

  // Whether C:\ has nothing there, by a listing. Programs ask for a great many
  // files that are not there, and a look at each takes a round of its own.
  const lacks = (norm: string): boolean => {
    const lower = norm.startsWith("c:") ? relOf(norm) : null;
    return !exeDrive || lower === null || exeDrive.names.lacks(lower);
  };

  // Make the folders on the way to `r` that only the guest knows so far.
  const makeParents = (r: Route): void => {
    for (let at = r.rel.indexOf("/"); at > 0; at = r.rel.indexOf("/", at + 1)) {
      const dir = r.rel.slice(0, at);
      if (!r.client.stat(dir)) r.client.mkdir(dir);
    }
  };

  const note = (norm: string, data: Uint8Array): void => {
    same.set(norm, digest(data));
  };
  /** Whether the guest has bytes of a file that the desktop was not given. */
  const isChanged = (norm: string): boolean => {
    if (dirty.has(norm)) return true;
    const data = same.has(norm) && vfs.files.get(norm)?.data;
    if (!data || digest(data) === same.get(norm)) return false;
    dirty.add(norm);
    return true;
  };

  // Replace the whole on-disk file. The bytes go over in rounds of the client's
  // capacity, and `sync` saves them in one write: when that fails, or the program is
  // ended before it, the desktop has the old file.
  const writeWhole = (r: Route, data: Uint8Array): void => {
    const there = r.client.stat(r.rel);
    if (there?.type === "dir") throw new Error(`a folder is in the way: ${r.rel}`);
    if (!there) makeParents(r);
    const cap = Math.max(1, r.client.capacity);
    if (data.length === 0) {
      r.client.write(r.rel, 0, EMPTY); // create / keep an empty file
    } else {
      for (let off = 0; off < data.length; off += cap) {
        r.client.write(r.rel, off, data.subarray(off, Math.min(off + cap, data.length)));
      }
    }
    // (Asked again, as a size noted down before may have been an old one.)
    if (there && (r.client.stat(r.rel)?.size ?? 0) > data.length)
      r.client.truncate(r.rel, data.length);
    r.client.sync();
  };

  // Give the desktop the entry's current bytes. False when they could not be
  // written: the file then stays dirty, and is tried again at the next close and at
  // the end.
  const flushPath = (norm: string): boolean => {
    dirty.delete(norm);
    const entry = vfs.files.get(norm);
    if (!entry) return true; // deleted or moved off while it was open
    const written = safe("write", () => {
      const r = route(norm);
      if (!r) return;
      const { data } = entry;
      writeWhole(r, data);
      note(norm, data);
    });
    if (!written) dirty.add(norm);
    return written;
  };

  // Have a file's bytes in the Map as the desktop has them now. Throws when
  // they cannot be read. With `dataOnly`, code the guest does not have stays out,
  // and is what this gives back.
  const fetchFile = (
    norm: string,
    toWrite = same.has(norm),
    dataOnly = false,
  ): Uint8Array | null => {
    const r = route(norm);
    if (!r) return null;
    const there = r.client.stat(r.rel);
    if (there?.type === "file") {
      const data = readAll(r.client, r.rel);
      const entry = vfs.files.get(norm);
      if (dataOnly && isCode(data)) {
        const isGiven = entry && !withheld.has(norm) && digest(entry.data) === digest(data);
        if (!isGiven) return data;
      }
      stale.delete(norm);
      if (entry) {
        entry.data = data;
        entry._capacityData = undefined; // the engine's room for the old bytes to grow
      } else {
        vfs.files.set(norm, { data, attrs: FILE_ATTR });
      }
      stubs.delete(norm);
      withheld.delete(norm);
      if (toWrite) note(norm, data);
      return null;
    }
    // Gone since it was listed. What the guest read of it, it may keep.
    if (stubs.delete(norm) || withheld.delete(norm)) vfs.files.delete(norm);
    if (there) vfs.dirs.add(norm);
    return null;
  };

  // Before a file is opened, copied or moved off: the Map's bytes count only
  // where the guest has written to them. (Open handles see the new ones.)
  const refresh = (norm: string, toWrite?: boolean, dataOnly?: boolean): Uint8Array | null =>
    isChanged(norm) ? null : fetchFile(norm, toWrite, dataOnly);

  // Before a file is opened or written to: 0, or the Win32 error. Access is denied to
  // code on C:\ that the guest does not have.
  const refreshData = (norm: string, toWrite?: boolean): number => {
    try {
      return refresh(norm, toWrite, !isHostPath(norm)) ? ERROR_ACCESS_DENIED : 0;
    } catch (e) {
      console.warn("[wine] live-fs read failed:", e);
      return ERROR_READ_FAULT;
    }
  };

  // Before a file is copied or moved off by its bytes. Gives those of code the guest
  // does not get.
  const refreshSource = (norm: string): Uint8Array | null => {
    const late = refresh(norm, undefined, !isHostPath(norm));
    if (late && !vfs.files.has(norm)) knowByName(norm);
    return late;
  };

  const knowByName = (norm: string): void => {
    vfs.files.set(norm, { data: EMPTY, attrs: FILE_ATTR });
    (isHostPath(norm) ? stubs : withheld).add(norm);
  };

  // Make known to the guest what is at a path: a folder, a Z:\ file by its name,
  // a C:\ one with its bytes (a plain open of those does not read them), code by its
  // name (so only within `byName`).
  const bringIn = (norm: string, type: "file" | "dir"): void => {
    if (type === "dir") {
      vfs.dirs.add(norm);
    } else if (vfs.files.has(norm)) {
      return;
    } else if (isHostPath(norm) || fetchFile(norm, undefined, true)) {
      knowByName(norm);
    }
  };

  // List a folder through the client and bring in all that is in it. Throws
  // when it cannot be listed.
  const listDir = (dir: string): void => {
    const r = route(dir);
    if (!r) return;
    const entries = r.client.list(r.rel);
    (isHostPath(dir) ? hostDrive : exeDrive)?.names.learn(relOf(dir) ?? "", r.rel, entries);
    vfs.dirs.add(dir);
    const prefix = dir.endsWith("\\") ? dir : dir + "\\";
    const listed = new Set<string>();
    for (const e of entries) {
      const norm = prefix + e.name.toLowerCase();
      if (!e.name || relOf(norm) === null) continue;
      listed.add(norm);
      bringIn(norm, e.type);
    }
    for (const stub of stubs) {
      if (vfs._parentDir(stub) !== dir || listed.has(stub)) continue;
      stubs.delete(stub);
      vfs.files.delete(stub);
    }
  };

  const lookIn = (norm: string): void => {
    if (isKnown(norm)) return;
    const there = look(norm);
    if (there && there !== "unknown")
      safe("read", () => {
        bringIn(norm, there);
      });
  };

  // ── What the guest asks about ───────────────────────────────────────────────
  // On C:\ it is told of what it was not given when it asks for it by name, or it
  // would take the name for free and write over the file. (A listing there still
  // shows what the guest knows.)

  const oFindFirst = vfs.findFirstFile.bind(vfs);
  vfs.findFirstFile = (pattern) => {
    const norm = resolve(pattern);
    const dir = vfs._parentDir(norm);
    if (isHostPath(dir))
      safe("list", () => {
        listDir(dir);
      });
    else if (!/[*?]/.test(norm) && !isKnown(norm) && !lacks(norm)) {
      const there = look(norm);
      if (there === "dir") vfs.dirs.add(norm);
      if (there === "file") return findUngiven(pattern, norm);
    }
    return oFindFirst(pattern);
  };

  // Its name and size, without its bytes, which may be many: most who ask want to
  // know whether it is there. It is in the Map for the question alone, so nobody
  // takes it for an empty file.
  const findUngiven = (pattern: string, norm: string): { handle: number; entry: unknown } => {
    safe("look", () => {
      const r = route(norm);
      const size = r ? r.client.stat(r.rel)?.size : undefined;
      if (size !== undefined) vfs.files.set(norm, { data: EMPTY, attrs: FILE_ATTR, _size: size });
    });
    try {
      return oFindFirst(pattern);
    } finally {
      vfs.files.delete(norm);
    }
  };

  const oAttrs = vfs.getFileAttributes.bind(vfs);
  vfs.getFileAttributes = (path) => {
    const norm = resolve(path);
    if (isHostPath(norm)) lookIn(norm);
    else if (!isKnown(norm) && !lacks(norm)) {
      const there = look(norm);
      if (there === "file") return FILE_ATTR; // (as with findUngiven)
      if (there === "dir") vfs.dirs.add(norm);
    }
    return oAttrs(path);
  };

  // ── Write-through wrappers (both drives) ────────────────────────────────────

  // Every open goes through createFileResult: the guest's CreateFileA/W import
  // calls it directly, and VirtualFS.createFile is `this.createFileResult(…)
  // .handle`. Wrapping createFile alone missed every guest open once the
  // engine's import moved to createFileResult: a Z: file listed by the open
  // dialog stayed an empty stub, so Winamp read Amp's songs as 0 bytes.
  const oCreate = vfs.createFileResult.bind(vfs);
  vfs.createFileResult = (path, access, creation) => {
    const norm = resolve(path);
    // An open of a file that is there needs its bytes in the Map, for the
    // vendored read path (readFile / MapViewOfFile) to see them, and the bytes
    // of now, as a program saves what it read. On C:\ games open and probe for a
    // great many files, so there a plain open to read makes do with what the
    // guest has, while that is not known to be an old copy.
    const opens =
      creation === OPEN_EXISTING || creation === OPEN_ALWAYS || creation === TRUNCATE_EXISTING;
    const toWrite = (access & WRITES) !== 0;
    const isGiven = isKnown(norm);
    const onHost = isHostPath(norm);
    // (A file that OPEN_ALWAYS takes for missing would be written over.)
    const needed = isGiven ? toWrite || stale.has(norm) : creation === OPEN_ALWAYS || !lacks(norm);
    if (opens && (onHost || needed)) {
      // Opened all the same it would read as empty, and be saved as that.
      const error = refreshData(norm, toWrite || undefined);
      // (What it has of a file that is other code by now, it may go on reading.)
      const readsItsOwn = error === ERROR_ACCESS_DENIED && isGiven && !toWrite;
      if (error && !readsItsOwn) return { handle: 0, error };
    }
    if (creation === CREATE_NEW && !isKnown(norm)) {
      const there = look(norm);
      if (there)
        return { handle: 0, error: there === "unknown" ? ERROR_READ_FAULT : ERROR_FILE_EXISTS };
    }
    const existed = vfs.files.has(norm);
    const result = oCreate(path, access, creation);
    const h = result.handle;
    // Content changed (so an immediate close must persist) when the call created
    // a new file or truncated an existing one — NOT a plain open, which would
    // re-persist unchanged bytes and spam version history.
    const changed =
      creation === CREATE_ALWAYS ||
      creation === TRUNCATE_EXISTING ||
      ((creation === CREATE_NEW || creation === OPEN_ALWAYS) && !existed);
    const fh = h && changed ? vfs.handles.get(h >>> 0) : null;
    if (fh) {
      dirty.add(fh.path);
      stubs.delete(fh.path); // the guest's own bytes, not a placeholder
    }
    return result;
  };

  // A save writes the whole file, so the first change to an open one is made to
  // the bytes the desktop has now, not to those of when it was opened.
  // Gives 0, or the Win32 error.
  const renew = (h: number): number => {
    const fh = vfs.handles.get(h >>> 0);
    if (!fh || fh.closed || !vfs.files.has(fh.path)) return 0; // (the engine answers)
    return refreshData(fh.path);
  };

  const oWrite = vfs.writeFile.bind(vfs);
  vfs.writeFile = (h, d, n) => {
    const error = renew(h);
    if (error) return { ok: false, bytesWritten: 0, error };
    const r = oWrite(h, d, n);
    if (r.ok) {
      const fh = vfs.handles.get(h >>> 0);
      if (fh) dirty.add(fh.path);
    }
    return r;
  };

  const oSetEnd = vfs.setEndOfFileResult.bind(vfs);
  vfs.setEndOfFileResult = (h) => {
    const error = renew(h) || oSetEnd(h);
    const fh = error ? null : vfs.handles.get(h >>> 0);
    if (fh) dirty.add(fh.path);
    return error;
  };

  const flushed = (h: number): boolean => {
    const fh = vfs.handles.get(h >>> 0);
    return !fh || !isChanged(fh.path) || flushPath(fh.path);
  };

  // A program that asks whether its file was saved asks here.
  const oFlush = vfs.flushFileBuffers.bind(vfs);
  vfs.flushFileBuffers = (h) => oFlush(h) || (flushed(h) ? 0 : ERROR_WRITE_FAULT);

  const oClose = vfs.closeHandle.bind(vfs);
  vfs.closeHandle = (h) => {
    const saved = flushed(h);
    return oClose(h) && saved;
  };

  // One rule for every move: what the desktop has does not go to where nothing is
  // kept (C:\WINDOWS, C:\TEMP, or C:\ as a whole when the program has no folder
  // to write to). It would end with the program, so the move is refused.
  const wouldEnd = (from: string, to: string): boolean =>
    route(from) !== null && route(to) === null && look(from) !== null;

  // Whether what the desktop has at `r` may be replaced. The shell asks, unless
  // it was told not to; elsewhere a program has said so itself.
  const mayReplace = (r: Route | null): boolean => {
    if (!r || !shell || shell.mayReplace || r.client.stat(r.rel)?.type !== "file") return true;
    const answer = r.client.mayReplace(r.rel);
    if (answer === "all") shell.mayReplace = true;
    if (answer === "no") shell.cancelled = true;
    return answer !== "no";
  };

  // The desktop's file goes only where the guest's delete is one of a file:
  // `remove` takes a folder too, with all that is in it.
  const oDelete = vfs.deleteFile.bind(vfs);
  vfs.deleteFile = (path) =>
    attempt("remove", () => {
      const norm = resolve(path);
      const r = route(norm);
      const there = r?.client.stat(r.rel)?.type === "file";
      if (r && there) r.client.remove(r.rel);
      const deleted = Boolean(oDelete(path));
      if (deleted) {
        dirty.delete(norm);
        same.delete(norm);
        stubs.delete(norm);
        withheld.delete(norm);
      }
      return deleted || there;
    });

  // A file is taken from the desktop only once it is written at its new place.
  const oMove = vfs.moveFile.bind(vfs);
  vfs.moveFile = (src, dst) => {
    const from = resolve(src);
    const to = resolve(dst);
    if (from === to) return oMove(src, dst); // another case, which is not kept
    return byName(() =>
      attempt("move", () => {
        lookIn(from);
        if (wouldEnd(from, to)) return false;
        const rFrom = route(from);
        const rTo = route(to);
        const there = rTo?.client.stat(rTo.rel);
        if (!vfs.files.has(from) || there?.type === "dir" || !mayReplace(rTo)) return false;
        // The desktop moves it, where it can. Not onto another file: that one is
        // written over, which leaves it its version history.
        const whole =
          rFrom &&
          rTo &&
          !there &&
          rFrom.client === rTo.client &&
          !isChanged(from) && // unwritten bytes are not there to be moved
          rFrom.client.stat(rFrom.rel)?.type === "file" &&
          safe("move", () => rFrom.client.move(rFrom.rel, rTo.rel));
        if (whole) {
          if (!oMove(src, dst)) return false;
          dirty.delete(to);
          const digestThen = same.get(from);
          if (digestThen === undefined) same.delete(to);
          else same.set(to, digestThen);
          for (const nameOnly of [stubs, withheld]) {
            if (nameOnly.delete(from)) nameOnly.add(to);
            else nameOnly.delete(to);
          }
        } else {
          const late = refreshSource(from);
          const written = writtenAs(
            to,
            () => oMove(src, dst),
            () => oMove(dst, src),
            late,
          );
          if (!written) return false;
          dirty.delete(from);
          withheld.delete(from);
          if (rFrom && rTo)
            safe("remove", () => {
              if (rFrom.client.stat(rFrom.rel)?.type === "file") rFrom.client.remove(rFrom.rel);
            });
        }
        same.delete(from);
        // What an open handle writes from now on belongs to the new name.
        for (const h of vfs.handles.values()) if (h.path === from && !h.closed) h.path = to;
        return true;
      }),
    );
  };

  // The engine asks the guest's names, so what it goes by has to be there: the
  // source, and whether the desktop has a file of the new name.
  const oMoveResult = vfs.moveFileResult.bind(vfs);
  vfs.moveFileResult = (src, dst, replace) =>
    byName(() => {
      lookIn(resolve(src));
      const to = resolve(dst);
      const taken = !replace && isKnown(resolve(src)) && !isKnown(to) && look(to) !== null;
      return taken ? ERROR_ALREADY_EXISTS : oMoveResult(src, dst, replace);
    });

  // Put a file at `norm` and write it; when it cannot be written, all is as it was.
  // `late` are the bytes of code the guest does not get: it knows the file by name.
  const writtenAs = (
    norm: string,
    put: () => unknown,
    undo: () => unknown,
    late: Uint8Array | null,
  ): boolean => {
    const was = vfs.files.get(norm);
    const wasDirty = dirty.has(norm);
    if (!put()) return false;
    if (late ? writeLate(norm, late) : flushPath(norm)) {
      stubs.delete(norm);
      withheld.delete(norm);
      if (late) knowByName(norm);
      return true;
    }
    undo();
    if (was) vfs.files.set(norm, was);
    if (!wasDirty) dirty.delete(norm);
    return false;
  };

  // Refused where nothing is kept (C:\WINDOWS, C:\TEMP), as only the guest would
  // have it there.
  const writeLate = (norm: string, data: Uint8Array): boolean =>
    attempt("write", () => {
      const r = route(norm);
      if (!r) return false;
      writeWhole(r, data);
      dirty.delete(norm);
      same.delete(norm);
      return true;
    });

  const oCopy = vfs.copyFile.bind(vfs);
  vfs.copyFile = (src, dst, failIfExists) =>
    byName(() =>
      attempt("copy", () => {
        const to = resolve(dst);
        if (failIfExists && !isKnown(to) && look(to)) return false;
        if (shell && !mayReplace(route(to))) return false;
        const late = refreshSource(resolve(src));
        return writtenAs(
          to,
          () => oCopy(src, dst, failIfExists),
          () => vfs.files.delete(to),
          late,
        );
      }),
    );

  const oMkdir = vfs.createDirectory.bind(vfs);
  vfs.createDirectory = (path) =>
    byName(() => {
      const norm = resolve(path);
      lookIn(norm);
      if (!oMkdir(path)) return false;
      const made = safe("mkdir", () => {
        makeFolder(norm);
      });
      if (!made) vfs.dirs.delete(norm);
      return made;
    });
  const makeFolder = (norm: string): void => {
    const r = route(norm);
    if (!r) return;
    const there = r.client.stat(r.rel);
    if (there?.type === "file") throw new Error(`a file is in the way: ${r.rel}`);
    if (there) return;
    makeParents(r);
    r.client.mkdir(r.rel);
  };

  // An empty folder only, as RemoveDirectory has it: the desktop's `remove`
  // takes what is inside too, and the guest may not know of it.
  const oRmdir = vfs.removeDirectory.bind(vfs);
  vfs.removeDirectory = (path) =>
    byName(() =>
      attempt("rmdir", () => {
        const norm = resolve(path);
        lookIn(norm);
        const r = route(norm);
        if (r?.rel === "") return false; // a drive
        const kept = r?.client.stat(r.rel)?.type === "dir";
        if (r && kept && r.client.list(r.rel).length) return false;
        if (!oRmdir(path)) return false;
        if (!r || !kept || safe("rmdir", () => r.client.remove(r.rel))) return true;
        vfs.dirs.add(norm);
        return false;
      }),
    );

  // ── SHFileOperation ─────────────────────────────────────────────────────────

  const oKind = vfs._shellPathKind.bind(vfs);
  vfs._shellPathKind = (path) =>
    byName(() => {
      lookIn(resolve(path));
      return oKind(path);
    });

  // The shell works on folders by what the Map has of them, so all that is in
  // them has to be there first, or a part would pass for the whole.
  const listKept = (dir: string): void => {
    if (look(dir) !== null) listDir(dir); // else only the guest has it
  };
  const listTree = (dir: string): void => {
    listKept(dir);
    for (const child of Array.from(vfs.dirs))
      if (child !== dir && vfs._parentDir(child) === dir) listTree(child);
  };
  const oShell = vfs.shellFileOperation.bind(vfs);
  vfs.shellFileOperation = (func, from, to, flags) =>
    byName(() => {
      const listed = safe("list", () => {
        for (const path of from) {
          const norm = resolve(path);
          if (/[*?]/.test(vfs._fileName(norm))) listKept(vfs._parentDir(norm));
          for (const item of vfs._shellExpandSource(path, (flags & FOF_FILESONLY) !== 0) ?? []) {
            // (A drive as a whole is refused anyway.)
            if (!vfs.dirs.has(item) || item.length <= 3) continue;
            if (flags & FOF_NORECURSION) listKept(item);
            else listTree(item);
          }
        }
      });
      if (!listed) return DE_FAILED;
      const told = {
        toTrash: func === FO_DELETE && (flags & FOF_ALLOWUNDO) !== 0,
        mayReplace: (flags & FOF_NOCONFIRMATION) !== 0,
        cancelled: false,
      };
      shell = told;
      try {
        const error = oShell(func, from, to, flags);
        return told.cancelled ? DE_OPCANCELLED : error;
      } finally {
        shell = null;
      }
    });

  // A folder goes to the Trash whole, so that it can come back whole. (A file is
  // kept there anyway: `keepFiles`.) Where there is no Trash its files are
  // deleted one by one, as without FOF_ALLOWUNDO.
  const throwFolderAway = (dir: string): boolean =>
    attempt("throw away", () => {
      const r = route(dir);
      if (!r?.rel || r.client.stat(r.rel)?.type !== "dir") return true; // the engine answers
      for (const file of vfs._shellPathChildren(dir).files)
        if (isChanged(file) && !flushPath(file)) return false;
      r.client.throwAway(r.rel);
      return true;
    });

  // It makes and removes folders in the Map alone. A copy must have them on the
  // desktop before a move goes on to delete the originals.
  const oShellCopy = vfs._shellCopyPath.bind(vfs);
  vfs._shellCopyPath = (src, dst, recursive) => {
    const isFolder = vfs._shellPathKind(src) === "dir";
    const error = oShellCopy(src, dst, recursive);
    if (error || !isFolder) return error;
    const made = safe("mkdir", () => {
      for (const dir of [resolve(dst), ...vfs._shellPathChildren(dst).dirs]) makeFolder(dir);
    });
    return made ? 0 : DE_FAILED;
  };
  const oShellDelete = vfs._shellDeletePath.bind(vfs);
  vfs._shellDeletePath = (path, recursive) => {
    const isFolder = vfs._shellPathKind(path) === "dir";
    if (isFolder && recursive && shell?.toTrash && !throwFolderAway(resolve(path)))
      return DE_FAILED;
    const dirs = isFolder ? [resolve(path), ...vfs._shellPathChildren(path).dirs] : [];
    const error = oShellDelete(path, recursive);
    if (error) return error;
    const removed = attempt("rmdir", () => {
      let all = true;
      for (const dir of dirs.sort((a, b) => b.length - a.length)) {
        const r = route(dir);
        if (!r || r.client.stat(r.rel)?.type !== "dir") continue;
        if (r.client.list(r.rel).length) all = false;
        else r.client.remove(r.rel);
      }
      return all;
    });
    return removed ? 0 : DE_FAILED;
  };
  // A folder is moved by a copy and a delete, so all that is in it is asked for
  // before the first of them.
  const oShellMove = vfs._shellMovePath.bind(vfs);
  vfs._shellMovePath = (src, dst, recursive) => {
    const kept = attempt("move", () => {
      const from = resolve(src).replace(/\\$/, "");
      const to = resolve(dst).replace(/\\$/, "");
      const { files, dirs } = vfs._shellPathChildren(from);
      return ![from, ...dirs, ...files].some((p) => wouldEnd(p, to + p.slice(from.length)));
    });
    return kept ? oShellMove(src, dst, recursive) : DE_FAILED;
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
    changed: (rel) => {
      const at = `c:\\${rel}`.toLowerCase().replace(/\//g, "\\").replace(/\\$/, "");
      for (const norm of vfs.files.keys())
        if (norm === at || norm.startsWith(`${at}\\`)) stale.add(norm);
    },
    flush: () =>
      Array.from(new Set([...dirty, ...same.keys()]))
        .filter((norm) => isChanged(norm) && !flushPath(norm))
        .map((norm) => {
          const lower = relOf(norm) ?? "";
          const drive = isHostPath(norm) ? hostDrive : exeDrive;
          return { drive: isHostPath(norm) ? "z" : "c", path: drive?.names.find(lower) ?? lower };
        }),
  };
}

/**
 * The desktop's names for a drive's paths. The guest's paths are lowercase and
 * YoreFS is case-sensitive, so a path is found by listing the folders on the way
 * to it. Rel paths are "/"-separated; the drive root is "".
 */
function desktopNames(client: DriveClient) {
  const real = new Map<string, string>([["", ""]]); // lowercase rel → the desktop's
  const listed = new Map<string, { at: number; names: Set<string> }>(); // by lowercase folder
  const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

  const learn = (lowerDir: string, dir: string, entries: Listing): void => {
    const names = new Set(entries.map(({ name }) => name.toLowerCase()));
    listed.set(lowerDir, { at: performance.now(), names });
    for (const { name } of entries)
      if (name) real.set(join(lowerDir, name.toLowerCase()), join(dir, name));
  };

  /** Something is at this lowercase rel, which a listing may not say yet. */
  const put = (lower: string): void => {
    listed.get(parentOf(lower))?.names.add(lower.split("/").pop() ?? "");
  };

  /** What was in a folder at most LISTING_MS ago; null when that is not known. */
  const freshly = (lowerDir: string): Set<string> | null => {
    const last = listed.get(lowerDir);
    return last && performance.now() - last.at <= LISTING_MS ? last.names : null;
  };
  const parentOf = (lower: string): string => lower.slice(0, Math.max(0, lower.lastIndexOf("/")));

  /** The desktop's rel path for a lowercase one. For what is not there: the
   *  name it would get. Null when that cannot be told. */
  const find = (lower: string): string | null => {
    if (!lower) return "";
    const lowerDir = parentOf(lower);
    const known = real.get(lower);
    const fresh = freshly(lowerDir) !== null;
    try {
      if (known !== undefined && (fresh || client.stat(known))) return known;
      const dir = find(lowerDir);
      if (dir === null) return null;
      // A folder that only the guest knows so far has nothing in it.
      if (!fresh) learn(lowerDir, dir, client.stat(dir) ? client.list(dir) : []);
      // A file that was here before gets the name it had, as programs delete a
      // file and write it anew.
      const name = real.get(lower)?.split("/").pop() ?? lower.split("/").pop() ?? "";
      return join(dir, name);
    } catch {
      return null;
    }
  };

  /** Whether a listing says that nothing is there. */
  const lacks = (lower: string): boolean => {
    if (!lower || find(lower) === null) return false;
    const names = freshly(parentOf(lower));
    return names !== null && !names.has(lower.split("/").pop() ?? "");
  };

  return { find, learn, lacks, put };
}

/** A 53-bit digest (cyrb53), to tell whether bytes are still the same. */
function digest(bytes: Uint8Array): number {
  let a = 0xdeadbeef ^ bytes.length;
  let b = 0x41c6ce57 ^ bytes.length;
  // By index: many times faster over a big file than for-of, and the guest waits.
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    a = Math.imul(a ^ byte, 0x9e3779b1);
    b = Math.imul(b ^ byte, 0x5f356495);
  }
  a = Math.imul(a ^ (a >>> 16), 0x85ebca6b) ^ Math.imul(b ^ (b >>> 13), 0xc2b2ae35);
  b = Math.imul(b ^ (b >>> 16), 0x85ebca6b) ^ Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
  return 0x100000000 * (b & 0x1fffff) + (a >>> 0);
}

/** Read a file whole through the client, a round's capacity at a time, until it
 *  gives no more: a size that was noted down may be an old one. */
function readAll(client: DriveClient, rel: string): Uint8Array {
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

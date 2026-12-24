// macVolumeBacking — the sidecar-aware SyncVfs backing behind Executor's /mac
// volume (docs/vfs-sync-api-plan.md § Executor). It is the per-guest half of
// the servicer's layer ③: the worker-hosted engine's VFSFS mounts (Strategy A
// — createVfsFs over a futex SyncVfsClient, apps/executor/
// executor-worker.ts) issue synchronous FS ops over the futex transport; this
// object services them against the real desktop VFS, synthesizing the
// BasiliskII sidecar helper files the classic-Mac local volume reads natively.
//
// It wraps `vfsSyncBacking(vfs, "/mac")` for ordinary files/dirs and overlays the
// two virtual helper dirs Executor's local volume probes per record
// (sdk/system/files/internal/plugins/classic-mac/basilisk-sidecars.ts):
//
//   <dir>/.finf/<Name>  — 16-byte big-endian FInfo (type/creator/flags)
//   <dir>/.rsrc/<Name>  — the record's resource fork, raw bytes
//
// Reads SYNTHESIZE these from the owning record's Mac xattrs + `forks.rsrc` on
// demand, so a Filer-side xattr edit is simply visible on the guest's next read
// — the old outbound seed (`collectSidecarFiles`) AND inbound push
// (`pushSidecars` + `vfs.subscribe`) machinery of the mirror driver both
// disappear. Guest WRITES to a sidecar accumulate (read-modify-write, since the
// transport is range-based and there is no close op) and fold back into the
// owning record's fields after a short debounce, exactly as the mirror's
// `scheduleSidecarFold` did — one-directional now, no echo suppression.
//
// What does not fit. A write that failed may have been the copy of a file that is
// about to go: the engine copies a file that gets its first type or resource
// fork, does not hear that the copy failed, and deletes the original. So once a
// write has failed, whichever, nothing the Mac deletes or replaces is gone: it
// goes to the Trash as the file it was, and when it can't, it stays. A type or a
// fork that could not be stored is held and tried again, and at the end the user
// is asked before it is given up. A file that is left under the engine's own name
// goes back to its own (moved-aside.ts). While all is well the files themselves
// tell the user's from the Mac's own (sdk/system/emulated/keep.ts): the user's go
// to the Trash, and a file that is saved keeps its versions.
//
// Dependency-injected (the `vfs` API is passed, not imported) so it loads clean
// headless and is bun-testable over a fake VFS — the same leaf-module discipline
// as vfsSyncBacking. DOM-free: registered in tsconfig.nodom.json.

import { normPath } from "../../sdk/system/kernel/wasi.ts";
import { vfsSyncBacking, type VfsSyncBacking, type VfsBackingApi } from "../../sdk/lib/wasm-fs.ts";
import { VfsError } from "../../sdk/system/kernel/wasi.ts";
import { encodeFInfo, decodeFInfo } from "../../sdk/system/files/mac.ts";
import { MovedAside, type PutBack } from "./moved-aside.ts";

/** Debounce before a guest-written sidecar folds into the owning record — long
 * enough to coalesce a chunked fork write into one `vfs.patch` (one version),
 * matching the mirror driver's 300ms. */
const FOLD_DEBOUNCE_MS = 300;

/** Before one that could not be stored is tried again. */
const FOLD_RETRY_MS = 5000;

/** A VFS record as this backing reads it: the loose entry `vfs.stat`/`vfs.list`
 * return, narrowed to the Mac fields the sidecars are built from. */
export interface MacRecord {
  /** Tells one file from another, whatever it is called. */
  id?: unknown;
  name?: string;
  type?: string;
  size?: number;
  macType?: string;
  macCreator?: string;
  finderFlags?: number;
  forks?: Record<string, Blob | undefined> | null;
}

/** The slice of js/vfs this backing drives: the `VfsBackingApi` vfsSyncBacking
 * needs, widened so `stat`/`list` surface the Mac xattr fields, plus `patch`
 * (used to fold a sidecar write into the owning record's xattrs/forks). */
export interface MacVfsApi extends VfsBackingApi {
  stat(path: string): Promise<MacRecord | null>;
  list(path: string): Promise<MacRecord[]>;
  patch(path: string, fields: object): Promise<unknown>;
  /** To the Trash, as the file it was at `was`. */
  throwAway?(path: string, was: string): Promise<unknown>;
}

/** What is known of the storage, for all volumes of one Mac. */
export interface MacStorage {
  /** A write, or a read of what may be copied, failed since the Mac was started. */
  hasFailed?: boolean;
  /** One failed for want of room. */
  isFull?: boolean;
  /** The user has been told, by `onFailed`. */
  isTold?: boolean;
  /** Called for the first write that failed, and for the first one that failed for
   *  want of room. */
  onFailed?(isFull: boolean): void;
  /** The Mac is off, and the types or forks of these files are still not stored.
   *  True: try again. */
  onUnsaved?(names: readonly string[], isFull: boolean): Promise<boolean>;
  /** Files the engine left under names of its own are back. */
  onPutBack?(files: readonly PutBack[]): void;
  /** The files it has moved aside. */
  aside?: MovedAside;
  /** Stores what waits, one for each volume: a file may be copied from one to the
   *  other and then deleted. */
  flushes?: Set<() => Promise<void>>;
}

/** IndexedDB says it by its name, the other stores by a code. */
const isNoRoom = (error: unknown): boolean => {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return name === "QuotaExceededError" || code === "ENOSPC";
};

/** The sidecar reader also supports reading through EOF when length is omitted. */
export interface MacVolumeBacking extends VfsSyncBacking {
  /** Stores what the guest wrote to forks and types and is still held here. What
   *  can't be stored is given up only when `MacStorage.onUnsaved` says so. */
  settle(): Promise<void>;
  read(path: string, offset: number, length?: number): Promise<Uint8Array>;
}

type SidecarKind = "rsrc" | "finf";

// What a mount-relative guest path denotes.
type Parsed =
  | { kind: "plain" }
  | { kind: "dir"; scKind: SidecarKind; parentRel: string } // the .rsrc/.finf helper dir itself
  | { kind: "file"; scKind: SidecarKind; ownerRel: string }; // .rsrc/<N> or .finf/<N>

function parse(rel: string): Parsed {
  const parts = normPath(rel).split("/").filter(Boolean);
  const n = parts.length;
  if (n >= 1 && (parts[n - 1] === ".rsrc" || parts[n - 1] === ".finf")) {
    return {
      kind: "dir",
      scKind: parts[n - 1] === ".rsrc" ? "rsrc" : "finf",
      parentRel: parts.slice(0, n - 1).join("/"),
    };
  }
  if (n >= 2 && (parts[n - 2] === ".rsrc" || parts[n - 2] === ".finf")) {
    return {
      kind: "file",
      scKind: parts[n - 2] === ".rsrc" ? "rsrc" : "finf",
      ownerRel: [...parts.slice(0, n - 2), parts[n - 1]].join("/"),
    };
  }
  return { kind: "plain" };
}

/** Does this record carry the given sidecar kind? */
function bears(rec: MacRecord, kind: SidecarKind): boolean {
  if (rec.type === "folder") return false;
  if (kind === "rsrc") {
    const rsrc = rec.forks?.rsrc;
    return rsrc instanceof Blob && rsrc.size > 0;
  }
  return typeof rec.macType === "string" && typeof rec.macCreator === "string";
}

function finfBytes(rec: MacRecord): Uint8Array | null {
  if (typeof rec.macType !== "string" || typeof rec.macCreator !== "string") return null;
  return encodeFInfo({
    macType: rec.macType,
    macCreator: rec.macCreator,
    finderFlags: rec.finderFlags ?? 0,
  });
}

async function rsrcBytes(rec: MacRecord): Promise<Uint8Array | null> {
  const rsrc = rec.forks?.rsrc;
  if (!(rsrc instanceof Blob) || rsrc.size === 0) return null;
  return new Uint8Array(await rsrc.arrayBuffer());
}

/**
 * Build the sidecar-aware /mac backing. `rootDir` is the absolute VFS path the
 * mount maps to (Executor: "/mac" ↔ /Home/Library/executor/Mac). Ordinary paths pass
 * through to a plain `vfsSyncBacking`; `.finf`/`.rsrc` paths are handled here.
 */
export function macVolumeBacking(
  vfs: MacVfsApi,
  rootDir = "/mac",
  storage: MacStorage = {},
): MacVolumeBacking {
  const aside = (storage.aside ??= new MovedAside());
  const flushes = (storage.flushes ??= new Set());
  const tell = (): void => {
    storage.isTold = true;
    storage.onFailed?.(storage.isFull === true);
  };
  const failed = (error: unknown): void => {
    storage.hasFailed = true;
    const isNews = isNoRoom(error) && !storage.isFull;
    if (isNews) storage.isFull = true;
    if (!storage.isTold || isNews) tell();
  };
  /** A folder or a new name is also refused for other reasons, every day. */
  const ifNoRoom = (error: unknown): never => {
    if (isNoRoom(error)) failed(error);
    throw error;
  };
  const inner = vfsSyncBacking(
    {
      ...vfs,
      write: (path: string, fields: object) =>
        vfs.write(path, fields).catch((error: unknown) => {
          failed(error);
          throw error;
        }),
      mkdir: (path: string) => vfs.mkdir(path).catch(ifNoRoom),
      move: (from: string, to: string, opts: { overwrite: boolean }) =>
        vfs.move(from, to, opts).catch(ifNoRoom),
    },
    rootDir,
  );
  const root = rootDir === "/" ? "" : rootDir.replace(/\/+$/, "");
  const abs = (rel: string): string => {
    const p = normPath(rel);
    return p === "/" ? root || "/" : root + p;
  };

  // Pending guest sidecar writes: `<kind>:<ownerRel>` → the accumulated bytes,
  // not yet folded into the record. Reads prefer this over the synthesized
  // value so a mid-write read is self-consistent.
  const pending = new Map<string, Uint8Array>();
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>; fold: () => void }>();
  const folding = new Set<Promise<void>>();
  const foldKey = (ownerRel: string, kind: SidecarKind): string => kind + ":" + ownerRel;

  const relative = (path: string): string => normPath(path).replace(/^\//, "");

  const record = (ownerRel: string): Promise<MacRecord | null> =>
    vfs.stat(abs(ownerRel)).catch(() => null);
  const children = (parentRel: string): Promise<MacRecord[]> =>
    vfs.list(abs(parentRel)).catch(() => [] as MacRecord[]);

  async function anyChildBears(parentRel: string, kind: SidecarKind): Promise<boolean> {
    for (const c of await children(parentRel)) if (bears(c, kind)) return true;
    return false;
  }

  // Current bytes of a sidecar: an in-flight write wins, else synthesize from
  // the owning record (null = the record carries no such fork/info → ENOENT).
  async function sidecarBytes(ownerRel: string, kind: SidecarKind): Promise<Uint8Array | null> {
    const p = pending.get(foldKey(ownerRel, kind));
    if (p) return p;
    const rec = await record(ownerRel);
    if (!rec || rec.type === "folder") return null;
    return kind === "rsrc" ? await rsrcBytes(rec) : finfBytes(rec);
  }

  function scheduleFold(ownerRel: string, kind: SidecarKind, delay = FOLD_DEBOUNCE_MS): void {
    const key = foldKey(ownerRel, kind);
    clearTimeout(timers.get(key)?.timer);
    const now = () => {
      timers.delete(key);
      const folded = fold(ownerRel, kind).finally(() => folding.delete(folded));
      folding.add(folded);
    };
    timers.set(key, { timer: setTimeout(now, delay), fold: now });
  }

  async function fold(ownerRel: string, kind: SidecarKind): Promise<void> {
    const key = foldKey(ownerRel, kind);
    const bytes = pending.get(key) ?? null; // identity-checked below (a newer write replaces it)
    const ownerPath = abs(ownerRel);
    try {
      const rec = await vfs.stat(ownerPath);
      if (!rec || rec.type === "folder") {
        // no owner (yet) — drop
      } else if (kind === "rsrc") {
        const forks: Record<string, Blob> = {};
        for (const [name, blob] of Object.entries(rec.forks ?? {}))
          if (blob instanceof Blob) forks[name] = blob;
        if (bytes && bytes.length) forks.rsrc = new Blob([bytes.slice() as BlobPart]);
        else delete forks.rsrc;
        await vfs.patch(ownerPath, { forks: Object.keys(forks).length ? forks : null });
      } else {
        const info = decodeFInfo(bytes);
        if (info) await vfs.patch(ownerPath, info); // deleted/garbled finf → keep prior fields
      }
      // Only clear if a newer write hasn't superseded this one (each write
      // stores a fresh array, so identity distinguishes them).
      if (pending.get(key) === bytes) pending.delete(key);
    } catch (e) {
      console.warn("[executor] sidecar fold failed:", ownerRel, e);
      failed(e);
      if (pending.has(key) && !timers.has(key)) scheduleFold(ownerRel, kind, FOLD_RETRY_MS);
    }
  }

  /** Stores the types and forks that wait here, now. What can't be stored still waits. */
  async function flush(): Promise<void> {
    for (const { timer, fold: now } of timers.values()) {
      clearTimeout(timer);
      now();
    }
    await Promise.all(folding);
  }
  flushes.add(flush);
  /** The same for all volumes. */
  const flushAll = () => Promise.all([...flushes].map((each) => each()));

  /** Takes out what waits for the files at `rel` and under it. */
  function takeWaiting(rel: string): [SidecarKind, string, Uint8Array][] {
    const taken: [SidecarKind, string, Uint8Array][] = [];
    for (const [key, bytes] of pending) {
      const kind = key.startsWith("rsrc:") ? "rsrc" : "finf";
      const owner = key.slice(kind.length + 1);
      if (owner !== rel && !owner.startsWith(`${rel}/`)) continue;
      pending.delete(key);
      clearTimeout(timers.get(key)?.timer);
      timers.delete(key);
      taken.push([kind, owner.slice(rel.length), bytes]);
    }
    return taken;
  }
  function putWaiting(rel: string, taken: readonly [SidecarKind, string, Uint8Array][]): void {
    for (const [kind, rest, bytes] of taken) {
      pending.set(foldKey(rel + rest, kind), bytes);
      scheduleFold(rel + rest, kind, FOLD_RETRY_MS);
    }
  }

  /** To the Trash instead of away for good. When that fails, the file stays. */
  async function throwAway(path: string): Promise<void> {
    const at = abs(path);
    if (!vfs.throwAway) throw new VfsError("EIO", path);
    if (!storage.isTold) tell(); // the user finds it there, and is to know why
    try {
      await vfs.throwAway(at, aside.origin(at));
    } catch (error) {
      console.warn("[executor] not deleted, since it can't go to the Trash:", path, error);
      failed(error); // the program may stop at this, and the user is to know why
      throw new VfsError("EIO", path);
    }
    inner.invalidatePath(at);
  }
  /** The file at `path`, null for none. A folder only goes when nothing is in it. */
  const fileAt = async (path: string): Promise<MacRecord | null> => {
    try {
      const it = await vfs.stat(abs(path));
      return it && it.type !== "folder" ? it : null;
    } catch {
      throw new VfsError("EIO", path);
    }
  };

  async function removePlain(path: string): Promise<void> {
    // What is still to be stored may be what does not fit.
    await flushAll();
    const rel = relative(path);
    const waiting = takeWaiting(rel);
    try {
      if (storage.hasFailed && (await fileAt(path))) await throwAway(path);
      else await inner.remove(path);
    } catch (error) {
      putWaiting(rel, waiting);
      throw error;
    }
    aside.forget(abs(path));
  }

  async function movePlain(src: string, dst: string): Promise<void> {
    await flushAll();
    const [from, to] = [relative(src), relative(dst)];
    if (from !== to && storage.hasFailed) {
      const [moving, there] = [await fileAt(src), await fileAt(dst)];
      // Another spelling of its own name is no other file.
      const isItself = there?.id !== undefined && there.id === moving?.id;
      if (moving && there && !isItself) await throwAway(dst);
    }
    const waiting = takeWaiting(from);
    aside.before(abs(src), abs(dst), (await record(from))?.id);
    try {
      await inner.move(src, dst);
    } catch (error) {
      putWaiting(from, waiting);
      if (await record(from)) aside.forget(abs(dst)); // it never went there
      throw error;
    }
    if (from !== to) takeWaiting(to); // of the file that was there
    putWaiting(to, waiting);
    if (from !== to) aside.forget(abs(src));
  }

  /** A fork or a type that goes from one file to another. */
  async function moveSidecar(kind: SidecarKind, from: string, to: string): Promise<void> {
    if (from === to) return;
    const bytes = await sidecarBytes(from, kind);
    // The engine renames the file and then each of its helper files, but the
    // record has taken them along.
    if (!bytes?.length) {
      if ((await sidecarBytes(to, kind))?.length) return;
      throw new VfsError("ENOENT", from);
    }
    const owner = await record(to);
    if (!owner || owner.type === "folder") throw new VfsError("ENOENT", to);
    // Stored there before it goes here.
    const key = foldKey(to, kind);
    pending.set(key, bytes);
    scheduleFold(to, kind);
    await flush();
    if (pending.get(key) === bytes) {
      pending.delete(key);
      clearTimeout(timers.get(key)?.timer);
      timers.delete(key);
      throw new VfsError("EIO", to);
    }
    pending.set(foldKey(from, kind), new Uint8Array(0));
    scheduleFold(from, kind);
  }

  /** What the engine can't read it copies as whatever was in its memory, and does
   *  not hear of it either. */
  const whole = async <T>(done: Promise<T>): Promise<T> => {
    try {
      return await done;
    } catch (error) {
      if (!(error instanceof VfsError && error.code === "ENOENT")) storage.hasFailed = true;
      throw error;
    }
  };

  // Read-modify-write of a sidecar accumulator, then (re)arm its fold.
  async function writeSidecar(
    ownerRel: string,
    kind: SidecarKind,
    offset: number,
    bytes: Uint8Array,
  ): Promise<number> {
    const key = foldKey(ownerRel, kind);
    const cur = pending.get(key) ?? (await sidecarBytes(ownerRel, kind)) ?? new Uint8Array(0);
    const start = Math.max(0, offset | 0);
    const out = new Uint8Array(Math.max(cur.length, start + bytes.length));
    out.set(cur);
    out.set(bytes, start);
    pending.set(key, out);
    scheduleFold(ownerRel, kind);
    return bytes.length;
  }

  async function putBack(): Promise<void> {
    const back = await aside.putBack(vfs, root);
    if (back.length) storage.onPutBack?.(back);
  }

  return {
    async stat(path) {
      const s = parse(path);
      if (s.kind === "plain") return inner.stat(path);
      if (s.kind === "dir")
        return (await anyChildBears(s.parentRel, s.scKind)) ? { type: "dir", size: 0 } : null;
      const b = await sidecarBytes(s.ownerRel, s.scKind);
      return b ? { type: "file", size: b.length } : null;
    },

    async list(path) {
      aside.next(abs(path));
      const s = parse(path);
      if (s.kind === "file") return []; // a sidecar file is not a directory
      if (s.kind === "dir") {
        const out: Array<{ name: string; type: "file" | "dir" }> = [];
        for (const c of await children(s.parentRel))
          if (typeof c.name === "string" && c.name && bears(c, s.scKind))
            out.push({ name: c.name, type: "file" });
        return out;
      }
      // Plain dir: the real listing, plus the helper dirs when this folder has
      // any sidecar-bearing child (so the guest's readdir + isHidden matches
      // the layout the seed used to materialize).
      const rel = normPath(path).replace(/^\//, "");
      const out = await inner.list(path);
      if (await anyChildBears(rel, "rsrc")) out.push({ name: ".rsrc", type: "dir" });
      if (await anyChildBears(rel, "finf")) out.push({ name: ".finf", type: "dir" });
      return out;
    },

    async read(path, offset, length) {
      // The transport always passes a finite argLen; a caller (a test) may omit
      // it — treat that as read-to-end, matching SyncVfsClient.read's default.
      const len = length === undefined ? Infinity : length;
      aside.next(abs(path));
      const s = parse(path);
      if (s.kind === "plain") return whole(inner.read(path, offset, len));
      if (s.kind !== "file") return new Uint8Array(0);
      const all = (await sidecarBytes(s.ownerRel, s.scKind)) ?? new Uint8Array(0);
      const start = Math.max(0, offset | 0);
      const end =
        len === Infinity ? all.length : Math.min(all.length, start + Math.max(0, len | 0));
      return all.slice(start, Math.max(start, end));
    },

    async write(path, offset, bytes) {
      aside.next(abs(path));
      const s = parse(path);
      if (s.kind === "plain") return whole(inner.write(path, offset, bytes));
      if (s.kind !== "file") return bytes.length; // write to a helper dir: swallow
      return writeSidecar(s.ownerRel, s.scKind, offset, bytes);
    },

    async truncate(path, size) {
      aside.next(abs(path));
      const s = parse(path);
      if (s.kind === "plain") return whole(inner.truncate(path, size));
      if (s.kind !== "file") return;
      const key = foldKey(s.ownerRel, s.scKind);
      const cur =
        pending.get(key) ?? (await sidecarBytes(s.ownerRel, s.scKind)) ?? new Uint8Array(0);
      const n = Math.max(0, size | 0);
      const out = new Uint8Array(n);
      out.set(cur.subarray(0, Math.min(cur.length, n)));
      pending.set(key, out);
      scheduleFold(s.ownerRel, s.scKind);
    },

    async mkdir(path) {
      aside.next(abs(path));
      const s = parse(path);
      if (s.kind === "plain") return inner.mkdir(path);
      // The guest creating a .rsrc/.finf helper dir (or a nonsensical file-as-
      // dir): success no-op — sidecars are virtual, materialized by records.
    },

    async remove(path) {
      aside.next(abs(path));
      const s = parse(path);
      if (s.kind === "plain") return removePlain(path);
      // One that went with its file is gone, whatever has the name next.
      if (s.kind === "file" && (await sidecarBytes(s.ownerRel, s.scKind))) {
        // Deleting a sidecar clears the corresponding field on the owner.
        pending.set(foldKey(s.ownerRel, s.scKind), new Uint8Array(0));
        scheduleFold(s.ownerRel, s.scKind);
      }
      // Removing the helper dir itself: no-op (it's virtual).
    },

    async move(src, dst) {
      aside.next(abs(src));
      const a = parse(src);
      const b = parse(dst);
      if (a.kind === "plain" && b.kind === "plain") return movePlain(src, dst);
      if (a.kind === "file" && b.kind === "file" && a.scKind === b.scKind)
        return moveSidecar(a.scKind, a.ownerRel, b.ownerRel);
      if (a.kind === "dir" && b.kind === "dir") return; // virtual, both
      throw new VfsError("EXDEV", dst); // a file and a fork are not kept in one place
    },

    invalidatePath(absPath) {
      inner.invalidatePath(absPath);
    },

    async settle() {
      for (;;) {
        await flush();
        if (!pending.size) return putBack();
        const files = new Set([...pending.keys()].map((key) => key.slice(key.indexOf(":") + 1)));
        const names = [...files].map((file) => file.slice(file.lastIndexOf("/") + 1));
        if (await storage.onUnsaved?.(names, storage.isFull === true)) continue;
        console.warn("[executor] given up, not stored:", [...files]);
        for (const { timer } of timers.values()) clearTimeout(timer);
        timers.clear();
        pending.clear();
        return putBack();
      }
    },

    invalidateAll() {
      inner.invalidateAll();
      pending.clear();
      for (const { timer } of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}

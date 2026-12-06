// yore-volume.ts — the whole of Yore as a disk the Mac sees at /Volumes/Yore.
//
// The fork's launcher asks the page for a volume's files (its docs/volumes.md):
// stat, list, read, write, rename and the rest, one call at a time, each
// awaited while the guest waits. This adapter answers them from YoreFS, so a
// document TextEdit saves to /Volumes/Yore/Home/Documents is the same file
// Filer and Yore's own editors show, with its id, its version history and its
// Mac metadata. Paths are YoreFS paths: the volume's "/" is Yore's "/". Only
// what YoreFS lets a program change is writable (EROFS elsewhere).
//
// What the volume must keep, and how:
//
// * **File ids.** The guest names files by a 32-bit id (FSRefs, aliases,
//   /.vol paths) and expects it to survive renames and sessions. YoreFS ids
//   are UUIDs, so a counter map (`volume-ids.json` in the app's data folder)
//   gives each one a number the first time the guest sees it, never reused.
//   Entries with no YoreFS id (read-only mounts) are keyed by path.
// * **Saving keeps the document.** TextEdit saves by writing a copy beside
//   the document and renaming it over the original; a rename over a file
//   writes the copy's bytes and attributes INTO the original record (its id,
//   icon, desktop position and history stay) and removes the copy. Exchange
//   swaps two records' contents the same way.
// * **Extended attributes** are the record's Mac fields and forks, as
//   sdk/system/files/mac.ts lays them out (shared with Executor).
// * **Times.** YoreFS stamps every write with its own time, so the times the
//   guest sets (utimes) are kept in a `macTimes` field and reported while the
//   record is unchanged since (its modifiedAt is the one that write left).
//   No creation time is kept apart: it is the guest's, or the modification time.
//
// Writes go straight through (each call is one patch), so there is nothing
// to flush and a stat after a write sees it. That costs a read of the whole
// file per write call, which is fine for documents.
//
// The file operations are injected (index.ts passes sdk/system/files.ts), so
// the adapter runs headless under bun test (yore-volume.test.ts).

import {
  FINDER_INFO_XATTR,
  finderInfoFields,
  finderInfoOf,
  recordForks,
  xattrFork,
  xattrNames,
} from "../../sdk/system/files/mac.ts";

/** Darwin errno numbers the launcher passes to the guest. */
export const errno = {
  EPERM: 1,
  ENOENT: 2,
  EIO: 5,
  EACCES: 13,
  EEXIST: 17,
  ENOTDIR: 20,
  EISDIR: 21,
  EINVAL: 22,
  EROFS: 30,
  ENOTEMPTY: 66,
  ENOATTR: 93,
} as const;

/** A refused call: the launcher answers the guest with `errno`. */
export class VolumeFault extends Error {
  readonly errno: number;
  constructor(code: number, message: string) {
    super(message);
    this.errno = code;
  }
}

/** A file's attributes, as the launcher wants them. */
export interface VolumeStat {
  id: number;
  dir: boolean;
  mode: number;
  size: number;
  atimeNs: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  birthtimeNs: bigint;
}

/** One entry of a directory listing. */
export interface VolumeEntry extends VolumeStat {
  name: string;
}

/** A YoreFS entry, as far as the volume reads it. */
type Entry = { [key: string]: unknown };

/** The YoreFS operations the volume uses (sdk/system/files.ts). */
export interface VolumeFiles {
  stat(path: string): Promise<Entry | null>;
  list(path: string): Promise<Entry[]>;
  readBlob(path: string): Promise<Blob>;
  write(path: string, record: object): Promise<Entry>;
  patchById(id: string, partial: object): Promise<Entry>;
  mkdir(path: string): Promise<Entry>;
  remove(path: string): Promise<unknown>;
  move(from: string, to: string): Promise<unknown>;
  pathFor(id: string): Promise<string | null>;
  isWritablePath(path: string): boolean;
  readText(path: string): Promise<string>;
  writeText(path: string, text: string): Promise<unknown>;
}

const FIRST_ID = 16; // ids below are HFS+'s own (the root is 2)
const LAST_ID = 0xffff0000;
const TIMES_WINDOW_MS = 2000;
const NS_PER_MS = 1_000_000n;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function isDir(e: Entry): boolean {
  return e.type === "folder";
}

function normal(path: string): string {
  const p = path.normalize("NFC").replace(/\/+$/, "");
  return p === "" ? "/" : p;
}

// A dot file or folder the Mac makes (.TemporaryItems, .Trashes) is hidden in
// YoreFS too, so Filer doesn't show it; the guest still reaches it by path.
function dotted(path: string): boolean {
  return path.slice(path.lastIndexOf("/") + 1).startsWith(".");
}

function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function fault(code: number, what: string, path: string): VolumeFault {
  return new VolumeFault(code, `${what}: ${path}`);
}

/** Bytes as text if they are valid UTF-8, else null. */
function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The patch that gives `rec` these bytes, kept the way it already keeps them. */
function contentPatch(rec: Entry, bytes: Uint8Array): Record<string, unknown> {
  const body = str(rec.body);
  const bodyBacked =
    body !== null &&
    !body.startsWith("data:") &&
    !(rec.blob instanceof Blob) &&
    !Array.isArray(rec.blobs);
  if (bodyBacked) {
    const text = utf8(bytes);
    if (text !== null) return { body: text, size: bytes.byteLength };
  }
  const mime = str(rec.mime) ?? "application/octet-stream";
  return { blob: new Blob([bytes.slice()], { type: mime }), blobs: null, size: bytes.byteLength };
}

/** The persistent YoreFS-id → guest-id map. */
interface IdMap {
  idFor(key: string): number;
  keyOf(id: number): string | null;
  forget(key: string): void;
}

/** How the volume is set up. */
export interface YoreVolumeOptions {
  /** The disk's name (default "Yore"). */
  name?: string;
  /** YoreFS's clock: what it stamps modifiedAt with (Date.now). */
  now?: () => number;
  /** Told of each call the guest makes, with its path (debugging). */
  trace?: (op: string, path: string, ms: number) => void;
}

/** The volume over `files`; its id map is kept in `folder`/volume-ids.json. */
export function createYoreVolume(
  files: VolumeFiles,
  folder: string,
  options: YoreVolumeOptions = {},
) {
  const name = options.name ?? "Yore";
  const now = options.now ?? Date.now;
  const trace = options.trace;
  const mapPath = folder + "/volume-ids.json";
  let ids: Map<string, number> | null = null;
  const keys = new Map<number, string>();
  let next = FIRST_ID;
  let saving: Promise<void> = Promise.resolve();
  let dirty = false;

  async function loadIds(): Promise<IdMap> {
    if (!ids) {
      const loaded = new Map<string, number>();
      try {
        const value: unknown = JSON.parse(await files.readText(mapPath));
        if (
          value &&
          typeof value === "object" &&
          "ids" in value &&
          value.ids &&
          typeof value.ids === "object"
        ) {
          for (const [k, v] of Object.entries(value.ids)) {
            const n = num(v);
            if (n !== null && n >= FIRST_ID && n < LAST_ID) loaded.set(k, n);
          }
          const n = "next" in value ? num(value.next) : null;
          if (n !== null) next = n;
        }
      } catch {
        // First use, or unreadable: start over (the guest's ids for this session).
      }
      for (const [k, v] of loaded) {
        keys.set(v, k);
        if (v >= next) next = v + 1;
      }
      ids = loaded;
    }
    const map = ids;
    return {
      idFor(key) {
        let id = map.get(key);
        if (id === undefined) {
          if (next >= LAST_ID) throw new VolumeFault(errno.EIO, "out of file ids");
          id = next++;
          map.set(key, id);
          keys.set(id, key);
          dirty = true;
        }
        return id;
      },
      keyOf: (id) => keys.get(id) ?? null,
      forget(key) {
        const id = map.get(key);
        if (id === undefined) return;
        map.delete(key);
        keys.delete(id);
        dirty = true;
      },
    };
  }

  // Writes the map after the call that changed it (in the background, in order).
  function saveIds(): void {
    if (!dirty || !ids) return;
    dirty = false;
    const text = JSON.stringify({ version: 1, next, ids: Object.fromEntries(ids) });
    saving = saving.then(() =>
      files
        .mkdir(folder)
        .then(() => files.writeText(mapPath, text))
        .then(
          () => undefined,
          (error: unknown) => {
            dirty = true;
            console.warn("[champagne] could not save the volume's file ids:", error);
          },
        ),
    );
  }

  const keyFor = (e: Entry, path: string): string => {
    const id = str(e.id);
    return id ? "i:" + id : "p:" + path;
  };

  async function entryAt(path: string): Promise<Entry> {
    const e = await files.stat(path);
    if (!e) throw fault(errno.ENOENT, "no such file", path);
    return e;
  }

  function writable(path: string): void {
    if (!files.isWritablePath(path)) throw fault(errno.EROFS, "read-only", path);
  }

  async function sizeOf(e: Entry, path: string): Promise<number> {
    if (isDir(e)) return 0;
    const size = num(e.size);
    if (size !== null) return size;
    return (await files.readBlob(path)).size;
  }

  // The times the guest last set, while the record is as that left it.
  function guestTimes(e: Entry): { atime: bigint; mtime: bigint } | null {
    const t = e.macTimes;
    if (!t || typeof t !== "object" || !("setAt" in t) || !("mtime" in t) || !("atime" in t))
      return null;
    const setAt = num(t.setAt);
    const at = num(e.modifiedAt);
    const m = str(t.mtime);
    const a = str(t.atime);
    if (setAt === null || at === null || !m || !a || Math.abs(at - setAt) > TIMES_WINDOW_MS)
      return null;
    return { atime: BigInt(a), mtime: BigInt(m) };
  }

  async function statOf(e: Entry, path: string, map: IdMap): Promise<VolumeStat> {
    const modified = BigInt(Math.round(num(e.modifiedAt) ?? 0)) * NS_PER_MS;
    const guest = guestTimes(e);
    const mtime = guest?.mtime ?? modified;
    const atime = guest?.atime ?? modified;
    const dir = isDir(e);
    const locked = !files.isWritablePath(path);
    return {
      id: map.idFor(keyFor(e, path)),
      dir,
      mode: dir ? (locked ? 0o40555 : 0o40755) : locked ? 0o100444 : 0o100644,
      size: await sizeOf(e, path),
      atimeNs: atime,
      mtimeNs: mtime,
      ctimeNs: mtime,
      birthtimeNs: mtime,
    };
  }

  async function bytesOf(path: string): Promise<Uint8Array> {
    return new Uint8Array(await (await files.readBlob(path)).arrayBuffer());
  }

  function idOf(e: Entry, path: string): string {
    const id = str(e.id);
    if (!id) throw fault(errno.EROFS, "not a YoreFS file", path);
    return id;
  }

  async function setBytes(path: string, change: (old: Uint8Array) => Uint8Array): Promise<void> {
    writable(path);
    const e = await entryAt(path);
    if (isDir(e)) throw fault(errno.EISDIR, "a folder", path);
    const bytes = change(await bytesOf(path));
    await files.patchById(idOf(e, path), contentPatch(e, bytes));
  }

  // A file's guest times, stamped again for the record they move to.
  function timesFrom(e: Entry): object | null {
    const t = guestTimes(e);
    return t ? { atime: String(t.atime), mtime: String(t.mtime), setAt: now() } : null;
  }

  // The fields that carry one file's contents and attributes onto another
  // record: its bytes, its forks (the attributes), its Mac fields and times.
  async function carried(
    from: Entry,
    fromPath: string,
    onto: Entry,
  ): Promise<Record<string, unknown>> {
    return {
      ...contentPatch(onto, await bytesOf(fromPath)),
      forks: recordForks(from),
      macType: from.macType,
      macCreator: from.macCreator,
      finderFlags: from.finderFlags,
      macTimes: timesFrom(from),
    };
  }

  async function withIds<T>(work: (map: IdMap) => Promise<T>): Promise<T> {
    const map = await loadIds();
    try {
      return await work(map);
    } finally {
      saveIds();
    }
  }

  const impl = {
    info: () => Promise.resolve({ name, readOnly: false }),

    stat: (raw: string) =>
      withIds(async (map) => {
        const path = normal(raw);
        return statOf(await entryAt(path), path, map);
      }),

    list: (raw: string) =>
      withIds(async (map) => {
        const path = normal(raw);
        const dir = await entryAt(path);
        if (!isDir(dir)) throw fault(errno.ENOTDIR, "not a folder", path);
        const out: VolumeEntry[] = [];
        for (const e of await files.list(path)) {
          const entryName = str(e.name);
          if (!entryName || e.hidden === true) continue;
          const child = (path === "/" ? "" : path) + "/" + entryName;
          out.push({ name: entryName, ...(await statOf(e, child, map)) });
        }
        return out;
      }),

    open: async (raw: string, write: boolean) => {
      const path = normal(raw);
      const e = await entryAt(path);
      if (write && isDir(e)) throw fault(errno.EISDIR, "a folder", path);
      if (write) writable(path);
    },

    read: async (raw: string, offset: number, length: number) => {
      const path = normal(raw);
      const e = await entryAt(path);
      if (isDir(e)) throw fault(errno.EISDIR, "a folder", path);
      const blob = await files.readBlob(path);
      return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
    },

    write: async (raw: string, offset: number, data: Uint8Array) => {
      await setBytes(normal(raw), (old) => {
        const out = new Uint8Array(Math.max(old.length, offset + data.length));
        out.set(old);
        out.set(data, offset);
        return out;
      });
      return data.length;
    },

    truncate: (raw: string, size: number) =>
      setBytes(normal(raw), (old) => {
        const out = new Uint8Array(size);
        out.set(old.subarray(0, Math.min(size, old.length)));
        return out;
      }),

    setTimes: async (raw: string, atimeNs: bigint, mtimeNs: bigint) => {
      const path = normal(raw);
      writable(path);
      const e = await entryAt(path);
      await files.patchById(idOf(e, path), {
        macTimes: { atime: String(atimeNs), mtime: String(mtimeNs), setAt: now() },
      });
    },

    create: async (raw: string) => {
      const path = normal(raw);
      writable(path);
      if (await files.stat(path)) throw fault(errno.EEXIST, "exists", path);
      const parent = await files.stat(parentOf(path));
      if (!parent) throw fault(errno.ENOENT, "no such folder", parentOf(path));
      if (!isDir(parent)) throw fault(errno.ENOTDIR, "not a folder", parentOf(path));
      await files.write(path, {
        type: "file",
        creator: "champagne",
        blob: new Blob([]),
        size: 0,
        ...(dotted(path) ? { hidden: true } : {}),
      });
    },

    mkdir: async (raw: string) => {
      const path = normal(raw);
      writable(path);
      if (await files.stat(path)) throw fault(errno.EEXIST, "exists", path);
      const parent = await files.stat(parentOf(path));
      if (!parent) throw fault(errno.ENOENT, "no such folder", parentOf(path));
      const made = await files.mkdir(path);
      const id = str(made.id);
      if (dotted(path) && id) await files.patchById(id, { hidden: true });
    },

    remove: (raw: string) =>
      withIds(async (map) => {
        const path = normal(raw);
        writable(path);
        const e = await entryAt(path);
        if (isDir(e)) throw fault(errno.EPERM, "a folder", path);
        await files.remove(path);
        map.forget(keyFor(e, path));
      }),

    rmdir: (raw: string) =>
      withIds(async (map) => {
        const path = normal(raw);
        writable(path);
        const e = await entryAt(path);
        if (!isDir(e)) throw fault(errno.ENOTDIR, "not a folder", path);
        if ((await files.list(path)).length) throw fault(errno.ENOTEMPTY, "not empty", path);
        await files.remove(path);
        map.forget(keyFor(e, path));
      }),

    rename: (rawFrom: string, rawTo: string) =>
      withIds(async (map) => {
        const from = normal(rawFrom);
        const to = normal(rawTo);
        writable(from);
        writable(to);
        const src = await entryAt(from);
        const dst = await files.stat(to);
        if (dst && str(dst.id) !== null && str(dst.id) === str(src.id)) {
          await files.move(from, to); // the same file in another case
          return;
        }
        if (!dst) {
          const parent = await files.stat(parentOf(to));
          if (!parent || !isDir(parent)) throw fault(errno.ENOENT, "no such folder", parentOf(to));
          await files.move(from, to);
          return;
        }
        if (isDir(dst)) {
          if (!isDir(src)) throw fault(errno.EISDIR, "a folder", to);
          if ((await files.list(to)).length) throw fault(errno.ENOTEMPTY, "not empty", to);
          await files.remove(to);
          map.forget(keyFor(dst, to));
          await files.move(from, to);
          return;
        }
        if (isDir(src)) throw fault(errno.ENOTDIR, "not a folder", to);
        // Over a file: the file at `to` takes the copy's contents and keeps its id.
        await files.patchById(idOf(dst, to), await carried(src, from, dst));
        await files.remove(from);
        map.forget(keyFor(src, from));
      }),

    exchange: async (rawA: string, rawB: string) => {
      const a = normal(rawA);
      const b = normal(rawB);
      writable(a);
      writable(b);
      const ea = await entryAt(a);
      const eb = await entryAt(b);
      if (isDir(ea) || isDir(eb)) throw fault(errno.EINVAL, "a folder", isDir(ea) ? a : b);
      const intoA = await carried(eb, b, ea);
      const intoB = await carried(ea, a, eb);
      await files.patchById(idOf(ea, a), intoA);
      await files.patchById(idOf(eb, b), intoB);
    },

    getxattr: async (raw: string, attr: string) => {
      const path = normal(raw);
      const e = await entryAt(path);
      if (attr === FINDER_INFO_XATTR) {
        const info = await finderInfoOf(e);
        if (!info) throw fault(errno.ENOATTR, attr, path);
        return info;
      }
      const fork = recordForks(e)[xattrFork(attr)];
      if (!fork) throw fault(errno.ENOATTR, attr, path);
      return new Uint8Array(await fork.arrayBuffer());
    },

    setxattr: async (raw: string, attr: string, data: Uint8Array) => {
      const path = normal(raw);
      writable(path);
      const e = await entryAt(path);
      const forks = { ...recordForks(e), [xattrFork(attr)]: new Blob([data.slice()]) };
      await files.patchById(
        idOf(e, path),
        attr === FINDER_INFO_XATTR ? { forks, ...finderInfoFields(data) } : { forks },
      );
    },

    listxattr: async (raw: string) => xattrNames(await entryAt(normal(raw))),

    removexattr: async (raw: string, attr: string) => {
      const path = normal(raw);
      writable(path);
      const e = await entryAt(path);
      const fork = xattrFork(attr);
      const all = recordForks(e);
      const had = fork in all || (attr === FINDER_INFO_XATTR && xattrNames(e).includes(attr));
      if (!had) throw fault(errno.ENOATTR, attr, path);
      const forks = Object.fromEntries(Object.entries(all).filter(([name]) => name !== fork));
      await files.patchById(
        idOf(e, path),
        attr === FINDER_INFO_XATTR
          ? { forks, macType: undefined, macCreator: undefined, finderFlags: undefined }
          : { forks },
      );
    },

    pathOf: (id: bigint | number) =>
      withIds(async (map) => {
        const key = map.keyOf(Number(id));
        const path = !key
          ? null
          : key.startsWith("p:")
            ? key.slice(2)
            : await files.pathFor(key.slice(2));
        if (!path) throw new VolumeFault(errno.ENOENT, `no file with id ${String(id)}`);
        return path;
      }),

    /** Resolves once the id map's pending writes are done. */
    flush: async () => {
      saveIds();
      await saving;
    },
  };

  async function call<T>(op: string, path: string, work: () => Promise<T>): Promise<T> {
    if (!trace) return work();
    const started = performance.now();
    try {
      return await work();
    } finally {
      trace(op, path, performance.now() - started);
    }
  }

  return {
    info: impl.info,
    stat: (p: string) => call("stat", p, () => impl.stat(p)),
    list: (p: string) => call("list", p, () => impl.list(p)),
    open: (p: string, write: boolean) => call("open", p, () => impl.open(p, write)),
    read: (p: string, offset: number, length: number) =>
      call("read", p, () => impl.read(p, offset, length)),
    write: (p: string, offset: number, data: Uint8Array) =>
      call("write", p, () => impl.write(p, offset, data)),
    truncate: (p: string, size: number) => call("truncate", p, () => impl.truncate(p, size)),
    setTimes: (p: string, atimeNs: bigint, mtimeNs: bigint) =>
      call("setTimes", p, () => impl.setTimes(p, atimeNs, mtimeNs)),
    create: (p: string) => call("create", p, () => impl.create(p)),
    mkdir: (p: string) => call("mkdir", p, () => impl.mkdir(p)),
    remove: (p: string) => call("remove", p, () => impl.remove(p)),
    rmdir: (p: string) => call("rmdir", p, () => impl.rmdir(p)),
    rename: (from: string, to: string) => call("rename", from, () => impl.rename(from, to)),
    exchange: (a: string, b: string) => call("exchange", a, () => impl.exchange(a, b)),
    getxattr: (p: string, attr: string) => call("getxattr", p, () => impl.getxattr(p, attr)),
    setxattr: (p: string, attr: string, data: Uint8Array) =>
      call("setxattr", p, () => impl.setxattr(p, attr, data)),
    listxattr: (p: string) => call("listxattr", p, () => impl.listxattr(p)),
    removexattr: (p: string, attr: string) =>
      call("removexattr", p, () => impl.removexattr(p, attr)),
    pathOf: (id: bigint | number) => call("pathOf", String(id), () => impl.pathOf(id)),
    flush: impl.flush,
  };
}

/** The volume createYoreVolume makes. */
export type YoreVolume = ReturnType<typeof createYoreVolume>;

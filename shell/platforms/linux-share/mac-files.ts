// The shared folders as an old Mac sees them (sdk/system/appletalk): the real
// files, where they are.
//
// What a Mac keeps with a file besides its bytes, its resource fork, type,
// creator and flags, is in the file `._<name>` beside it, as macOS and other
// file servers for Macs write it (AppleDouble). One is made only for a file
// that has more to keep than its name says.
//
// The files are written here and not through the files service, which keeps older
// versions. What a file held before a Mac that still has it open wrote over it is
// kept beside it, hidden, until the Mac closes the file (kept-files.ts); where it
// never does, or leaves the file empty, that goes in the Trash. So does what a Mac
// deletes: many programs save by deleting the old file.
//
// A folder is looked at only, or changed as if it were the Mac's own disk, as
// its owner says. Links are neither shown nor followed (within.ts).
import { constants, type Stats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rmdir,
  statfs,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { keepCopyBeside, rewriteInPlace } from "../../../sdk/platform/native/real-file-move.ts";
import { typeCreatorFor } from "../../../sdk/system/appletalk/internal/types.ts";
import type {
  ForkBytes,
  Outcome,
  VolumeVfs,
} from "../../../sdk/system/appletalk/internal/volumes.ts";
import { AT_ONCE } from "../../../sdk/system/neighbors/internal/folder-calls.ts";
import type { FileEntry, FileRecord } from "../../../sdk/system/files.ts";
import type { RealShare } from "./real-shares.ts";
import { letGoOfKept, OWN_KEPT, settleKept, type Aside, type Left } from "./kept-files.ts";
import { folderOf, keyOf, nameOf, openWithin, within } from "./within.ts";

const { O_RDONLY, O_RDWR, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK, O_DIRECTORY } = constants;

const failure = (code: string, why: string) =>
  Object.assign(new Error(`${code}: ${why}`), { code });
const leadsOut = () => failure("EACCES", "it leads out of the folder");
const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;
/** The answers that say only that nothing one may see is there. */
const ABSENT: ReadonlySet<unknown> = new Set(["ENOENT", "ENOTDIR", "ELOOP", "ENXIO"]);
async function ifThere<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (error) {
    if (ABSENT.has(codeOf(error))) return null;
    throw error;
  }
}

/** Which file it is; with when it was made, for a number is given again. */
const idOf = (info: Stats) => `${keyOf(info)}:${String(Math.trunc(info.birthtimeMs))}`;

async function readAt(file: FileHandle, at: number, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await file.read(bytes, read, length - read, at + read);
    if (!bytesRead) break;
    read += bytesRead;
  }
  return bytes.subarray(0, read);
}

// ── AppleDouble ───────────────────────────────────────────────────────────────

const [MAGIC, VERSION] = [0x0005_1607, 0x0002_0000];
const [RESOURCE_FORK, FINDER_INFO] = [2, 9];
const HEADER = 26;
const PART = 12;
const FINDER_BYTES = 32;
/** What macOS keeps after the Finder's part is never longer. */
const MOST_FINDER = 128 * 1024;

const besides = (path: string) => `${folderOf(path)}/._${nameOf(path)}`;

interface Beside {
  /** The Finder's part, and whatever macOS has after it. */
  readonly finder: Uint8Array;
  readonly resource: { readonly at: number; readonly size: number };
}

/** Reads what an AppleDouble file has; null when it is none. */
async function partsOf(file: FileHandle): Promise<Beside | null> {
  const info = await file.stat();
  if (!info.isFile()) return null;
  const head = await readAt(file, 0, HEADER + 16 * PART);
  const view = new DataView(head.buffer, head.byteOffset, head.length);
  if (head.length < HEADER || view.getUint32(0) !== MAGIC) return null;
  let finder = new Uint8Array(FINDER_BYTES);
  let resource = { at: 0, size: 0 };
  for (
    let i = 0, at = HEADER;
    i < view.getUint16(24) && at + PART <= head.length;
    i++, at += PART
  ) {
    const [kind, from, size] = [view.getUint32(at), view.getUint32(at + 4), view.getUint32(at + 8)];
    if (from + size > info.size) return null;
    if (kind === RESOURCE_FORK) resource = { at: from, size };
    else if (kind === FINDER_INFO && size >= FINDER_BYTES && size <= MOST_FINDER)
      finder = new Uint8Array(await readAt(file, from, size));
  }
  return { finder, resource };
}

function appleDouble(finder: Uint8Array, resource: Uint8Array): Uint8Array {
  const from = HEADER + 2 * PART;
  const bytes = new Uint8Array(from + finder.length + resource.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC);
  view.setUint32(4, VERSION);
  view.setUint16(24, 2);
  [FINDER_INFO, from, finder.length, RESOURCE_FORK, from + finder.length, resource.length].forEach(
    (value, i) => {
      view.setUint32(HEADER + 4 * i, value);
    },
  );
  bytes.set(finder, from);
  bytes.set(resource, from + finder.length);
  return bytes;
}

/** Reads beside `path`, a name that leads there safely. */
async function besideOf(path: string): Promise<Beside | null> {
  const file = await ifThere(open(besides(path), O_RDONLY | O_NOFOLLOW | O_NONBLOCK));
  if (!file) return null;
  try {
    return await partsOf(file);
  } finally {
    await file.close();
  }
}

/** Whose the file beside `path` is. An empty one has nothing to lose. */
async function whoseBeside(path: string): Promise<"nobody's" | "a Mac's" | "another's"> {
  const there = await ifThere(lstat(besides(path)));
  if (!there) return "nobody's";
  return (there.isFile() && !there.size) || (await besideOf(path)) ? "a Mac's" : "another's";
}

/** Changes what is beside `path`; a file with nothing in it goes. */
async function changeBeside(
  path: string,
  name: string,
  change: { readonly finder?: Uint8Array; readonly resource?: Uint8Array },
): Promise<void> {
  const place = besides(path);
  const there = await ifThere(open(place, O_RDWR | O_NOFOLLOW | O_NONBLOCK));
  if (!there) {
    const { finder } = change;
    const usual = typeCreatorFor(name, null);
    const says = finder && new TextDecoder("latin1").decode(finder.subarray(0, 8));
    const isUsual =
      !finder ||
      (says === usual.macType + usual.macCreator && finder.subarray(8).every((byte) => !byte));
    if (isUsual && !change.resource?.length) return;
  }
  const file =
    there ?? (await open(place, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_NONBLOCK, 0o666));
  try {
    const had = there ? await partsOf(file) : null;
    if (there && !had && (await file.stat()).size)
      throw failure("EACCES", `${nameOf(place)} is another program's file`);
    const finder = had?.finder.slice() ?? new Uint8Array(FINDER_BYTES);
    if (change.finder) finder.set(change.finder.subarray(0, FINDER_BYTES));
    const resource =
      change.resource ??
      (had ? await readAt(file, had.resource.at, had.resource.size) : new Uint8Array(0));
    const bytes = appleDouble(finder, resource);
    if (there)
      await rewriteInPlace(place, await file.stat(), bytes, () => Promise.resolve(), {
        owner: OWN_KEPT,
      });
    else await file.writeFile(bytes);
  } catch (error) {
    // A part of one would be taken for another program's file from here on.
    if (!there) await removeMade(place, await file.stat());
    throw error;
  } finally {
    await file.close();
  }
}

/** Removes what was just made at `place`, if that is still what lies there. */
async function removeMade(place: string, made: Stats): Promise<void> {
  const now = await ifThere(lstat(place));
  if (now && idOf(now) === idOf(made)) await ifThere(unlink(place));
}

// ── The files ────────────────────────────────────────────────────────────────

/** How long a disk may take to say what is free: the Macs' calls wait for it. */
const SPACE_MS = 2000;

export function macFiles(
  options: Aside & {
    /** Asked at each call: a folder's own path, with no link in it, and whether
     *  it may be changed. */
    shares(): readonly RealShare[];
    /** Tests bring their own. */
    readonly spaceOf?: (
      path: string,
    ) => Promise<{ readonly bavail: number; readonly bsize: number }>;
    readonly spaceMs?: number;
  },
): VolumeVfs {
  /** Where the files a Mac was told of are. */
  const paths = new Map<string, string>();
  /** What the forks of open files held before a Mac wrote over them: at first, and
   *  last. Each is a file of its own here, written without the other. */
  const kept = new Map<string, Record<"data" | "rsrc", readonly Left[]>>();

  /** The shared folder `path` is in, the innermost of those in one another. */
  function shareOf(path: string): RealShare | null {
    let found: RealShare | null = null;
    for (const share of options.shares())
      if (
        (path === share.path || path.startsWith(`${share.path}/`)) &&
        share.path.length > (found?.path.length ?? 0)
      )
        found = share;
    return found;
  }
  function rootOf(path: string): string {
    const share = shareOf(path);
    if (!share) throw failure("EACCES", "not shared");
    return share.path;
  }
  function changing(path: string): string {
    const share = shareOf(path);
    if (!share?.change) throw failure("EACCES", "shared to look at only");
    return share.path;
  }
  const at = <T>(path: string, work: (path: string) => Promise<T>): Promise<T> =>
    within(rootOf(path), path, leadsOut, work);

  /** What is at `path`, by a name that leads there safely; null for a link. */
  async function entryAt(by: string, path: string, info: Stats): Promise<FileEntry | null> {
    const isFolder = info.isDirectory();
    if (!isFolder && !info.isFile()) return null;
    const name = nameOf(path);
    const id = idOf(info);
    paths.set(id, path);
    const beside = isFolder || name.startsWith("._") ? null : await besideOf(by);
    const finder = beside?.finder;
    const letters = (from: number) =>
      new TextDecoder("latin1").decode(finder?.subarray(from, from + 4));
    return {
      id,
      name,
      path,
      type: isFolder ? "folder" : "file",
      size: isFolder ? 0 : info.size,
      modifiedAt: info.mtimeMs,
      createdAt: info.birthtimeMs || info.mtimeMs,
      hidden: name.startsWith(".") && shareOf(path)?.path !== path,
      forkLengths: { rsrc: beside?.resource.size ?? 0 },
      ...(finder?.subarray(0, 8).some((byte) => byte)
        ? { macType: letters(0), macCreator: letters(4) }
        : {}),
      finderFlags: finder ? ((finder[8] ?? 0) << 8) | (finder[9] ?? 0) : 0,
    } as FileEntry;
  }
  const stat = (path: string): Promise<FileEntry | null> =>
    shareOf(path)
      ? ifThere(at(path, async (by) => entryAt(by, path, await lstat(by))))
      : Promise.resolve(null);
  async function mustStat(path: string): Promise<FileEntry> {
    const entry = await stat(path);
    if (!entry) throw failure("ENOENT", path);
    return entry;
  }

  async function pathFor(id: string): Promise<string | null> {
    const path = paths.get(id);
    if (path === undefined) return null;
    if ((await stat(path))?.id === id) return path;
    paths.delete(id);
    return null;
  }
  /** Does `work` on the file with `id`, if it may be changed. */
  async function on<T>(id: string, work: (by: string, path: string) => Promise<T>): Promise<T> {
    const path = await pathFor(id);
    if (path === null) throw failure("ENOENT", "it is gone");
    changing(path);
    return at(path, async (by) => {
      if (idOf(await lstat(by)) !== id) throw failure("ENOENT", "it is gone");
      return work(by, path);
    });
  }

  /** Bytes of the file at `path`, or of the one beside it, read when asked for. */
  function bytesOf(path: string, id: string, start: number, size: number): ForkBytes {
    const read = async (from: number, to: number): Promise<ArrayBuffer> => {
      const file = await openWithin(rootOf(path), path, O_RDONLY, leadsOut);
      try {
        if (idOf(await file.stat()) !== id) throw failure("ENOENT", "it was replaced");
        const [first, last] = [Math.min(from, size), Math.min(to, size)];
        const bytes = await readAt(file, start + first, Math.max(0, last - first));
        return bytes.slice().buffer;
      } finally {
        await file.close();
      }
    };
    return {
      size,
      slice: (from, to) => ({ arrayBuffer: () => read(from, to) }),
      arrayBuffer: () => read(0, size),
    };
  }

  async function setAside(id: string, fields: FileRecord): Promise<FileEntry> {
    const { macType, macCreator, finderFlags, forks } = fields as FileRecord & {
      macType?: string;
      macCreator?: string;
      finderFlags?: number;
      forks?: { rsrc?: Blob } | null;
    };
    const path = await on(id, async (by, path) => {
      let finder: Uint8Array | undefined;
      if (macType !== undefined || macCreator !== undefined || finderFlags !== undefined) {
        finder =
          (await besideOf(by))?.finder.slice(0, FINDER_BYTES) ?? new Uint8Array(FINDER_BYTES);
        const put = (text: string | undefined, from: number) => {
          for (let i = 0; text !== undefined && i < 4; i++)
            (finder as Uint8Array)[from + i] = text.charCodeAt(i) & 0xff;
        };
        put(macType, 0);
        put(macCreator, 4);
        if (finderFlags !== undefined)
          finder.set([(finderFlags >> 8) & 0xff, finderFlags & 0xff], 8);
      }
      const resource =
        forks === undefined
          ? undefined
          : new Uint8Array((await forks?.rsrc?.arrayBuffer()) ?? new ArrayBuffer(0));
      await changeBeside(by, nameOf(path), {
        ...(finder ? { finder } : {}),
        ...(resource ? { resource } : {}),
      });
      return path;
    });
    return mustStat(path);
  }

  /** Moves only to where nothing is; `path` is what an error calls `to`. */
  async function moveToNew(from: string, to: string, path: string): Promise<void> {
    const problem = options.renameNew?.(from, to);
    if (problem === null) return;
    // Not every disk can do it in one step.
    if (problem === "EEXIST" || (await ifThere(lstat(to)))) throw failure("EEXIST", path);
    await rename(from, to);
  }

  async function moveById(id: string, to: string): Promise<FileEntry> {
    const from = await on(id, async (by, path) => {
      if (changing(path) !== changing(to)) throw failure("EACCES", "not in the same folder");
      // Moved along, it would no longer be what its owner lets only be looked at.
      if (options.shares().some((it) => !it.change && it.path.startsWith(`${path}/`)))
        throw failure("EACCES", "a folder in it is shared to look at only");
      await at(to, async (there) => {
        const hasBeside = (await whoseBeside(by)) === "a Mac's";
        // It would have to stay behind, and the file would lose its other fork.
        if (hasBeside && (await whoseBeside(there)) === "another's")
          throw failure("EACCES", `${besides(to)} is another program's file`);
        await moveToNew(by, there, to);
        // What an earlier file of this name left beside it is not this one's.
        if ((await whoseBeside(there)) === "a Mac's") await ifThere(unlink(besides(there)));
        if (!hasBeside) return;
        try {
          await ifThere(moveToNew(besides(by), besides(there), besides(to)));
        } catch (error) {
          // Both, or neither.
          await moveToNew(there, by, path).catch((left: unknown) => {
            console.warn(`[old-macs] ${to} was moved without ${besides(path)}: ${String(left)}`);
          });
          throw error;
        }
      });
      return path;
    });
    for (const [each, path] of paths)
      if (path === from || path.startsWith(`${from}/`))
        paths.set(each, to + path.slice(from.length));
    // (What is kept lies in the folder that was moved.)
    const follow = (left: Left): Left =>
      left.path.startsWith(`${from}/`)
        ? { root: left.root, path: to + left.path.slice(from.length) }
        : left;
    for (const [each, { data, rsrc }] of kept)
      kept.set(each, { data: data.map(follow), rsrc: rsrc.map(follow) });
    return mustStat(to);
  }

  /** Keeps what a fork has now. */
  async function keepOld(id: string, fork: "data" | "rsrc"): Promise<boolean> {
    const now = await on(id, async (by, path): Promise<Left | null> => {
      const each = fork === "rsrc" ? besides(by) : by;
      const was = await ifThere(lstat(each));
      if (!was?.isFile() || !was.size) return null;
      const folder = await keepCopyBeside(each, was, OWN_KEPT);
      return { root: rootOf(path), path: `${folderOf(path)}/${nameOf(folder)}` };
    });
    if (!now) return true;
    const had = kept.get(id) ?? { data: [], rsrc: [] };
    const [first, last] = had[fork];
    kept.set(id, { ...had, [fork]: first ? [first, now] : [now] });
    if (last) await letGoOfKept(last);
    return true;
  }

  async function settled(id: string, how: Outcome): Promise<void> {
    const had = kept.get(id);
    kept.delete(id);
    // (The newest first: where the file is empty, that one takes its place.)
    const all = had ? [...had.data, ...had.rsrc].reverse() : [];
    if (how === "whole") for (const left of all) await letGoOfKept(left);
    else
      await settleKept(
        all,
        options,
        how === "emptied" ? "a file was emptied" : "a save was cut short",
        how === "cut short",
      );
  }

  /** The folders whose disks have not answered yet. */
  const silent = new Set<string>();
  /** What is free on the disk of the shared folder that `path` is in; null when
   *  it does not say in time. One that hangs is not asked again meanwhile: each
   *  question holds a thread until it is answered. */
  async function free(path: string): Promise<number | null> {
    const root = rootOf(path);
    if (silent.has(root)) return null;
    silent.add(root);
    const asked = (options.spaceOf ?? statfs)(root)
      .then(
        ({ bavail, bsize }) => bavail * bsize,
        () => null,
      )
      .finally(() => silent.delete(root));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null);
      }, options.spaceMs ?? SPACE_MS);
    });
    return Promise.race([asked, late]).finally(() => {
      clearTimeout(timer);
    });
  }

  return {
    stat,
    pathFor,
    async list(path) {
      const folder = await openWithin(rootOf(path), path, O_RDONLY | O_DIRECTORY, leadsOut);
      try {
        const through = `/proc/self/fd/${String(folder.fd)}`;
        const names = await readdir(through);
        const entries: FileEntry[] = [];
        while (names.length)
          for (const entry of await Promise.all(
            names.splice(0, AT_ONCE).map(async (name) => {
              const by = `${through}/${name}`;
              const info = await ifThere(lstat(by));
              return info && entryAt(by, `${path}/${name}`, info);
            }),
          ))
            if (entry) entries.push(entry);
        return entries;
      } finally {
        await folder.close();
      }
    },
    async readBlob(path) {
      const { id = "", size = 0 } = await mustStat(path);
      return bytesOf(path, id, 0, size);
    },
    async readFork(path) {
      const beside = await at(path, (by) => besideOf(by));
      if (!beside?.resource.size) return null;
      const own = besides(path);
      const { id = "" } = await mustStat(own);
      return bytesOf(own, id, beside.resource.at, beside.resource.size);
    },
    async write(path, record) {
      const file = await openWithin(changing(path), path, O_RDWR | O_CREAT | O_EXCL, leadsOut);
      let made: Stats;
      try {
        made = await file.stat();
      } finally {
        await file.close();
      }
      const id = idOf(made);
      paths.set(id, path);
      try {
        // What an earlier file of this name left beside it is not this one's.
        await at(path, async (by) => {
          if (await besideOf(by)) await unlink(besides(by));
        });
        return await setAside(id, record);
      } catch (error) {
        // Nobody would know of it, and the next try would make another.
        await at(path, (by) => removeMade(by, made));
        throw error;
      }
    },
    async writeById(id, record) {
      const { blob } = record as FileRecord & { blob?: Blob };
      const bytes = new Uint8Array((await blob?.arrayBuffer()) ?? new ArrayBuffer(0));
      const path = await on(id, async (by, path) => {
        const was = await lstat(by);
        if (idOf(was) !== id) throw failure("ENOENT", "it was replaced");
        // It stays the file the Mac knows, and what it held is beside it until
        // the new bytes are on the disk.
        await rewriteInPlace(by, was, bytes, () => Promise.resolve(), { owner: OWN_KEPT });
        return path;
      });
      return mustStat(path);
    },
    patchById: setAside,
    async patch(path, fields) {
      return setAside((await mustStat(path)).id ?? "", fields);
    },
    async statById(id) {
      const path = await pathFor(id);
      return path === null ? null : stat(path);
    },
    async renameById(id, { name }) {
      const path = await pathFor(id);
      if (path === null) throw failure("ENOENT", "it is gone");
      return moveById(id, `${folderOf(path)}/${name}`);
    },
    async removeById(id) {
      await on(id, async (by, path) => {
        const info = await lstat(by);
        if (info.isDirectory()) {
          await rmdir(by);
        } else if (info.size || (await besideOf(by))?.resource.size) {
          // Where there is no Trash it stays, and the Mac hears so.
          await options.trash.trash(by, path);
          // The file is gone: that is what the Mac has to hear.
          if ((await whoseBeside(by)) === "a Mac's")
            await options.trash.trash(besides(by), besides(path)).catch((error: unknown) => {
              console.warn(`[old-macs] ${besides(path)} stays there: ${String(error)}`);
            });
        } else {
          await unlink(by);
          if ((await whoseBeside(by)) === "a Mac's") await ifThere(unlink(besides(by)));
        }
      });
      paths.delete(id);
    },
    isWritablePath: (path) => shareOf(path)?.change === true,
    beginSession: () => Promise.resolve({ id: "", end: () => Promise.resolve() }),
    keepOld,
    settled,
    freeBytes: free,
    // (Where the disk does not say, the save itself finds out.)
    async quotaShortfall(bytes, path) {
      const left = await free(path);
      return left !== null && left < bytes ? "The disk is full." : null;
    },
    whole: {
      async mkdir(path) {
        changing(path);
        await at(path, (by) => mkdir(by));
        return mustStat(path);
      },
      moveById,
    },
  };
}

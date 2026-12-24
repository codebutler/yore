// The files an emulated program is given. What was looked at to decide whether
// it may start has to be what runs, whoever else writes to the folder
// meanwhile. So a program's folder is taken once, into memory: that is what the
// digest is made of, what the engine gets, and, with what the program itself
// writes, all it sees of the folder until it ends.

import { YoreError } from "../../../std/errors.ts";

/** A file or folder as the VFS lists it. */
export interface DriveRecord {
  name?: string;
  type?: string;
  size?: number;
  /** Tells one item from another, whatever it is called. */
  id?: unknown;
  forks?: Readonly<Record<string, Blob | undefined>> | null;
  /** Where it leads, when it is a link: the rest says what is there. */
  linkTarget?: unknown;
}

type MoveOver = { readonly overwrite: boolean };

/** The file operations an emulator's drives are made of. */
export interface DriveFiles {
  stat(path: string): Promise<DriveRecord | null>;
  /** With `hidden`, what a listing leaves out as well. */
  list(path: string, options?: { hidden?: boolean }): Promise<DriveRecord[]>;
  readBlob(path: string): Promise<Blob>;
  write(path: string, record: object): Promise<unknown>;
  mkdir(path: string): Promise<unknown>;
  remove(path: string): Promise<void>;
  /** Never onto a file that is there, unless `overwrite` says so. */
  move(from: string, to: string, opts?: MoveOver): Promise<unknown>;
  patch?(path: string, fields: object): Promise<unknown>;
  /** Moves a file to the Trash. `was` is where it goes back to from there. */
  throwAway?(path: string, was: string): Promise<unknown>;
  readFork?(path: string, name: string): Promise<Blob | null>;
  /** Where the path leads, on a disk with links. Default: the bound one's. */
  realPath?(path: string): Promise<string | null>;
}

export const notThere = (path: string) => new YoreError(`no such file: ${path}`, "ENOENT");
export const within = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

/** A link is a file, whatever it leads to. */
const isFolder = (it: DriveRecord) => it.type === "folder" && typeof it.linkTarget !== "string";

// The desktop's own `remove` and `move` take a folder with all that is in it, as
// the Trash and Filer want. A program's `rmdir` and `rename` never do: git, and
// `find … -exec rmdir`, remove folders until one refuses. So every way in for
// programs (an emulator's drive, a Linux guest or a virtual computer over 9P,
// the Yore Shell) goes through `removeOne` and `moveOne`.

/** For a folder that is about to go: that nothing is in it, also nothing the
 *  program does not see. One that cannot be listed is not known to be empty. */
export async function mustBeEmpty(files: Pick<DriveFiles, "list">, path: string): Promise<void> {
  if ((await files.list(path, { hidden: true })).length)
    throw new YoreError(`not empty: ${path}`, "ENOTEMPTY");
}

/** Removes what a program may: a file, a link and never what it leads to, or a
 *  folder with nothing in it. */
export async function removeOne(
  files: Pick<DriveFiles, "stat" | "list" | "remove">,
  path: string,
): Promise<void> {
  const it = await files.stat(path);
  if (!it) throw notThere(path);
  if (isFolder(it)) await mustBeEmpty(files, path);
  await files.remove(path);
}

/** Moves what a program may: with `overwrite` a file over a file, or a folder
 *  over one that `removeOne` would remove, and nothing over anything else. */
export async function moveOne(
  files: Pick<DriveFiles, "stat" | "list" | "move">,
  from: string,
  to: string,
  opts?: MoveOver,
): Promise<unknown> {
  const there = opts?.overwrite && from !== to ? await files.stat(to) : null;
  if (there) {
    const it = await files.stat(from);
    if (!it) throw notThere(from);
    // Another spelling of its own name is no other item.
    const itself = it.id !== undefined && it.id === there.id;
    if (!isFolder(there)) {
      if (isFolder(it)) throw new YoreError(`not a folder: ${to}`, "ENOTDIR");
    } else if (!isFolder(it)) throw new YoreError(`a folder: ${to}`, "EISDIR");
    else if (!itself) await mustBeEmpty(files, to);
  }
  return files.move(from, to, opts);
}

/** One file or folder as it was taken. */
export interface TakenFile {
  /** Its record; the forks are in memory. */
  readonly record: DriveRecord;
  /** Its bytes, in memory. Null: a folder. */
  readonly bytes: Uint8Array<ArrayBuffer> | null;
}

// A program's folder is taken whole, but a user's folder shouldn't drag the
// whole disk in. Sized for the biggest programs of Berrrywine's catalog
// (installed game demos nest data several folders deep, and Half-Life: Uplink
// is ~92 MB). What is over is not there for the program.
const MAX_DEPTH = 8;
const MAX_FILE = 128 * 1024 * 1024;
const MAX_TOTAL = 384 * 1024 * 1024;

/**
 * Whether the folder at `path`, a link in one of the folders `on`, leads to one
 * of those or to a folder around one: to follow it is to come by again, without
 * end. `on` is where one is and every folder a link was followed from on the way
 * there. One of which the disk cannot say where it leads counts as one that does.
 */
export async function linksUp(
  files: Pick<DriveFiles, "realPath">,
  path: string,
  on: readonly string[],
): Promise<boolean> {
  if (!files.realPath) return false;
  try {
    const to = await files.realPath(path);
    const from = await Promise.all(on.map(async (it) => files.realPath?.(it)));
    return to === null || from.some((it) => !it || to === "/" || within(it, to));
  } catch {
    return true;
  }
}

const inMemory = async (blob: Blob): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await blob.arrayBuffer());

async function takeFile(
  files: Pick<DriveFiles, "readBlob">,
  path: string,
  record: DriveRecord,
): Promise<TakenFile> {
  const bytes = await inMemory(await files.readBlob(path));
  const forks: Record<string, Blob> = {};
  for (const [name, fork] of Object.entries(record.forks ?? {}))
    if (fork instanceof Blob) forks[name] = new Blob([await inMemory(fork)]);
  return { record: { ...record, size: bytes.length, forks }, bytes };
}

/** Reads what is in `dir`, by path; `dir` itself is not in it. Not `deep`: only
 *  the files that lie in it, for a program that lies among other things. The
 *  `program` comes first, whatever its size, and then the smallest, so that a
 *  large file never takes the place of a library. A link that leads back up
 *  (`linksUp`) is left out. */
export async function takeFolder(
  files: Pick<DriveFiles, "list" | "readBlob" | "realPath">,
  dir: string,
  { deep = true, program = "" }: { deep?: boolean; program?: string } = {},
): Promise<Map<string, TakenFile>> {
  const taken = new Map<string, TakenFile>();
  const found: { path: string; record: DriveRecord }[] = [];
  const walk = async (folder: string, depth: number, from: readonly string[]): Promise<void> => {
    if (depth > MAX_DEPTH) return;
    for (const record of await files.list(folder).catch(() => [])) {
      if (!record.name) continue;
      const path = `${folder}/${record.name}`;
      if (record.type !== "folder") found.push({ path, record });
      else if (deep) {
        const on = typeof record.linkTarget === "string" ? [...from, folder] : from;
        if (on !== from && (await linksUp(files, path, on))) continue;
        taken.set(path, { record, bytes: null });
        await walk(path, depth + 1, on);
      }
    }
  };
  await walk(dir, 0, []);
  const order = ({ path, record }: (typeof found)[number]) =>
    path === program ? -1 : (record.size ?? 0);
  found.sort((a, b) => order(a) - order(b));
  let total = 0;
  for (const { path, record } of found) {
    const tooLarge = (size: number) =>
      path !== program && (size > MAX_FILE || total + size > MAX_TOTAL);
    // By what the listing says: on a real disk to open a file is to read it.
    if (tooLarge(record.size ?? 0)) break;
    try {
      if (tooLarge((await files.readBlob(path)).size)) continue;
      const file = await takeFile(files, path, record);
      total += file.bytes?.length ?? 0;
      taken.set(path, file);
    } catch {
      // Unreadable: not there for the program either.
    }
  }
  return taken;
}

/**
 * A folder as it was when it was taken, plus what is written through `over`.
 * What others change in it on the disk is not seen here, and what is written
 * here also goes to the disk.
 */
export class TakenFolder {
  readonly path: string;
  readonly #files: Map<string, TakenFile>;

  private constructor(path: string, files: Map<string, TakenFile>) {
    this.path = path;
    this.#files = files;
  }

  static async take(
    files: DriveFiles,
    path: string,
    which?: Parameters<typeof takeFolder>[2],
  ): Promise<TakenFolder> {
    return new TakenFolder(path, await takeFolder(files, path, which));
  }

  /** `disk` with this folder in place of the one there. */
  over<F extends DriveFiles>(disk: F): F & Required<Pick<DriveFiles, "patch" | "readFork">> {
    const held = this.#files;
    const inside = (path: string) => within(path, this.path);
    const put = (path: string, record: DriveRecord, bytes: TakenFile["bytes"]) => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      held.set(path, { record: { ...record, name, size: bytes?.length ?? 0 }, bytes });
    };
    const drop = (path: string) => {
      for (const it of held.keys()) if (within(it, path)) held.delete(it);
    };
    /** What is about to be moved, as the program sees it. */
    const all = async (path: string): Promise<[string, TakenFile][]> => {
      if (inside(path)) return [...held].filter(([it]) => within(it, path));
      const record = await disk.stat(path);
      if (!record) return [];
      if (record.type !== "folder") return [[path, await takeFile(disk, path, record)]];
      return [[path, { record, bytes: null }], ...(await takeFolder(disk, path))];
    };
    return {
      ...disk,
      stat: async (path: string) =>
        inside(path) && path !== this.path ? (held.get(path)?.record ?? null) : disk.stat(path),
      list: async (path: string, options?: { hidden?: boolean }) =>
        inside(path)
          ? [...held]
              .filter(([it]) => it.slice(0, it.lastIndexOf("/")) === path)
              .map(([, { record }]) => record)
          : disk.list(path, options),
      readBlob: async (path: string) => {
        if (!inside(path)) return disk.readBlob(path);
        const bytes = held.get(path)?.bytes;
        if (!bytes) throw notThere(path);
        return new Blob([bytes]);
      },
      readFork: async (path: string, name: string) =>
        inside(path)
          ? (held.get(path)?.record.forks?.[name] ?? null)
          : ((await disk.readFork?.(path, name)) ?? null),
      write: async (path: string, record: DriveRecord & { blob?: unknown }) => {
        const { blob, ...fields } = record;
        const bytes = inside(path) && blob instanceof Blob ? await inMemory(blob) : null;
        const done = await disk.write(path, record);
        if (bytes) put(path, { ...held.get(path)?.record, ...fields }, bytes);
        return done;
      },
      patch: async (path: string, fields: object) => {
        const before = held.get(path);
        if (inside(path) && !before) throw notThere(path);
        const done = await disk.patch?.(path, fields);
        if (before) put(path, { ...before.record, ...fields }, before.bytes);
        return done;
      },
      mkdir: async (path: string) => {
        const done = await disk.mkdir(path);
        if (inside(path) && path !== this.path && !held.has(path))
          put(path, { type: "folder" }, null);
        return done;
      },
      remove: async (path: string) => {
        // Somebody else may have put something in a folder, or taken it away.
        if (await disk.stat(path)) await removeOne(disk, path);
        drop(path);
      },
      ...(disk.throwAway && {
        throwAway: async (path: string, was: string) => {
          if (await disk.stat(path)) await disk.throwAway?.(path, was);
          drop(path);
        },
      }),
      move: async (from: string, to: string, opts?: MoveOver) => {
        const moving = inside(to) ? await all(from) : [];
        const done = await moveOne(disk, from, to, opts);
        drop(from);
        drop(to);
        for (const [it, { record, bytes }] of moving)
          put(to + it.slice(from.length), record, bytes);
        return done;
      },
    };
  }
}

// The real filesystem over Bun's `node:fs`: portable to any host Bun runs on.
// Only resolving an inode to its path is per-host (macOS: `/.vol`), so the
// root composing this passes it in.
import {
  closeSync,
  fstatSync,
  openSync,
  read as readDescriptor,
  statSync,
  watch as watchPath,
} from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  statfs,
  unlink,
  constants,
  type FileHandle,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  type RealFileAttributes,
  type RealFileHold,
  type RealFileOperations,
  type RealFileSource,
  type RealName,
  type RealStat,
  type RealWritten,
  type RealCopies,
} from "../real-files.ts";
import { YoreError } from "../../std/errors.ts";
import {
  anotherByNow,
  inFolderMade,
  isNameInOpen,
  leadsThroughOpen,
  sameInode,
  wayOf,
  withFolder,
} from "./open-folders.ts";
import { copyYoreAttributes } from "./real-file-attribute-copy.ts";
import type { FileBlobs } from "./real-file-blobs.ts";
import {
  copyRealItem,
  folderOnDisk,
  handleOnDisk,
  makeLink,
  modeOfCopy,
  moveRealItem,
  openAsSeen,
  replaceMeant,
  rewriteInPlace,
  temporaryFor,
  type Copies,
  type Exchange,
  type MoveTools,
  type RenameNew,
} from "./real-file-move.ts";

// macOS keeps every file's birth time (st_birthtime); on Linux Bun reads it
// with statx where the filesystem keeps one (ext4, btrfs, xfs, tmpfs), and a
// filesystem that keeps none reports 0, which is left out. Elsewhere
// `node:fs` may report the change time in its place, which a metadata write
// moves, so no birth time is reported.
const BIRTH_TIMES = process.platform === "darwin" || process.platform === "linux";

function realStat(info: Stats): RealStat {
  return {
    kind: info.isDirectory() ? "directory" : "file",
    size: info.isDirectory() ? 0 : info.size,
    modifiedAt: info.mtimeMs,
    device: info.dev,
    inode: info.ino,
    ...(BIRTH_TIMES && info.birthtimeMs > 0 ? { createdAt: info.birthtimeMs } : {}),
    ...(info.isFile() && info.nlink > 1 ? { links: info.nlink } : {}),
  };
}

const realCopies = (copies: Copies): RealCopies =>
  new Map(
    Array.from(copies, ([way, { was, made }]) => [
      way,
      { was: realStat(was), made: realStat(made) },
    ]),
  );

function code(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { code?: unknown }).code : null;
}

/** Whether nothing is there: it is gone, or a way that leads nowhere or round
 *  to itself. */
const isGone = (error: unknown): boolean =>
  ["ENOENT", "ENOTDIR", "ELOOP"].includes(String(code(error)));

/** Why a link is broken that `error` came of following. */
export const brokenBy = (error: unknown): "gone" | "closed" => (isGone(error) ? "gone" : "closed");

/** Where the link at `path` leads. What is there is not asked. */
async function targetOf(path: string): Promise<string> {
  const says = await readlink(path);
  // (Where its folder is, and not the way that led there.)
  const folder = leadsThroughOpen(path) ? await realpath(dirname(path)) : dirname(path);
  return resolve(folder, says);
}

/** What `path` is, and the link it is reached by when it is one. */
async function statOf(path: string): Promise<RealStat> {
  const own = await lstat(path);
  if (!own.isSymbolicLink()) return realStat(own);
  const { device, inode, createdAt } = realStat(own);
  const target = await targetOf(path);
  const link = { target, device, inode, ...(createdAt === undefined ? {} : { createdAt }) };
  try {
    return { ...realStat(await stat(path)), link };
  } catch (error) {
    return { ...realStat(own), link: { ...link, broken: brokenBy(error) } };
  }
}

/** The names in the folder at `path`, and what it says each is. */
async function namesOf(path: string): Promise<RealName[]> {
  const items = await readdir(path, { withFileTypes: true });
  const names = await Promise.all(
    items.map(async (item): Promise<RealName | null> => {
      const { name } = item;
      if (item.isDirectory()) return { name, kind: "directory" };
      if (item.isFile()) return { name, kind: "file" };
      if (!item.isSymbolicLink()) return { name, kind: "unknown" };
      try {
        return { name, kind: "link", target: await targetOf(join(path, name)) };
      } catch (error) {
        return isGone(error) ? null : { name, kind: "unknown" };
      }
    }),
  );
  return names.filter((item) => item !== null);
}

/** The items of the folder at `path`. */
async function listOf(path: string): Promise<{ name: string; stat: RealStat }[]> {
  const names = await readdir(path);
  const items = await Promise.all(
    names.map(async (name) => {
      try {
        return { name, stat: await statOf(join(path, name)) };
      } catch (error) {
        // Gone between readdir and stat. Of anything else it is not said that
        // it is not there: that would be taken for deleted.
        if (isGone(error)) return null;
        throw error;
      }
    }),
  );
  return items.filter((item) => item !== null);
}

/** How many links a path may lead through (macOS' and Linux' own limit is
 *  less): a ring of them ends here. */
const MAX_LINKS = 64;

/** See `RealFileOperations.placeOf`. */
async function placeOf(path: string, itself = false, links = 0): Promise<string> {
  const link = await lstat(path).then(
    (info) => info.isSymbolicLink(),
    (error: unknown) => {
      if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return false;
      throw error;
    },
  );
  if (!(link && itself))
    try {
      return await realpath(path);
    } catch (error) {
      if (code(error) !== "ENOENT" && code(error) !== "ENOTDIR") throw error;
    }
  const parent = dirname(path);
  if (parent === path) return path;
  const folder = await placeOf(parent, false, links);
  if (!link || itself) return join(folder, basename(path));
  if (links >= MAX_LINKS)
    throw Object.assign(new Error(`ELOOP: too many links: ${path}`), { code: "ELOOP" });
  return placeOf(resolve(folder, await readlink(path)), false, links + 1);
}

/** What watching a folder hands back (node:fs's FSWatcher is one). */
export interface FolderWatcher {
  close(): void;
  /** A watch can fail after it starts (EPERM on a protected folder). */
  on(event: "error", listener: (error: Error) => void): void;
}

/** A file opened to hold it: its descriptor, and how to let it go. */
export interface HeldDescriptor {
  readonly fd: number;
  close(): void;
}

/**
 * Opens `path` to hold it: read-only and non-blocking, so a FIFO or device
 * swapped in at the path cannot hang the open, and kept only when the
 * descriptor it opened is a regular file, whatever the path held a moment
 * before. Null otherwise.
 *
 * Synchronous, because scriptc's `node:fs/promises` `open` takes no numeric
 * flags, so this is the opener both runtimes compile. A Bun host passes
 * `bunOpenHeld` (real-file-holds.ts), which opens on Bun's thread pool.
 */
export function openHeld(path: string): Promise<HeldDescriptor | null> {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return Promise.resolve(null);
  }
  let regular = false;
  try {
    regular = fstatSync(fd).isFile();
  } catch {
    regular = false;
  }
  if (!regular) {
    closeSync(fd);
    return Promise.resolve(null);
  }
  return Promise.resolve({
    fd,
    close: () => {
      closeSync(fd);
    },
  });
}

/** The file that is open as `held`, until it is let go. */
function holding(held: HeldDescriptor): RealFileHold {
  let closed = false;
  return {
    stat() {
      if (closed) return null;
      try {
        const now = fstatSync(held.fd);
        return { ...realStat(now), links: now.nlink, changedAt: now.ctimeMs };
      } catch {
        return null;
      }
    },
    async read(at, count) {
      const bytes = new Uint8Array(count);
      let length = 0;
      while (length < count && !closed) {
        const read = await new Promise<number>((resolve, reject) => {
          readDescriptor(
            held.fd,
            bytes,
            length,
            count - length,
            at + length,
            (error, bytesRead) => {
              if (error) reject(error);
              else resolve(bytesRead);
            },
          );
        });
        if (!read) break;
        length += read;
      }
      return bytes.subarray(0, length);
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        held.close();
      } catch {
        // Already gone: nothing left to let go.
      }
    },
  };
}

export interface BunRealFileOptions {
  /** How a folder is watched (`node:fs` `watch` when none). The event "lost"
   *  says that not everything could be told. */
  readonly watchPath?: (
    path: string,
    options: { recursive: boolean },
    listener: (event: string, name: string | null) => void,
  ) => FolderWatcher;
  /** Yore attributes. A Bun host passes `bunRealFileAttributes()`
   *  (real-file-attributes.ts); it is injected rather than imported because
   *  this module is also compiled by scriptc, which has no `dlopen`. */
  readonly attributes?: RealFileAttributes | null;
  /** The rename that replaces nothing. A Bun host passes `bunRenameNew()`
   *  (real-file-rename.ts), injected for the same reason; without it a move
   *  claims the new name first. */
  readonly renameNew?: RenameNew | null;
  /** Two items that take each other's name in one step. A Bun host passes
   *  `bunExchange()`; without it what a guarded write replaces is set aside
   *  first. */
  readonly exchange?: Exchange | null;
  /** Opens the folders an operation works in (`withinFolders`, of
   *  open-folders.ts), injected for the same reason. What is reached through
   *  one is the item of that name itself: a link there is not followed. */
  readonly within?: RealFileOperations["within"] | null;
  /** How a file is opened to hold it (`openHeld` when none). */
  readonly openHeld?: (path: string) => Promise<HeldDescriptor | null>;
  /** Large files as Blobs that read them. A Bun host on Linux passes
   *  `createFileBlobs()` (real-file-blobs.ts); without it they are read whole. */
  readonly blobs?: Pick<FileBlobs, "open" | "keepOld"> | null;
  /** `inodePath` finds only files this process holds (RealFileOperations'
   *  `pathNeedsHold`). */
  readonly inodePathNeedsHold?: boolean;
}

/** How long a folder that seems to have gone is left before it is looked for. */
const GONE_MS = 50;

/** Which folder is at `path`, or null. A number is given again soon, so the time
 *  it was made is part of it. */
function folderAt(path: string): string | null {
  try {
    const { dev, ino, birthtimeMs } = statSync(path);
    return `${String(dev)}:${String(ino)}:${String(birthtimeMs)}`;
  } catch {
    return null;
  }
}

/** The bytes a volume still has for this user, from its `statfs`. */
export function availableDiskBytes(stats: {
  readonly bavail: bigint;
  readonly bsize: bigint;
}): number {
  const bytes = stats.bavail * stats.bsize;
  if (bytes < 0n) throw new Error("Invalid filesystem capacity");
  return Number(bytes > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : bytes);
}

/** Refuses what has no contents to read to the end: a device, a pipe or a
 *  socket, where a read has no end (`/dev/zero`) or waits for ever. */
async function requireContents(path: string, seen?: Stats): Promise<void> {
  const info = seen ?? (await stat(path));
  if (!info.isFile() && !info.isDirectory())
    throw new YoreError(`${path} is a device or a pipe, not a file`, "ENOTSUP");
}

const sizeOf = (content: Uint8Array | RealFileSource): number =>
  content instanceof Uint8Array ? content.length : content.size;

const bytesOf = async (content: Uint8Array | RealFileSource): Promise<Uint8Array> =>
  content instanceof Uint8Array ? content : readFile(content.path);

export function bunRealFileOperations(
  inodePath: (device: number, inode: number) => Promise<string | null>,
  options: BunRealFileOptions = {},
): RealFileOperations {
  // One signature: node:fs's `watch` is overloaded, and a compiled function
  // value (ScriptC) is one concrete signature.
  const watchFolder =
    options.watchPath ??
    ((
      path: string,
      watchOptions: { recursive: boolean },
      listener: (event: string, name: string | null) => void,
    ): FolderWatcher => {
      // Literal options: ScriptC lowers fs.watch only with them. The
      // watcher is handed back as a record of its own (ScriptC does not
      // coerce a class to a record shape).
      const watcher = watchOptions.recursive
        ? watchPath(path, { recursive: true }, listener)
        : watchPath(path, { recursive: false }, listener);
      return {
        close: () => {
          watcher.close();
        },
        on: (_event, onError) => {
          watcher.on("error", onError);
        },
      };
    });
  const attributes = options.attributes ?? null;
  const blobs = options.blobs ?? null;
  const tools: MoveTools = {
    renameNew: options.renameNew,
    exchange: options.exchange,
    attributes,
  };
  const openHold = options.openHeld ?? openHeld;
  /** Whether `path` is an item in a folder that is held open for this: it was
   *  no link when it was judged, and one that is there now is not followed. */
  const isExact = (path: string): boolean => Boolean(options.within) && isNameInOpen(path);
  /** Opens the file at `path`, to read it. */
  const openToRead = async (path: string): Promise<FileHandle> => {
    if (!isExact(path)) {
      await requireContents(path);
      return open(path, "r");
    }
    const was = await lstat(path);
    if (was.isDirectory()) throw new YoreError(`EISDIR: ${path} is a folder`, "EISDIR");
    if (!was.isSymbolicLink()) await requireContents(path, was);
    return openAsSeen(path, was);
  };
  const openToChange = async (path: string): Promise<FileHandle> =>
    isExact(path)
      ? openAsSeen(path, await lstat(path), constants.O_RDWR)
      : open(path, constants.O_RDWR);
  /** Runs `use` on the file or folder at `path` itself. */
  const onItself = async (path: string, use: (at: string) => Promise<void>): Promise<void> => {
    if (!isExact(path)) return use(path);
    const was = await lstat(path);
    if (was.isDirectory()) return withFolder(path, was, use);
    const file = await openAsSeen(path, was);
    try {
      await use((await wayOf(file)) ?? path);
    } finally {
      await file.close();
    }
  };
  /** What the open file is; `path` where the system has no way to it. */
  const statOpen = async (file: FileHandle, path: string): Promise<RealStat> =>
    realStat(await stat((await wayOf(file)) ?? path));
  /** What was written into `file`, which nobody can put another in the place of. */
  const written = async (
    file: FileHandle,
    path: string,
    holds: (stat: RealStat) => boolean,
  ): Promise<RealWritten> => {
    const way = (await wayOf(file)) ?? path;
    const now = realStat(await stat(way));
    const held = holds(now) ? await openHold(way).catch(() => null) : null;
    if (!held) return { stat: now, hold: null };
    const hold = holding(held);
    const its = hold.stat();
    if (its?.device === now.device && its.inode === now.inode) return { stat: now, hold };
    hold.close();
    return { stat: now, hold: null };
  };
  /** `made` as it is once it is closed, which on another computer may be what
   *  sets its time. What has its name by now is another when its number is;
   *  and where the time is another, whoever wrote those bytes set it. */
  const closed = async (
    path: string,
    made: RealWritten,
    bytes: Uint8Array | RealFileSource,
  ): Promise<RealWritten> => {
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile()) return made;
    const now = realStat(info);
    if (now.device !== made.stat.device || now.inode !== made.stat.inode) return made;
    if (now.size !== sizeOf(bytes)) return made;
    if (now.modifiedAt === made.stat.modifiedAt) return { ...made, stat: now };
    if (!(bytes instanceof Uint8Array)) return made;
    const file = await openAsSeen(path, info).catch(() => null);
    if (!file) return made;
    try {
      const same = Buffer.compare(await file.readFile(), bytes) === 0;
      const after = await lstat(path).catch(() => null);
      const isThat = after !== null && sameInode(after, info) && after.mtimeMs === info.mtimeMs;
      return same && isThat ? { ...made, stat: now } : made;
    } catch {
      return made;
    } finally {
      await file.close();
    }
  };
  /** Makes the file at `path`, open, with `content` in it. */
  const openNew = async (
    path: string,
    content: Uint8Array | RealFileSource,
    mode: number,
  ): Promise<FileHandle> => {
    const empty = await open(path, "wx", mode);
    let file = empty;
    try {
      if (content instanceof Uint8Array) {
        await file.writeFile(content);
        return file;
      }
      // (A clone is another file, and gets what this one had.)
      const { mode: had } = await empty.stat();
      await rm(path);
      await copyFile(content.path, path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      file = await open(path, "r+");
      await empty.close();
      if (attributes)
        for (const name of await attributes.list(path)) await attributes.remove(path, name);
      await file.chmod(had & 0o777);
      const now = new Date();
      await file.utimes(now, now);
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  };
  /** The same for one that only grew or was cut. */
  const closedAt = async (path: string, made: RealStat): Promise<RealStat> => {
    const info = await stat(path).catch(() => null);
    const now = info && realStat(info);
    return now?.device === made.device && now.inode === made.inode ? now : made;
  };
  return {
    ...(attributes
      ? {
          attributes: {
            ...attributes,
            set: (path, name, value) => onItself(path, (at) => attributes.set(at, name, value)),
            remove: (path, name) => onItself(path, (at) => attributes.remove(at, name)),
          },
        }
      : {}),
    ...(options.within ? { within: options.within } : {}),
    async stat(path) {
      try {
        return await statOf(path);
      } catch (error) {
        if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return null;
        throw error;
      }
    },
    async names(path) {
      return isExact(path) ? withFolder(path, null, namesOf) : namesOf(path);
    },
    async list(path) {
      if (isExact(path)) return withFolder(path, null, listOf);
      return listOf(path);
    },
    async read(path) {
      if (!isExact(path)) {
        await requireContents(path);
        return new Uint8Array(await readFile(path));
      }
      const file = await openToRead(path);
      try {
        return new Uint8Array(await file.readFile());
      } finally {
        await file.close();
      }
    },
    async readAt(path, at, count) {
      const file = await openToRead(path);
      try {
        const bytes = new Uint8Array(count);
        let length = 0;
        while (length < count) {
          const { bytesRead } = await file.read(bytes, length, count - length, at + length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        return bytes.subarray(0, length);
      } finally {
        await file.close();
      }
    },
    async truncate(path, length) {
      const file = await openToChange(path);
      let made: RealStat;
      try {
        await file.truncate(length);
        made = await statOpen(file, path);
      } finally {
        await file.close();
      }
      return closedAt(path, made);
    },
    async writeAt(path, offset, bytes) {
      const file = await openToChange(path);
      let made: RealStat;
      try {
        for (let done = 0; done < bytes.length; ) {
          const left = bytes.length - done;
          const { bytesWritten } = await file.write(bytes, done, left, offset + done);
          if (!bytesWritten)
            throw Object.assign(new Error(`EIO: not all of ${path} was taken`), { code: "EIO" });
          done += bytesWritten;
        }
        made = await statOpen(file, path);
      } finally {
        await file.close();
      }
      return closedAt(path, made);
    },
    async sync(path) {
      // To read is enough, and still allowed when the file was made read-only
      // after it was written; one that can only be written is opened for that.
      const file = await openToRead(path).catch((error: unknown) => {
        if (code(error) === "EACCES") return openToChange(path);
        throw error;
      });
      try {
        await file.sync(); // (also what was written through another handle)
      } finally {
        await file.close();
      }
      await folderOnDisk(dirname(path)); // a new file's name
    },
    async space(path) {
      for (let at = path; ; at = dirname(at)) {
        try {
          const volume = await statfs(at, { bigint: true });
          if (volume.blocks === 0n) return null;
          return {
            free: availableDiskBytes(volume),
            total: Number(volume.blocks * volume.bsize),
          };
        } catch (error) {
          // A folder to be made is on the volume of the one it is made in.
          if (code(error) !== "ENOENT" || dirname(at) === at) throw error;
        }
      }
    },
    ...(blobs
      ? {
          async openBlob(path: string, type: string) {
            if (!isExact(path)) return blobs.open(path, type);
            const file = await openToRead(path);
            try {
              return await blobs.open((await wayOf(file)) ?? path, type);
            } finally {
              await file.close();
            }
          },
        }
      : {}),
    async realPath(path) {
      try {
        return await realpath(path);
      } catch (error) {
        if (code(error) !== "ENOENT" && code(error) !== "ENOTDIR") throw error;
        // A name that is there and leads nowhere is a link, and not nothing.
        if (await lstat(path).catch(() => null)) throw error;
        return null;
      }
    },
    async write(path, content, holds = () => false, isMeant, isOld) {
      const meant =
        isMeant &&
        ((item: Stats | null) => !item?.isSymbolicLink() && isMeant(item && realStat(item)));
      // A symlink is saved through: its target gets the bytes and the link
      // stays a link. (A dangling link's target is created by writing
      // through it.)
      let target = path;
      const link = await lstat(path).catch(() => null);
      if (link?.isSymbolicLink()) {
        if (isExact(path) || isMeant) throw anotherByNow(path);
        try {
          target = await realpath(path);
        } catch (error) {
          if (code(error) !== "ENOENT") throw error;
          const file = await open(path, "w");
          let made: RealWritten;
          try {
            await file.writeFile(await bytesOf(content));
            made = await written(file, path, holds);
          } finally {
            await file.close();
          }
          return closed(await realpath(path).catch(() => path), made, content);
        }
      }
      const before = await stat(target).catch((error: unknown) => {
        if (code(error) === "ENOENT") return null;
        throw error;
      });
      // A file with several names (hard links) is one file: replacing it
      // would split the names apart, so it is rewritten in place.
      if (before && before.nlink > 1) {
        const made = await rewriteInPlace(
          target,
          before,
          await bytesOf(content),
          (file) => written(file, target, holds),
          { isMeant: meant, isOld, keepOld: blobs?.keepOld },
        );
        return closed(target, made, content);
      }
      const temp = temporaryFor(target);
      let made: RealWritten | null = null;
      try {
        // Nobody else reads the replacement of a private file, not even
        // before it has the original's permissions.
        const file = await openNew(temp, content, before ? 0o600 : 0o666);
        try {
          if (before) {
            // The document keeps its Yore attributes across the
            // replacement. A failure stops the save: the original stays,
            // rather than losing them silently.
            if (attributes) await copyYoreAttributes(attributes, target, temp);
            // It keeps the original's permissions (a private 0600 note
            // stays private) and, where allowed, its owner.
            await file.chown(before.uid, before.gid).catch(() => undefined);
            await file.chmod(modeOfCopy(before, await file.stat()));
          }
          // On the disk before it has the name: a computer that stops now
          // has the old document or the new one, and never an empty file.
          await handleOnDisk(file);
          made = await written(file, temp, holds);
        } finally {
          await file.close();
        }
        if (meant) await replaceMeant(temp, target, meant, tools, isOld);
        else await rename(temp, target);
        await folderOnDisk(dirname(target));
        return await closed(target, made, content);
      } catch (error) {
        made?.hold?.close();
        await rm(temp, { force: true });
        throw error;
      }
    },
    async append(path, bytes) {
      const { O_WRONLY, O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = constants;
      const file = await open(
        path,
        O_WRONLY | O_APPEND | O_CREAT | O_NONBLOCK | (isExact(path) ? O_NOFOLLOW : 0),
        0o666,
      ).catch((error: unknown) => {
        throw code(error) === "ELOOP" && isExact(path) ? anotherByNow(path) : error;
      });
      let made: RealStat;
      try {
        await file.appendFile(bytes);
        made = await statOpen(file, path);
      } finally {
        await file.close();
      }
      return closedAt(path, made);
    },
    async mkdir(path, recursive) {
      if (recursive) await inFolderMade(path, () => Promise.resolve());
      else await mkdir(path);
    },
    async move(from, to, { isMeant, ...how } = {}) {
      const asked = isMeant && ((was: Stats) => isMeant(realStat(was)));
      return realCopies(await moveRealItem(from, to, how, tools, asked));
    },
    async copy(from, to, watch) {
      return realCopies(await copyRealItem(from, to, tools, watch));
    },
    async link(path, target) {
      await makeLink(path, target);
    },
    async remove(path) {
      const info = await lstat(path);
      await (info.isDirectory() ? rmdir(path) : unlink(path));
    },
    async hold(path): Promise<RealFileHold | null> {
      const exact = isExact(path);
      const info = await (exact ? lstat(path) : stat(path)).catch(() => null);
      if (!info?.isFile()) return null;
      const held = await openHold(path).catch(() => null);
      if (!held) return null;
      try {
        if (exact && !sameInode(fstatSync(held.fd), info)) throw anotherByNow(path);
      } catch {
        held.close();
        return null;
      }
      return holding(held);
    },
    placeOf: (path, itself) => placeOf(path, itself),
    pathOfInode: inodePath,
    ...(options.inodePathNeedsHold ? { pathNeedsHold: true } : {}),
    async isWritable(path) {
      try {
        await access(path, constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    homeDirectory() {
      return homedir();
    },
    watch(path, onChange, watchOptions) {
      const recursive = watchOptions?.recursive ?? true;
      const onLost = watchOptions?.onLost;
      const onGone = watchOptions?.onGone;
      const folder = folderAt(path);
      let looking: ReturnType<typeof setTimeout> | null = null;
      const watcher = watchFolder(path, { recursive }, (event, name) => {
        // (On Linux a change of nothing says that too much changed at once.)
        if (event === "lost" || (event === "change" && !name && process.platform === "linux")) {
          onLost?.();
          return;
        }
        onChange(name ? join(path, name) : path);
        // The folder's own end comes with no name, or with its own: so may what
        // is in it, and it is looked at once for all that comes together.
        if (!onGone || looking || (name && name !== basename(path))) return;
        looking = setTimeout(() => {
          looking = null;
          if (folder === null || folderAt(path) !== folder) onGone();
        }, GONE_MS);
      });
      const close = () => {
        if (looking) clearTimeout(looking);
        looking = null;
        watcher.close();
      };
      // A recursive watch can fail after it starts (EPERM on a protected
      // folder created inside it). An FSWatcher error with no listener would
      // crash the app: report it as the folder going unwatched instead.
      watcher.on("error", (error: unknown) => {
        console.warn(`[real-files] cannot watch ${path}:`, error);
        close();
      });
      return close;
    },
  };
}

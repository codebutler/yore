// The real filesystem over Bun's `node:fs`: portable to any host Bun runs on.
// Only resolving an inode to its path is per-host (macOS: `/.vol`), so the
// root composing this passes it in.
import {
  closeSync,
  fstatSync,
  openSync,
  read as readDescriptor,
  watch as watchPath,
} from "node:fs";
import {
  access,
  appendFile,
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
  symlink,
  truncate,
  unlink,
  writeFile,
  constants,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  type RealFileAttributes,
  type RealFileHold,
  type RealFileOperations,
  type RealStat,
} from "../real-files.ts";
import { YoreError } from "../../std/errors.ts";
import { copyYoreAttributes } from "./real-file-attribute-copy.ts";
import {
  copyRealItem,
  folderOnDisk,
  handleOnDisk,
  modeOfCopy,
  moveRealItem,
  rewriteInPlace,
  temporaryIn,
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

function code(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { code?: unknown }).code : null;
}

/** What `path` is, and the link it is reached by when it is one. */
async function statOf(path: string): Promise<RealStat> {
  const own = await lstat(path);
  if (!own.isSymbolicLink()) return realStat(own);
  const { device, inode, createdAt } = realStat(own);
  const target = resolve(dirname(path), await readlink(path));
  const found = await stat(path).catch((error: unknown) => {
    // One that leads nowhere, or round to itself.
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(String(code(error)))) throw error;
    // What it leads to may not be looked at (a closed folder, a server that
    // is gone). The link is there all the same.
    return own;
  });
  return {
    ...realStat(found),
    link: { target, device, inode, ...(createdAt === undefined ? {} : { createdAt }) },
  };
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
  /** How a file is opened to hold it (`openHeld` when none). */
  readonly openHeld?: (path: string) => Promise<HeldDescriptor | null>;
  /** Large files as Blobs that read them. A Bun host on Linux passes
   *  `createFileBlobs()`'s (real-file-blobs.ts); without it they are read
   *  whole. */
  readonly openBlob?: RealFileOperations["openBlob"];
  /** `inodePath` finds only files this process holds (RealFileOperations'
   *  `pathNeedsHold`). */
  readonly inodePathNeedsHold?: boolean;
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
async function requireContents(path: string): Promise<void> {
  const info = await stat(path);
  if (!info.isFile() && !info.isDirectory())
    throw new YoreError(`${path} is a device or a pipe, not a file`, "ENOTSUP");
}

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
  const tools: MoveTools = { renameNew: options.renameNew, attributes };
  const openHold = options.openHeld ?? openHeld;
  return {
    ...(attributes ? { attributes } : {}),
    async stat(path) {
      try {
        return await statOf(path);
      } catch (error) {
        if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return null;
        throw error;
      }
    },
    async list(path) {
      const names = await readdir(path);
      const items = await Promise.all(
        names.map(async (name) => {
          try {
            return { name, stat: await statOf(join(path, name)) };
          } catch (error) {
            // Gone between readdir and stat, or a link that leads nowhere
            // or round to itself. Or an item nothing can be known of (where
            // a drive or a server was that is gone): the rest are there.
            if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(String(code(error))))
              console.warn(`[real-files] ${join(path, name)} is left out:`, error);
            return null;
          }
        }),
      );
      return items.filter((item) => item !== null);
    },
    async read(path) {
      await requireContents(path);
      return new Uint8Array(await readFile(path));
    },
    async readAt(path, at, count) {
      await requireContents(path);
      const file = await open(path, "r");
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
    truncate: (path, length) => truncate(path, length),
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
    ...(options.openBlob ? { openBlob: options.openBlob } : {}),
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
    async write(path, bytes) {
      // A symlink is saved through: its target gets the bytes and the link
      // stays a link. (A dangling link's target is created by writing
      // through it.)
      let target = path;
      const link = await lstat(path).catch(() => null);
      if (link?.isSymbolicLink()) {
        try {
          target = await realpath(path);
        } catch (error) {
          if (code(error) !== "ENOENT") throw error;
          await writeFile(path, bytes);
          return;
        }
      }
      const before = await stat(target).catch((error: unknown) => {
        if (code(error) === "ENOENT") return null;
        throw error;
      });
      // A file with several names (hard links) is one file: replacing it
      // would split the names apart, so it is rewritten in place.
      if (before && before.nlink > 1) {
        await rewriteInPlace(target, before, bytes);
        return;
      }
      const temp = temporaryIn(dirname(target));
      try {
        // Nobody else reads the replacement of a private file, not even
        // before it has the original's permissions.
        const file = await open(temp, "wx", before ? 0o600 : 0o666);
        try {
          await file.writeFile(bytes);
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
        } finally {
          await file.close();
        }
        await rename(temp, target);
        await folderOnDisk(dirname(target));
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
    },
    async append(path, bytes) {
      await appendFile(path, bytes);
    },
    async mkdir(path, recursive) {
      if (recursive) await mkdir(path, { recursive: true });
      else await mkdir(path);
    },
    move: (from, to, how = {}) => moveRealItem(from, to, how, tools),
    copy: (from, to) => copyRealItem(from, to, tools),
    async link(path, target) {
      await symlink(target, path);
    },
    async remove(path) {
      const info = await lstat(path);
      if (info.isDirectory()) {
        // Links that lead nowhere are in no listing, so all that is left of a
        // folder that was emptied by one goes with it.
        const left = await Promise.all(
          (await readdir(path)).map(async (name) => {
            const item = join(path, name);
            const found = await statOf(item).catch(() => null);
            return found === null && (await lstat(item)).isSymbolicLink() ? item : null;
          }),
        );
        if (left.every((item) => item !== null)) for (const item of left) await unlink(item);
        await rmdir(path);
      } else await unlink(path);
    },
    async hold(path): Promise<RealFileHold | null> {
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) return null;
      const held = await openHold(path).catch(() => null);
      if (!held) return null;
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
      const watcher = watchFolder(path, { recursive }, (event, name) => {
        if (event === "lost") onLost?.();
        else onChange(name ? join(path, name) : path);
      });
      // A recursive watch can fail after it starts (EPERM on a protected
      // folder created inside it). An FSWatcher error with no listener would
      // crash the app: report it as the folder going unwatched instead.
      watcher.on("error", (error: unknown) => {
        console.warn(`[real-files] cannot watch ${path}:`, error);
        watcher.close();
      });
      return () => {
        watcher.close();
      };
    },
  };
}

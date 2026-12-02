// The real filesystem over Bun's `node:fs`: portable to any host Bun runs on.
// Only resolving an inode to its path is per-host (macOS: `/.vol`), so the
// root composing this passes it in.
import { fstatSync, watch as watchPath } from "node:fs";
import {
  access,
  appendFile,
  chmod,
  chown,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
  constants,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  REAL_WRITE_TEMP_PREFIX,
  type RealFileAttributes,
  type RealFileHold,
  type RealFileOperations,
  type RealStat,
} from "../real-files.ts";
import { copyYoreAttributes } from "./real-file-attribute-copy.ts";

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
  };
}

function code(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { code?: unknown }).code : null;
}

let sequence = 0;

/** What watching a folder hands back (node:fs's FSWatcher is one). */
export interface FolderWatcher {
  close(): void;
  /** A watch can fail after it starts (EPERM on a protected folder). */
  on(event: "error", listener: (error: Error) => void): void;
}

export interface BunRealFileOptions {
  /** How a folder is watched (`node:fs` `watch` when none: tests pass a fake). */
  readonly watchPath?: (
    path: string,
    options: { recursive: boolean },
    listener: (event: string, name: string | null) => void,
  ) => FolderWatcher;
  /** Yore attributes. A Bun host passes `bunRealFileAttributes()`
   *  (real-file-attributes.ts); it is injected rather than imported because
   *  this module is also compiled by scriptc, which has no `dlopen`. */
  readonly attributes?: RealFileAttributes | null;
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
  return {
    ...(attributes ? { attributes } : {}),
    async stat(path) {
      try {
        return realStat(await stat(path));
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
            return { name, stat: realStat(await stat(join(path, name))) };
          } catch (error) {
            // Gone between readdir and stat, or a dangling link.
            if (code(error) === "ENOENT") return null;
            throw error;
          }
        }),
      );
      return items.filter((item) => item !== null);
    },
    async read(path) {
      return new Uint8Array(await readFile(path));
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
        await writeFile(target, bytes);
        return;
      }
      sequence += 1;
      const temp = join(
        dirname(target),
        `${REAL_WRITE_TEMP_PREFIX}${String(process.pid)}-${String(sequence)}-${basename(target)}`,
      );
      try {
        await writeFile(temp, bytes);
        if (before) {
          // The replacement keeps the original's permissions (a private
          // 0600 note stays private) and, where allowed, its owner. A mode
          // passed to writeFile would be cut by the umask: chmod is exact.
          // (chown first: it may clear set-id bits the chmod restores.)
          await chown(temp, before.uid, before.gid).catch(() => undefined);
          await chmod(temp, before.mode & 0o7777);
          // The document keeps its Yore attributes across the
          // replacement. A failure stops the save: the original stays,
          // rather than losing them silently.
          if (attributes) await copyYoreAttributes(attributes, target, temp);
        }
        await rename(temp, target);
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
    async move(from, to) {
      await rename(from, to);
    },
    async copy(from, to) {
      await copyFile(from, to);
    },
    async remove(path) {
      const info = await stat(path);
      if (info.isDirectory()) await rmdir(path);
      else await unlink(path);
    },
    async hold(path): Promise<RealFileHold | null> {
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) return null;
      const handle = await open(path, "r").catch(() => null);
      if (!handle) return null;
      let closed = false;
      return {
        stat() {
          if (closed) return null;
          try {
            const now = fstatSync(handle.fd);
            return { ...realStat(now), links: now.nlink };
          } catch {
            return null;
          }
        },
        close() {
          if (closed) return;
          closed = true;
          void handle.close().catch(() => undefined);
        },
      };
    },
    pathOfInode: inodePath,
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
      const watcher = watchFolder(path, { recursive }, (_event, name) => {
        onChange(name ? join(path, name) : path);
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

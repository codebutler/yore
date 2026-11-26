// The real filesystem over Bun's `node:fs`: portable to any host Bun runs on.
// Only resolving an inode to its path is per-host (macOS: `/.vol`), so the
// root composing this passes it in.
import { watch as watchPath, type FSWatcher } from "node:fs";
import {
  access,
  appendFile,
  copyFile,
  mkdir,
  readdir,
  readFile,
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
import type { RealFileOperations, RealStat } from "../real-files.ts";

function realStat(info: Stats): RealStat {
  return {
    kind: info.isDirectory() ? "directory" : "file",
    size: info.isDirectory() ? 0 : info.size,
    modifiedAt: info.mtimeMs,
    device: info.dev,
    inode: info.ino,
  };
}

function code(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { code?: unknown }).code : null;
}

/** The prefix of the temporary file an atomic write renames into place. */
export const ATOMIC_WRITE_PREFIX = ".yore-write-";

let sequence = 0;

export function bunRealFileOperations(
  inodePath: (device: number, inode: number) => Promise<string | null>,
): RealFileOperations {
  return {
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
      sequence += 1;
      const temp = join(
        dirname(path),
        `${ATOMIC_WRITE_PREFIX}${String(process.pid)}-${String(sequence)}-${basename(path)}`,
      );
      try {
        await writeFile(temp, bytes);
        await rename(temp, path);
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
    },
    async append(path, bytes) {
      await appendFile(path, bytes);
    },
    async mkdir(path, recursive) {
      await mkdir(path, { recursive });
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
    watch(path, onChange) {
      const watcher: FSWatcher = watchPath(path, { recursive: true }, (_event, name) => {
        onChange(name ? join(path, name) : path);
      });
      return () => {
        watcher.close();
      };
    },
  };
}

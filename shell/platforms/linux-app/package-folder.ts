// The files of "files" packages (Butler's models) in a folder of the user's:
//   <folder>/<scope>/<key>
// each under its own name, so that a program can open it. A file of gigabytes
// is written as it comes and never held in memory; one whose download was cut
// off goes on where it stopped. It has its name only once it is whole and
// right, so whoever finds it by name can use it.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  link,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { xdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import type { FileStore } from "../../../sdk/system/packages/internal/file-store.ts";
import type { FileSpec } from "../../../sdk/system/packages/internal/files-install.ts";
import { linuxYoreFolders } from "./folders.ts";

/** The folder of the user whose session this is, beside the discs. */
export const packageFilesFolder = (): string =>
  join(linuxYoreFolders(xdgFolders(process.env, homedir())).appData, "packages/Files");

/** What stays free on the disk: a full one stops more than a download. */
const SPARE_BYTES = 512 * 1024 * 1024;
const READ_BYTES = 4 * 1024 * 1024;

/** A name that is one file's in its folder, whatever is in it. */
const plain = (name: string) =>
  encodeURIComponent(name).replace(/^\.+/, (dots) => "_".repeat(dots.length));

/** Where file `key` of `scope` is, there or not. */
export const packageFilePath = (folder: string, scope: string, key: string): string =>
  join(folder, plain(scope), plain(key));

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

const isCode = (error: unknown, code: string) =>
  error instanceof Error && "code" in error && error.code === code;

/** Takes the download of `path` for this process; throws while another that
 *  still runs has it. */
async function claim(path: string): Promise<() => Promise<void>> {
  const lock = `${path}.lock`;
  const mine = `${lock}.${randomUUID().slice(0, 8)}`;
  // A name two cannot have both, that says whose it is from the start.
  await writeFile(mine, String(process.pid));
  try {
    for (let tries = 0; ; tries++) {
      try {
        await link(mine, lock);
        return () => rm(lock, { force: true });
      } catch (error) {
        if (!isCode(error, "EEXIST")) throw error;
      }
      const owner = Number(await readFile(lock, "utf8").catch(() => ""));
      if (tries > 0 || (owner && owner !== process.pid && isRunning(owner)))
        throw new Error("Another Yore program is already downloading this.");
      await rm(lock, { force: true });
    }
  } finally {
    await unlink(mine).catch(() => {});
  }
}

/** Whether process `pid` runs, and is one of Yore's: a number is used again. */
function isRunning(pid: number): boolean {
  try {
    return readFileSync(`/proc/${String(pid)}/cmdline`, "utf8").includes("yore");
  } catch {
    // Where there is no /proc, one that can be asked runs.
    if (existsSync("/proc/self")) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
}

async function fetchInto(
  path: string,
  file: FileSpec,
  {
    fetchImpl,
    signal,
    onProgress,
  }: {
    readonly fetchImpl: typeof fetch;
    readonly signal: AbortSignal;
    readonly onProgress: (loaded: number) => void;
  },
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const release = await claim(path);
  try {
    // Named by its content: a part of another release is not gone on with.
    const part = `${path}.${file.sha256.slice(0, 12)}.part`;
    const there = await stat(part).then(
      (entry) => entry.size,
      () => 0,
    );
    const free = await statfs(dirname(path));
    const needed = file.bytes - there + SPARE_BYTES;
    if (free.bavail * free.bsize < needed)
      throw new Error(
        `Not enough disk space. Free up ${gigabytes(needed - free.bavail * free.bsize)} and try again.`,
      );
    const hash = createHash("sha256");
    const output = await open(part, "a+");
    try {
      let loaded = 0;
      // What came before is read again: it counts only as what it is now.
      while (loaded < there && there <= file.bytes) {
        signal.throwIfAborted();
        const { bytesRead, buffer } = await output.read(
          Buffer.allocUnsafe(READ_BYTES),
          0,
          READ_BYTES,
          loaded,
        );
        if (!bytesRead) break;
        hash.update(buffer.subarray(0, bytesRead));
        loaded += bytesRead;
        onProgress(loaded);
      }
      if (there > file.bytes) await output.truncate(0);
      if (loaded < file.bytes) {
        const response = await fetchImpl(file.url, {
          signal,
          ...(loaded ? { headers: { Range: `bytes=${String(loaded)}-` } } : {}),
        });
        if (!response.ok)
          throw new Error(
            `The server refused the download (${String(response.status)}). Try again later.`,
          );
        if (!response.body) throw new Error("The download failed. Try again.");
        // One that sends it all from the start is begun again.
        if (loaded && response.status !== 206) {
          await response.body.cancel();
          await output.truncate(0);
          throw new Error("The download was interrupted. Try again.");
        }
        for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) {
          signal.throwIfAborted();
          loaded += piece.length;
          // No more is written than was asked for, whatever the server sends.
          if (loaded > file.bytes) {
            await output.truncate(0);
            throw new Error("The download is damaged. Try again.");
          }
          await output.appendFile(piece);
          hash.update(piece);
          onProgress(loaded);
        }
        if (loaded < file.bytes)
          throw new Error("The download was interrupted. Try again to resume it.");
      }
      if (hash.digest("hex") !== file.sha256) {
        await output.truncate(0);
        throw new Error("The download is damaged. Try again.");
      }
      // It was added to only here, or it is not what was checked.
      if ((await output.stat()).size !== file.bytes) {
        await output.truncate(0);
        throw new Error("The download is damaged. Try again.");
      }
      await output.sync();
    } finally {
      await output.close();
    }
    await rename(part, path);
  } finally {
    await release();
  }
}

/** The store of the files in `folder`. */
export function packageFolder(folder: string): FileStore {
  const pathOf = (scope: string, key: string) => packageFilePath(folder, scope, key);
  return {
    keeps: "folder",
    has: (scope, key) =>
      stat(pathOf(scope, key)).then(
        () => true,
        () => false,
      ),
    async put(scope, key, blob) {
      const path = pathOf(scope, key);
      const next = `${path}.${randomUUID().slice(0, 8)}.new`;
      await mkdir(dirname(path), { recursive: true });
      try {
        await writeFile(next, new Uint8Array(await blob.arrayBuffer()));
        await rename(next, path);
      } catch (error) {
        await rm(next, { force: true });
        throw error;
      }
    },
    async read(scope, key) {
      try {
        return new Blob([await readFile(pathOf(scope, key))]);
      } catch (error) {
        if (isCode(error, "ENOENT")) return null;
        throw error;
      }
    },
    async delete(scope, key) {
      try {
        await unlink(pathOf(scope, key));
        return true;
      } catch (error) {
        if (isCode(error, "ENOENT")) return false;
        throw error;
      }
    },
    fetchInto: (file, options) => fetchInto(pathOf(file.scope, file.key), file, options),
  };
}

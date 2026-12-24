// Copies of real files that share their blocks, in a folder of Yore's
// (../real-file-clones.ts), over Bun's `node:fs`. What a file takes is the
// system's to say, and injected (real-file-space.ts).
import { constants, openAsBlob } from "node:fs";
import { chmod, copyFile, lstat, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { RealFileClones, RealFileSpace } from "../real-file-clones.ts";
import { privateFolder } from "./private-folder.ts";

export interface FileCloneTools {
  readonly space: (path: string) => Promise<RealFileSpace | null>;
  /** Makes `to`, which is not there, a copy of `from` that takes no space, or
   *  rejects. */
  readonly clone?: (from: string, to: string) => Promise<void>;
  /** Lets a file be changed and deleted: a clone of a locked one is locked. */
  readonly unlock?: ((path: string) => void) | null;
}

const cloneFile = (from: string, to: string) =>
  copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);

export function realFileClones(
  folder: string,
  { space, clone = cloneFile, unlock }: FileCloneTools,
): RealFileClones {
  const pathOf = (name: string) => join(folder, name);
  const remove = (name: string) => rm(pathOf(name), { force: true });
  return {
    pathOf,
    remove,
    async take(path) {
      const name = crypto.randomUUID();
      try {
        privateFolder(folder);
        await clone(path, pathOf(name));
        const { size } = await lstat(pathOf(name));
        unlock?.(pathOf(name));
        await chmod(pathOf(name), 0o600);
        if ((await lstat(pathOf(name))).size !== size) throw new Error("the copy changed");
        return name;
      } catch {
        // Another volume, or one that cannot.
        await remove(name).catch(() => undefined);
        return null;
      }
    },
    space: (path) => space(path).catch(() => null),
    blob: (name, type) => openAsBlob(pathOf(name), { type }),
    async sync(name) {
      for (const path of [pathOf(name), folder]) {
        const file = await open(path, "r");
        try {
          await file.sync();
        } finally {
          await file.close();
        }
      }
    },
    async madeBefore(time) {
      const names = await readdir(folder).catch(() => []);
      const old: string[] = [];
      for (const name of names) {
        // (A copy may have the original's other times.)
        const info = await lstat(pathOf(name)).catch(() => null);
        if (info?.isFile() && info.ctimeMs < time) old.push(name);
      }
      return old;
    },
  };
}

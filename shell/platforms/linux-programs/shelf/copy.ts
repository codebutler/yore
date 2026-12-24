// Copies of folders that somebody else may write to: a neighbor's, a file
// server's. While one is walked, a folder in it can become a link, and by its
// path files of this computer would come into the copy. So each folder is
// reached through the open one it is in, and what is copied is the file that was
// opened and looked at.
import { closeSync, constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rm, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import { freshFolder, isIn, isName } from "./folders.ts";
import { holdAnyFolder } from "./held.ts";

const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
const PIECE = 1 << 20;

/** Copies what is in the folder `from`, no part of whose path is a link, into
 *  the new folder `to`; or only the files `names` of it. Links and pipes stay
 *  out: what a link leads to is not in the folder. The user can change and
 *  remove the copy, also where the original may only be read. */
export async function copyInto(from: string, to: string, names?: readonly string[]): Promise<void> {
  for (const name of names ?? [])
    if (!isName(name)) throw new Error(`${name} is not the name of a file.`);
  if (!names && isIn(from, await realpath(to)))
    throw new Error(`${from} can’t be copied into itself.`);
  const held = holdAnyFolder(from);
  try {
    if (names) for (const name of names) await copyItem(held, name, to, false);
    else await copyAll(held, to);
  } finally {
    closeSync(held);
  }
}

const through = (held: number) => `/proc/self/fd/${String(held)}`;

async function copyAll(held: number, to: string): Promise<void> {
  for (const name of await readdir(through(held))) await copyItem(held, name, to, true);
}

/** Copies `name` in the open folder `held` into `to`; `deep`: also a folder. */
async function copyItem(held: number, name: string, to: string, deep: boolean): Promise<void> {
  const by = `${through(held)}/${name}`;
  // (To open a pipe or a device can do something to it.)
  const seen = await lstat(by);
  if (!seen.isFile() && !seen.isDirectory()) return;
  const item = await open(by, O_RDONLY | O_NOFOLLOW | O_NONBLOCK).catch((error: unknown) => {
    // It is a link by now.
    if ((error as { code?: unknown } | null)?.code === "ELOOP") return null;
    throw error;
  });
  if (!item) return;
  try {
    const info = await item.stat();
    // Nobody else gets to write to it, and its owner does.
    const mode = info.mode & 0o755;
    const copy = join(to, name);
    if (info.isFile()) await copyBytes(item, copy, mode | 0o600);
    else if (info.isDirectory() && deep) {
      await mkdir(copy, { mode: mode | 0o700 });
      await copyAll(item.fd, copy);
    }
  } finally {
    await item.close();
  }
}

async function copyBytes(from: FileHandle, to: string, mode: number): Promise<void> {
  const copy = await open(to, "wx", mode);
  try {
    const piece = new Uint8Array(PIECE);
    for (;;) {
      const { bytesRead } = await from.read(piece, 0, piece.length, null);
      if (!bytesRead) return;
      for (let at = 0; at < bytesRead; )
        at += (await copy.write(piece, at, bytesRead - at, null)).bytesWritten;
    }
  } finally {
    await copy.close();
  }
}

/** A new folder for `name` in `parent`, once `fill` put into it what belongs
 *  there, by where it really is. When that fails, there is none. */
export async function filledFolder(
  parent: string,
  name: string,
  fill: (folder: string) => Promise<void>,
): Promise<string> {
  const folder = await realpath(await freshFolder(parent, name));
  try {
    await fill(folder);
    return folder;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

/** A copy of the folder `from` in `parent`, by where it really is. */
export const copyFolder = (from: string, parent: string): Promise<string> =>
  filledFolder(parent, basename(from), (to) => copyInto(from, to));

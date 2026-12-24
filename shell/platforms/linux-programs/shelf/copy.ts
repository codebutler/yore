// Copies of folders that somebody else may write to: a neighbor's, a file
// server's. While one is walked, a folder in it can become a link, and by its
// path files of this computer would come into the copy. So each folder is
// reached through the open one it is in, and what is copied is the file that was
// opened and looked at.
import { closeSync, constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rm,
  type FileHandle,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { freshFolder, isIn, isName } from "./folders.ts";
import { holdAnyFolder, holdFile } from "./held.ts";

const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
const PIECE = 1 << 20;

/** A link that a copy goes without. */
export interface LeftOut {
  /** Where it is in the folder. */
  readonly path: string;
  /** What it says. */
  readonly to: string;
}

const NOWHERE = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EACCES"]);

/** The file in `folder` that the link at `by` leads to, by where it really is.
 *  Null: it leads out of there, to a folder, or nowhere. */
async function fileInside(folder: string, by: string): Promise<string | null> {
  try {
    const real = await realpath(by);
    return isIn(folder, real) && (await lstat(real)).isFile() ? real : null;
  } catch (error) {
    if (NOWHERE.has(String((error as { code?: unknown } | null)?.code))) return null;
    throw error;
  }
}

/** What the link at `path` in `folder` says, when a copy of the folder goes
 *  without it. Null: there is no link, or the file it leads to is copied. */
export async function leftOut(folder: string, path: string): Promise<string | null> {
  const by = join(folder, path);
  if (!(await lstat(by)).isSymbolicLink() || (await fileInside(folder, by)) !== null) return null;
  return readlink(by);
}

/** Copies what is in the folder `from`, no part of whose path is a link, into
 *  the new folder `to`; or only the files `names` of it. A link to a file in
 *  `from` is that file in the copy. Other links stay out, and are what this
 *  gives, and so do pipes. The user can change and remove the copy, also where
 *  the original may only be read. */
export async function copyInto(
  from: string,
  to: string,
  names?: readonly string[],
): Promise<LeftOut[]> {
  for (const name of names ?? [])
    if (!isName(name)) throw new Error(`${name} is not the name of a file.`);
  if (!names && isIn(from, await realpath(to)))
    throw new Error(`${from} can’t be copied into itself.`);
  const held = holdAnyFolder(from);
  try {
    const copying: Copying = { from, deep: !names, left: [] };
    if (names) for (const name of names) await copyItem(copying, held, name, to, name);
    else await copyAll(copying, held, to, "");
    return copying.left;
  } finally {
    closeSync(held);
  }
}

interface Copying {
  readonly from: string;
  /** Also the folders in it. */
  readonly deep: boolean;
  readonly left: LeftOut[];
}

const through = (held: number) => `/proc/self/fd/${String(held)}`;

async function copyAll(copying: Copying, held: number, to: string, within: string): Promise<void> {
  for (const name of await readdir(through(held)))
    await copyItem(copying, held, name, to, within ? `${within}/${name}` : name);
}

/** Opens what is copied for `by`, which is at `path` in the folder. */
async function openItem({ from, left }: Copying, by: string, path: string) {
  // (To open a pipe or a device can do something to it.)
  const seen = await lstat(by);
  if (seen.isSymbolicLink()) {
    const file = await fileInside(from, by);
    // (By a path no part of which is a link, so it is in there.)
    if (file !== null) return holdFile(file);
    left.push({ path, to: await readlink(by) });
    return null;
  }
  if (!seen.isFile() && !seen.isDirectory()) return null;
  return open(by, O_RDONLY | O_NOFOLLOW | O_NONBLOCK).catch((error: unknown) => {
    // It is a link by now.
    if ((error as { code?: unknown } | null)?.code === "ELOOP") return null;
    throw error;
  });
}

/** Copies `name` in the open folder `held` into `to`. */
async function copyItem(
  copying: Copying,
  held: number,
  name: string,
  to: string,
  path: string,
): Promise<void> {
  const item = await openItem(copying, `${through(held)}/${name}`, path);
  if (!item) return;
  try {
    const info = await item.stat();
    // Nobody else gets to write to it, and its owner does.
    const mode = info.mode & 0o755;
    const copy = join(to, name);
    if (info.isFile()) await copyBytes(item, copy, mode | 0o600);
    else if (info.isDirectory() && copying.deep) {
      await mkdir(copy, { mode: mode | 0o700 });
      await copyAll(copying, item.fd, copy, path);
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
  fill: (folder: string) => Promise<unknown>,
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

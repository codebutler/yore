// Folders a program in a sandbox writes to. It may put a link anywhere in
// there, at any moment, and what this side then opens, writes or removes by a
// path is wherever the link leads. So nothing in there is reached by a path:
// through the open folder it is in (linux-share/within.ts), and a sandbox gets
// a folder that was opened and looked at, not its name.
import { closeSync, constants, lstatSync, openSync, readlinkSync } from "node:fs";
import {
  copyFile,
  lstat,
  open,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { folderKind } from "../../../../sdk/system/files/internal/files-binding.ts";
import { within as withinShare } from "../../linux-share/within.ts";
import { isIn } from "./folders.ts";

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = constants;

export const led = (path: string) => () =>
  new Error(`${path} is not where it says: a part of it is a link.`);

/** Whether `folder` was not opened because a link has its place: Linux says of
 *  one only that it is no folder. */
const isLed = (folder: string, error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "ENOTDIR" &&
  (lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink() ?? false);

/** Does `work` on what is at `path` in the folder `root`, by a name that no link
 *  leads away; where a part of `path` is one, it ends with `refuse`'s error. */
export async function within<T>(
  root: string,
  path: string,
  refuse: () => Error,
  work: (path: string) => Promise<T>,
): Promise<T> {
  try {
    return await withinShare(root, path, refuse, work);
  } catch (error) {
    throw isLed(dirname(path), error) ? refuse() : error;
  }
}

function openAlone(path: string, how: number): number {
  try {
    return openSync(path, O_RDONLY | O_NOFOLLOW | how);
  } catch (error) {
    throw isLed(path, error) ? led(path)() : error;
  }
}

/** Opens the folder a program is in, no part of which is a link, to give to its
 *  sandbox (`SandboxFolder.from`). Throws when that holds other things too
 *  (`folderKind`): what is there may have changed since the program was added,
 *  so it is asked here, at each start and for every engine. `own`: where the app
 *  keeps what is its own, by its real path. */
export function holdFolder(path: string, own: string): number {
  const held = holdAnyFolder(path);
  if (isIn(own, path) || folderKind(path) !== "wide") return held;
  closeSync(held);
  throw new Error(
    `“${basename(path) || path}” holds other files too. Put the program in a folder of its own.`,
  );
}

/** The same for a folder that is given because of what it is: one for
 *  documents, or one a tool copies from. */
export const holdAnyFolder = (path: string): number => hold(path, O_DIRECTORY);

/** The same for a file. */
export const holdAlone = (path: string): number => hold(path, O_NONBLOCK);

function hold(path: string, how: number): number {
  const held = openAlone(path, how);
  try {
    if (readlinkSync(`/proc/self/fd/${String(held)}`) !== path) throw led(path)();
    return held;
  } catch (error) {
    closeSync(held);
    throw error;
  }
}

/** Opens the file `path`, no part of which is a link, to read. */
export const holdFile = (path: string): Promise<FileHandle> =>
  within("", path, led(path), (by) => open(by, O_RDONLY | O_NOFOLLOW | O_NONBLOCK));

/** Reads such a file whole. */
export async function readHeld(path: string): Promise<Uint8Array> {
  const file = await holdFile(path);
  try {
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** Whether no part of `path` is a link, and it is there. */
export const isItself = (path: string) =>
  realpath(path).then(
    (real) => real === path,
    () => false,
  );

/** Makes the file `path`, right in the guest's folder `root`, hold `text`. */
export const replaceHeld = (root: string, path: string, text: string): Promise<void> =>
  within(root, path, led(path), async (by) => {
    const next = `${by}.new`;
    await rm(next, { force: true });
    // One the guest puts there meanwhile is not written to.
    const file = await open(next, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
    try {
      await file.writeFile(text);
    } finally {
      await file.close();
    }
    await rename(next, by);
  });

/** Whether a file is at `path`, and no folder, link or pipe. */
export const isFileHeld = (path: string): Promise<boolean> =>
  within("", path, led(path), async (by) => (await lstat(by)).isFile());

/** Removes what is at `path`, whatever a guest made of it: a link goes, and what
 *  it leads to stays. */
export async function removeHeld(path: string): Promise<void> {
  // (What is gone meanwhile, or the folder it was in, need not be removed.)
  const by = <T>(work: (by: string) => Promise<T>) =>
    within("", path, led(path), work).catch((error: unknown) => {
      if ((error as { code?: unknown } | null)?.code === "ENOENT") return null;
      throw error;
    });
  const names = await by(async (at) => {
    if ((await lstat(at)).isDirectory()) return readdir(at);
    await unlink(at);
    return null;
  });
  if (!names) return;
  // (Each is reached anew, so a folder that is a link by now leads nowhere.)
  for (const name of names) await removeHeld(`${path}/${name}`);
  await by((at) => rmdir(at));
}

const isFree = (path: string) =>
  lstat(path).then(
    () => false,
    () => true,
  );

/** A file or folder made where no program reaches it, and what it is to be
 *  called beside the first of its kind. */
export interface Staged {
  readonly path: string;
  readonly called: (name: string) => string;
}

/** Moves `parts` into `folder`, in the guest's folder `root`, under `name`, or
 *  that with a number where there is something already; the name they got. What
 *  the guest puts there meanwhile is replaced, and never followed. */
export function moveInto(
  root: string,
  folder: string,
  name: string,
  parts: readonly Staged[],
): Promise<string> {
  return within(root, `${folder}/${name}`, led(folder), async (by) => {
    const held = by.slice(0, by.length - name.length);
    const end = extname(name);
    for (let n = 1; ; n++) {
      const free = n === 1 ? name : `${basename(name, end)} ${String(n)}${end}`;
      const all = await Promise.all(parts.map(({ called }) => isFree(held + called(free))));
      if (all.includes(false)) continue;
      for (const { path, called } of parts) await rename(path, held + called(free));
      return free;
    }
  });
}

/** Copies the file `from` into the guest's folder `root` as `name`, in place of
 *  what is called so there: a link goes, and what it led to stays as it is.
 *  `aside` is a path beside the folder, where no guest writes. */
export async function putInto(
  root: string,
  name: string,
  from: string,
  aside: string,
): Promise<void> {
  await rm(aside, { force: true });
  try {
    const file = await holdFile(from);
    try {
      await copyFile(`/proc/self/fd/${String(file.fd)}`, aside, constants.COPYFILE_EXCL);
    } finally {
      await file.close();
    }
    // Moved, for a program may be reading the one that is there.
    await within(dirname(root), `${root}/${name}`, led(root), (by) => rename(aside, by));
  } finally {
    await rm(aside, { force: true });
  }
}

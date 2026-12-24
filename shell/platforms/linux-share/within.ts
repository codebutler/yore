// Reaching files of a shared folder, and nothing outside it: a symbolic link
// was not given, wherever it stands and whenever it was put there.
import { constants, realpathSync, type Stats } from "node:fs";
import { open, readlink, realpath, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { named } from "../../../sdk/platform/native/open-folders.ts";
import { isHiddenBelow } from "../../../sdk/system/sharing/internal/reserved.ts";

const { O_NOFOLLOW, O_NONBLOCK, O_DIRECTORY } = constants;
/** To hold a folder, whether or not it may be listed. (Node has no name for it.) */
const O_PATH = 0o10000000;

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
/** Which file it is, whatever its name. */
export const keyOf = (info: Stats) => `${String(info.dev)}:${String(info.ino)}`;

/** Where a shared folder really is; null when it is gone, or is in a hidden
 *  folder: the link it was shared by may lead there since. */
export function realFolder<T extends { readonly path: string }>(folder: T): T | null {
  try {
    const path = realpathSync(folder.path);
    return path === "/" || isHiddenBelow(path, realpathSync(homedir()))
      ? null
      : { ...folder, path };
  } catch {
    return null;
  }
}

/** Does `work` on what is at `path` in the shared folder `root`, by a name that
 *  goes through the open folder it is in: a link that takes a folder's place
 *  meanwhile leads nobody away. No part of `path` may be a link; `refuse` makes
 *  the error for one that is. An error of `work` says the folder's own name. */
export async function within<T>(
  root: string,
  path: string,
  refuse: () => Error,
  work: (path: string) => Promise<T>,
): Promise<T> {
  if (path === root) {
    if ((await realpath(root)) !== root) throw refuse();
    return work(path);
  }
  const folder = folderOf(path);
  const held = await open(folder, O_PATH | O_DIRECTORY | O_NOFOLLOW);
  const through = `/proc/self/fd/${String(held.fd)}`;
  try {
    if (!path.startsWith(`${root}/`) || (await readlink(through)) !== folder) throw refuse();
    return await work(`${through}/${nameOf(path)}`);
  } catch (error) {
    throw named(error, [[through, folder]]);
  } finally {
    await held.close();
  }
}

/** Opens what is at `path`, itself no link either. */
export const openWithin = (
  root: string,
  path: string,
  flags: number,
  refuse: () => Error,
): Promise<FileHandle> =>
  within(root, path, refuse, (by) => open(by, flags | O_NOFOLLOW | O_NONBLOCK, 0o666));

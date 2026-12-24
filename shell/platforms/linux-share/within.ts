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

/** Whether a folder that is really at `path` may be shared: not the whole disk,
 *  nor a hidden folder. The link it was shared by may lead there since. */
const mayBeShared = (path: string, home: string) => path !== "/" && !isHiddenBelow(path, home);

/** Where a shared folder really is; null when it is gone, or may not be shared. */
export function realFolder<T extends { readonly path: string }>(folder: T): T | null {
  try {
    const path = realpathSync(folder.path);
    return mayBeShared(path, realpathSync(homedir())) ? { ...folder, path } : null;
  } catch {
    return null;
  }
}

/** Where shared folders really are, found out without waiting for a disk. One
 *  that may not be shared is as if it were gone. */
export class RealFolders {
  readonly #known = new Map<string, string>();
  /** The paths that are being looked up, and whether to look again after that. */
  readonly #asked = new Map<string, boolean>();

  /** `changed` hears when a folder is found, or is gone. */
  constructor(private readonly changed: () => void) {}

  /** Those of `folders` that are known, with the path of where they are. */
  of<T extends { readonly path: string }>(folders: readonly T[]): T[] {
    return folders.flatMap((folder) => {
      const path = this.#known.get(folder.path);
      return path === undefined ? [] : [{ ...folder, path }];
    });
  }

  /** Looks up `paths`, and forgets all others. Resolves when all have answered. */
  async look(paths: readonly string[]): Promise<void> {
    for (const path of this.#known.keys()) if (!paths.includes(path)) this.#known.delete(path);
    await Promise.all(paths.map((path) => this.#look(path)));
  }

  /** (A disk that does not answer keeps one thread, however often it is asked for.) */
  async #look(path: string): Promise<void> {
    const isAsked = this.#asked.has(path);
    this.#asked.set(path, isAsked);
    if (isAsked) return;
    let real: string | null = null;
    do {
      this.#asked.set(path, false);
      real = await Promise.all([realpath(path), realpath(homedir())]).then(
        ([there, home]) => (mayBeShared(there, home) ? there : null),
        () => null,
      );
    } while (this.#asked.get(path));
    this.#asked.delete(path);
    if (real === null) this.#known.delete(path);
    else this.#known.set(path, real);
    this.changed();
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

/** Opens what is at `path`, itself no link either; `before` is asked just before
 *  that, when the folder it is in is open. */
export const openWithin = (
  root: string,
  path: string,
  flags: number,
  refuse: () => Error,
  before: () => void = () => {},
): Promise<FileHandle> =>
  within(root, path, refuse, (by) => {
    before();
    return open(by, flags | O_NOFOLLOW | O_NONBLOCK, 0o666);
  });

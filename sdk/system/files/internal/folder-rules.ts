// What a program written for another system expects of folders, asked before the
// desktop's own `remove` and `move`. Those take a folder with all that is in it,
// as the Trash and Filer want. `rmdir` and `rename` never do: git, and `find …
// -exec rmdir`, remove folders until one refuses. Every way in for such programs
// (a Linux guest or a virtual computer over 9P, the Yore Shell, the engines and
// Wine) asks here.

import { YoreError } from "../../../std/errors.ts";

interface Entry {
  readonly type?: string;
  /** Where it leads, when it is a link: the rest says what is there. */
  readonly linkTarget?: unknown;
}

export interface FolderFiles {
  stat(path: string): Promise<Entry | null>;
  /** With `hidden`, what a listing leaves out as well. */
  list(path: string, options?: { hidden?: boolean }): Promise<readonly { name?: string }[]>;
}

/** A link to a folder is none: it goes, or is replaced, by itself. */
const isFolder = (entry: Entry | null): boolean =>
  entry?.type === "folder" && typeof entry.linkTarget !== "string";

/** Throws ENOTEMPTY where a folder holds anything, hidden files included, and
 *  whatever a listing that cannot be read throws. */
export async function mustBeEmpty(files: FolderFiles, path: string): Promise<void> {
  if (!isFolder(await files.stat(path))) return;
  if ((await files.list(path, { hidden: true })).length)
    throw new YoreError(`${path} is not empty`, "ENOTEMPTY");
}

/** Throws where `from` may not take the place of what is at `to`: a file and a
 *  folder take none of each other's, and a folder only an empty one's. */
export async function mayReplace(files: FolderFiles, from: string, to: string): Promise<void> {
  if (from === to) return;
  const there = await files.stat(to);
  if (!there) return;
  const moved = await files.stat(from);
  // The move itself says that there is nothing to move.
  if (!moved) return;
  if (!isFolder(there)) {
    if (isFolder(moved)) throw new YoreError(`${to} is not a folder`, "ENOTDIR");
    return;
  }
  if (!isFolder(moved)) throw new YoreError(`${to} is a folder`, "EISDIR");
  if (!(await isRespelled(files, from, to))) await mustBeEmpty(files, to);
}

/** Whether `to` is `from` itself, on a disk where case makes no difference: a
 *  folder that only gets its name spelled another way. */
async function isRespelled(files: FolderFiles, from: string, to: string): Promise<boolean> {
  if (from.toLowerCase() !== to.toLowerCase()) return false;
  const at = to.lastIndexOf("/");
  if (from.slice(0, at) !== to.slice(0, at)) return false;
  const beside = await files.list(to.slice(0, at) || "/", { hidden: true });
  return !beside.some((entry) => entry.name === to.slice(at + 1));
}

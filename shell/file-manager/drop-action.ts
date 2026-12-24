// Shared "I dropped X onto folder Y" handler. Used by Filer tiles, the
// desktop's icon-drag layer, and a document window's title icon (its
// file's proxy) dropped on either.
//
// Policy:
//   • Drop on the file's current folder → no-op.
//   • Alt (Option on a Mac) held → copy (the source is kept), on any backend.
//   • Same-backend → move (cheap, preserves the inode).
//   • Cross-backend → copy (read source + write to dest; source kept).
//
// vfs.move throws EXDEV across mounts and EROFS if the source mount is
// read-only. Both cases fall through to copy. Anything else is surfaced
// as a toast.

import {
  move as vfsMove,
  copy as vfsCopy,
  list as vfsList,
  isWritablePath,
  stat as vfsStat,
  uniqueName,
  type FileEntry,
} from "../../sdk/system/files.ts";
import { notify } from "../../sdk/system/notify.ts";
import type { CopyWatch } from "../../sdk/platform/copy-steps.ts";
import { failureText, showWork, type FileWork } from "./file-operations.ts";

/** The file operations a drop uses (the desktop's filesystem by default). */
export interface DropFiles {
  isWritablePath(path: string): boolean;
  stat(path: string): Promise<FileEntry | null>;
  uniqueName(folder: string, name: string): Promise<string>;
  list(folder: string, options?: { hidden?: boolean }): Promise<FileEntry[]>;
  move(from: string, to: string, watch: CopyWatch): Promise<unknown>;
  copy(from: string, to: string, watch: CopyWatch): Promise<unknown>;
}

const desktopFiles: DropFiles = {
  isWritablePath: (path) => isWritablePath(path),
  stat: (path) => vfsStat(path),
  // uniqueName's param is over-widened to string | string[] upstream; with
  // a string base it always returns a string.
  uniqueName: async (folder, name) => await uniqueName(folder, name),
  list: (folder, options) => vfsList(folder, options),
  move: (from, to, { signal, onProgress }) => vfsMove(from, to, { signal }, onProgress),
  copy: (from, to, { signal, onProgress }) => vfsCopy(from, to, { signal }, onProgress),
};

/** How a drop lands. */
export interface DropOptions {
  /** Copy even where the file would move (the drop's Alt key). */
  readonly copy?: boolean;
  /** Hears of each item once it is in the folder: where, and which it was. */
  readonly landed?: (path: string, index: number) => Promise<void>;
  /** The filesystem to act on (tests); the desktop's when absent. */
  readonly files?: DropFiles;
}

/** A drop's options from the keys it was made with: Alt (Option) copies. */
export function dropKeys(point: { readonly modifiers?: { readonly alt: boolean } }): DropOptions {
  return { copy: point.modifiers?.alt === true };
}

function basename(path: string) {
  if (!path || path === "/") return "";
  return path.slice(path.lastIndexOf("/") + 1);
}
function dirname(path: string) {
  if (path === "/" || !path) return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

/** Copies or moves the items at `paths` into the folder at `target`, with one
 *  window for all of them. Answers where each is there: null for one that stayed
 *  where it was. Stopped by the user, it leaves out the rest. */
export async function dropOnFolder(
  paths: readonly string[],
  target: string,
  options: DropOptions = {},
): Promise<(string | null)[]> {
  const landed: (string | null)[] = paths.map(() => null);
  await showWork(options.files ?? desktopFiles, paths, async (work) => {
    for (const [index, path] of paths.entries()) {
      if (work.signal.aborted) return;
      const at = await dropOne(path, target, options, work);
      landed[index] = at;
      if (at) await options.landed?.(at, index);
    }
  });
  return landed;
}

async function dropOne(
  srcPath: string,
  targetFolderPath: string,
  options: DropOptions,
  work: FileWork,
): Promise<string | null> {
  const files = options.files ?? desktopFiles;
  if (!srcPath || !targetFolderPath) return null;
  const name = basename(srcPath);
  if (!name) return null;
  // Reject self / same-folder drops.
  if (dirname(srcPath) === targetFolderPath) return null;
  // Reject dropping a folder onto itself or a descendant.
  if (srcPath === targetFolderPath || targetFolderPath.startsWith(srcPath + "/")) return null;
  let dst = targetFolderPath === "/" ? "/" + name : targetFolderPath + "/" + name;
  if (dst === srcPath) return null;
  if (!files.isWritablePath(targetFolderPath)) {
    notify(`“${basename(targetFolderPath)}” is read-only.`);
    return null;
  }
  // Avoid clobber: if a file with the same name already lives in the
  // destination, suffix with " (N)" — same convention as Trash. A
  // write replaces what has the name, and a move refuses (EEXIST), so
  // finding a free one is the caller's job.
  let finalName = name;
  if (await files.stat(dst)) {
    finalName = await files.uniqueName(targetFolderPath, name);
    dst = targetFolderPath === "/" ? "/" + finalName : targetFolderPath + "/" + finalName;
  }
  const copy = async () => {
    try {
      await files.copy(srcPath, dst, work.begin(srcPath, "Copying Files"));
      if (finalName !== name) notify(`Copied as “${finalName}”.`);
      return dst;
    } catch (copyErr) {
      if (isStopped(copyErr, work)) return null;
      notify(`Couldn’t copy “${name}”: ${describe(copyErr)}`, { timeout: 0 });
      return null;
    }
  };
  if (options.copy) return copy();
  try {
    await files.move(srcPath, dst, work.begin(srcPath, "Moving Files"));
    if (finalName !== name) notify(`Renamed to “${finalName}”.`);
    return dst;
  } catch (err) {
    if (isStopped(err, work)) return null;
    const code = (err as { code?: string } | null)?.code;
    if (err && (code === "EXDEV" || code === "EROFS")) return copy();
    notify(`Couldn’t move “${name}”: ${describe(err)}`, { timeout: 0 });
    return null;
  }
}

const isStopped = (error: unknown, { signal }: FileWork) =>
  signal.aborted && error === signal.reason;

function describe(err: unknown) {
  if (!err) return "unknown error";
  if (err instanceof Error && err.message) return failureText(err);
  const e = err as { message?: string; code?: string };
  // Preserve diagnostic coercion for legacy thrown values, including custom toString.
  // oxlint-disable-next-line typescript/no-base-to-string
  return e.message || e.code || String(err);
}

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
  isWritablePath,
  stat as vfsStat,
  uniqueName,
} from "../../sdk/system/files.ts";
import { notify } from "../../sdk/system/notify.ts";
import { failureText, showWork } from "./file-operations.ts";

/** The file operations a drop uses (the desktop's filesystem by default). */
export interface DropFiles {
  isWritablePath(path: string): boolean;
  stat(path: string): Promise<unknown>;
  uniqueName(folder: string, name: string): Promise<string>;
  move(from: string, to: string): Promise<unknown>;
  copy(from: string, to: string): Promise<unknown>;
}

const desktopFiles: DropFiles = {
  isWritablePath: (path) => isWritablePath(path),
  stat: (path) => vfsStat(path),
  // uniqueName's param is over-widened to string | string[] upstream; with
  // a string base it always returns a string.
  uniqueName: async (folder, name) => await uniqueName(folder, name),
  move: (from, to) => vfsMove(from, to),
  copy: (from, to) => vfsCopy(from, to),
};

/** How a drop lands. */
export interface DropOptions {
  /** Copy even where the file would move (the drop's Alt key). */
  readonly copy?: boolean;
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

// `srcPath` is the absolute path of the source file (whatever was on
// the DataTransfer). `targetFolderPath` is the destination folder's
// path. Returns true if the file landed somewhere new.
export async function dropOnFolder(
  srcPath: string,
  targetFolderPath: string,
  options: DropOptions = {},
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
      await showWork({ title: "Copy", message: `Copying “${name}”…` }, () =>
        files.copy(srcPath, dst),
      );
      if (finalName !== name) notify(`Copied as “${finalName}”.`);
      return dst;
    } catch (copyErr) {
      notify(`Couldn’t copy “${name}”: ${describe(copyErr)}`, { timeout: 0 });
      return null;
    }
  };
  if (options.copy) return copy();
  try {
    // (To another disk it is a copy as well.)
    await showWork({ title: "Move", message: `Moving “${name}”…` }, () => files.move(srcPath, dst));
    if (finalName !== name) notify(`Renamed to “${finalName}”.`);
    return dst;
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (err && (code === "EXDEV" || code === "EROFS")) return copy();
    notify(`Couldn’t move “${name}”: ${describe(err)}`, { timeout: 0 });
    return null;
  }
}

function describe(err: unknown) {
  if (!err) return "unknown error";
  if (err instanceof Error && err.message) return failureText(err);
  const e = err as { message?: string; code?: string };
  // Preserve diagnostic coercion for legacy thrown values, including custom toString.
  // oxlint-disable-next-line typescript/no-base-to-string
  return e.message || e.code || String(err);
}

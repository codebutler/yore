// Shared "I dropped X onto folder Y" handler. Used by Filer tiles and
// by the desktop's icon-drag layer.
//
// Policy:
//   • Drop on the file's current folder → no-op.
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
export async function dropOnFolder(srcPath: string, targetFolderPath: string) {
  if (!srcPath || !targetFolderPath) return false;
  const name = basename(srcPath);
  if (!name) return false;
  // Reject self / same-folder drops.
  if (dirname(srcPath) === targetFolderPath) return false;
  // Reject dropping a folder onto itself or a descendant.
  if (srcPath === targetFolderPath || targetFolderPath.startsWith(srcPath + "/")) return false;
  let dst = targetFolderPath === "/" ? "/" + name : targetFolderPath + "/" + name;
  if (dst === srcPath) return false;
  if (!isWritablePath(targetFolderPath)) {
    notify(`Can't drop into "${basename(targetFolderPath)}" — read only.`);
    return false;
  }
  // Avoid clobber: if a file with the same name already lives in the
  // destination, suffix with " (N)" — same convention as Trash. The VFS
  // backend's move/write both silently overwrite on name collision, so
  // collision-avoidance is the caller's job (see userFS.move comment).
  let finalName = name;
  if (await vfsStat(dst)) {
    // uniqueName's param is over-widened to string | string[] upstream; with
    // a string base it always returns a string.
    finalName = (await uniqueName(targetFolderPath, name)) as string;
    dst = targetFolderPath === "/" ? "/" + finalName : targetFolderPath + "/" + finalName;
  }
  try {
    await vfsMove(srcPath, dst);
    if (finalName !== name) notify(`Renamed to "${finalName}" — "${name}" already exists.`);
    return true;
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (err && (code === "EXDEV" || code === "EROFS")) {
      try {
        await vfsCopy(srcPath, dst);
        if (finalName !== name) notify(`Copied as "${finalName}" — "${name}" already exists.`);
        return true;
      } catch (copyErr) {
        notify(`Couldn't copy "${name}": ${describe(copyErr)}`);
        return false;
      }
    }
    notify(`Couldn't move "${name}": ${describe(err)}`);
    return false;
  }
}

function describe(err: unknown) {
  if (!err) return "unknown error";
  const e = err as { message?: string; code?: string };
  return e.message || e.code || String(err);
}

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
} from './vfs/index.js';

function basename(path) {
  if (!path || path === '/') return '';
  return path.slice(path.lastIndexOf('/') + 1);
}
function dirname(path) {
  if (path === '/' || !path) return '/';
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

// `srcPath` is the absolute path of the source file (whatever was on
// the DataTransfer). `targetFolderPath` is the destination folder's
// path. Returns true if the file landed somewhere new.
export async function dropOnFolder(srcPath, targetFolderPath) {
  if (!srcPath || !targetFolderPath) return false;
  const name = basename(srcPath);
  if (!name) return false;
  // Reject self / same-folder drops.
  if (dirname(srcPath) === targetFolderPath) return false;
  // Reject dropping a folder onto itself or a descendant.
  if (srcPath === targetFolderPath || targetFolderPath.startsWith(srcPath + '/')) return false;
  let dst = targetFolderPath === '/' ? '/' + name : targetFolderPath + '/' + name;
  if (dst === srcPath) return false;
  if (!isWritablePath(targetFolderPath)) {
    showDropToast(`Can't drop into "${basename(targetFolderPath)}" — read only.`);
    return false;
  }
  // Avoid clobber: if a file with the same name already lives in the
  // destination, suffix with " (N)" — same convention as Trash. The VFS
  // backend's move/write both silently overwrite on name collision, so
  // collision-avoidance is the caller's job (see userFS.move comment).
  let finalName = name;
  if (await vfsStat(dst)) {
    finalName = await uniqueName(targetFolderPath, name);
    dst = targetFolderPath === '/' ? '/' + finalName : targetFolderPath + '/' + finalName;
  }
  try {
    await vfsMove(srcPath, dst);
    if (finalName !== name) showDropToast(`Renamed to "${finalName}" — "${name}" already exists.`);
    return true;
  } catch (err) {
    if (err && (err.code === 'EXDEV' || err.code === 'EROFS')) {
      try {
        await vfsCopy(srcPath, dst);
        if (finalName !== name) showDropToast(`Copied as "${finalName}" — "${name}" already exists.`);
        return true;
      } catch (copyErr) {
        showDropToast(`Couldn't copy "${name}": ${describe(copyErr)}`);
        return false;
      }
    }
    showDropToast(`Couldn't move "${name}": ${describe(err)}`);
    return false;
  }
}

function describe(err) {
  if (!err) return 'unknown error';
  return err.message || err.code || String(err);
}

function showDropToast(text) {
  const toast = document.createElement('div');
  toast.className = 'cb-toast cb-selectable';
  toast.textContent = text;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

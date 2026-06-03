// pc-os/vfs — the curated VFS surface exposed to app compartments via the SES
// module map. A THIN curated re-export over the carried v1 filesystem
// (js/vfs/index.js + js/follow-by-id.js); it exposes ONLY the documented app
// API and hides the rest (init/mount internals).
//
// Host-instantiated (browser-only): the v1 VFS chain touches window/indexedDB
// through its mount table + backends, so this module is NOT headless-importable
// — its correctness is verified in the browser (the FolderView / Filer e2e),
// not a bun unit test. App code runs in-compartment and `require("pc-os/vfs")`
// resolves to this host namespace; the functions execute host-side (IDB/network
// stay out of the sandbox) and return data/promises across the membrane.
//
// The bare `pc-os/vfs` specifier type-resolves through the `pc-os/*` paths
// wildcard straight to THIS module, so re-exporting an op is sufficient for an
// app's `import { rename } from "pc-os/vfs"` to type-check — no separate
// ambient .d.ts is needed (unlike pc-os/storage, whose specifier had to be
// redirected because it bound an instance, not the exported factory).
//
// Surface (spec §pc-os/vfs): stat, list, readBlob, readURL, write, mkdir,
// rename, move, renameById, copy, moveToTrash, pathFor, statById, subscribe,
// followById, patch, remove, emptyTrash, mkAlias, resolveAlias,
// isSharedPath, isWritablePath, isUserReadOnly.
//
// The last group (patch through isUserReadOnly) is widened for the desktop
// chrome compartment, which needs the full VFS mutation + query surface.
// All functions return plain data / promises — SES-safe across the membrane.
export {
  stat,
  list,
  readBlob,
  readURL,
  write,
  mkdir,
  moveToTrash,
  pathFor,
  statById,
  subscribe,
  rename,
  move,
  renameById,
  copy,
  // Extended for the desktop chrome compartment:
  patch,
  remove,
  emptyTrash,
  mkAlias,
  resolveAlias,
  isSharedPath,
  isWritablePath,
  isUserReadOnly,
} from "/legacy/vfs/index.js";

// Inode-keyed rename/move/delete tracking lives in its own v1 module.
export { followById } from "/legacy/follow-by-id.js";

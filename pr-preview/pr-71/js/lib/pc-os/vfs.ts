// pc-os/vfs — the curated VFS surface exposed to app compartments via the SES
// module map. A THIN curated re-export over the carried v1 filesystem
// (js/vfs/index.js + js/follow-by-id.js); it exposes ONLY the documented app
// API and hides the rest (patch/copy/move/remove/rename/init/mount internals).
//
// Host-instantiated (browser-only): the v1 VFS chain touches window/indexedDB
// through its mount table + backends, so this module is NOT headless-importable
// — its correctness is verified in the browser (the FolderView / Filer e2e),
// not a bun unit test. App code runs in-compartment and `require("pc-os/vfs")`
// resolves to this host namespace; the functions execute host-side (IDB/network
// stay out of the sandbox) and return data/promises across the membrane.
//
// Surface (spec §pc-os/vfs): stat, list, readBlob, readURL, write, mkdir,
// moveToTrash, pathFor, statById, subscribe, followById.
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
} from "/js/vfs/index.js";

// Inode-keyed rename/move/delete tracking lives in its own v1 module.
export { followById } from "/js/follow-by-id.js";

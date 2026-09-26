// Permanent browser composition for the instance-owned VFS dispatcher.
//
// Existing callers keep importing these named exports. Native compositions
// construct their own VfsInstance and never import this browser-owned module.

import { APPS } from "./apps/internal/app-catalog.ts";
import { netFS } from "./neighbors.ts";
import { getSharedPathsSync } from "./neighbors/identity.ts";
import {
  deleteLinuxDiskChunks,
  readLinuxDiskChunk,
  writeLinuxDiskChunk,
  writeLinuxDiskChunks,
} from "../lib/linux/internal/disk-journal-store.ts";
import { setDevHook } from "../platform/dev-hooks.ts";
import { createVfsBroadcast } from "./files/internal/broadcast.ts";
import { defaultLiveWriterRegistry } from "./files/internal/open-write.ts";
import { userFS } from "./files/internal/user-fs.ts";
import { applicationVfs, createVfsInstance, type VfsBroadcastEvent } from "./files/internal/vfs-instance.ts";

export type { VersionListRow, VersionRow } from "./files/internal/user-fs-contract.ts";
export type { AppVfs, OpenWriteOpts, VfsInstance, VfsWriter } from "./files/internal/vfs-instance.ts";
export {
  appFolderIcon,
  coalesceBlob,
  liveWriteSize,
  liveWriteSizes,
  partsByteLength,
  recordParts,
  truncateParts,
} from "./files/internal/vfs-instance.ts";
export { isUserReadOnly } from "./files/internal/user-write-policy.ts";
export { deleteLinuxDiskChunks, readLinuxDiskChunk, writeLinuxDiskChunk, writeLinuxDiskChunks };

function createBrowserBroadcast(receive: (event: VfsBroadcastEvent) => void) {
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("yore-vfs");
  const post = createVfsBroadcast(channel, receive);
  return {
    post,
    dispose() {
      channel?.close();
    },
  };
}

export const vfs = createVfsInstance({
  userFs: userFS,
  catalog: APPS,
  neighbors: netFS,
  sharedPaths: getSharedPathsSync,
  storageEstimate: async () => {
    if (typeof navigator === "undefined") return undefined;
    return navigator.storage?.estimate?.();
  },
  broadcast: createBrowserBroadcast,
  liveWriters: defaultLiveWriterRegistry(),
});
/** App-facing operations for the permanent browser composition. */
export const appVfs = applicationVfs(vfs);

export const {
  init,
  list,
  stat,
  read,
  readBlob,
  readURL,
  readFork,
  isWritablePath,
  isSharedPath,
  listMounts,
  mount,
  unmount,
  isEjectable,
  write,
  openWrite,
  storageQuotaShortfall,
  mkdir,
  patch,
  move,
  rename,
  remove,
  copy,
  mkAlias,
  resolveAlias,
  moveToTrash,
  restoreFromTrash,
  emptyTrash,
  uniqueName,
  subscribe,
  invalidate,
  statById,
  readById,
  writeById,
  patchById,
  removeById,
  renameById,
  pathFor,
  listVersions,
  listVersionsById,
  readVersionById,
  restoreVersionById,
  deleteVersionById,
} = vfs;

setDevHook("vfs", vfs);

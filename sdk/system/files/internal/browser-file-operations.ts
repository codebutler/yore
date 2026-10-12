// Browser composition. All filesystem behavior lives in createVfsInstance.
import { createVfsInstance, appFolderIcon } from "./vfs-instance.ts";
import { userFS } from "./user-fs.ts";
import { nativeAppsByCategory } from "../../apps.ts";
import { appVolumes } from "../../apps/internal/app-volumes.ts";
import { netFS } from "../../neighbors.ts";
import { getSharedPathsSync } from "../../neighbors/identity.ts";
import { identityParticipants } from "./session-participants.ts";
import { onPageHide } from "../../../platform/lifecycle.ts";
import { setDevHook } from "../../../platform/dev-hooks.ts";
import { setFileSource } from "../../../gui/internal/file-source.ts";
import * as vfsApi from "../../files.ts";
export type { FileEntry, FileIcon, FileRecord } from "./entries.ts";
export type {
  SessionInfo,
  SessionParticipant,
  UserRecord,
  VersionListRow,
  VersionRow,
} from "./file-records.ts";
export type { OpenWriteOpts, FileWriter } from "./open-write.ts";
export type {
  FileChange,
  MountInfo,
  MkdirOptions,
  WriteOptions,
  PatchOptions,
  CheckpointOptions,
  SessionOptions,
} from "../../files.ts";
export type { AppVfs } from "./vfs-instance.ts";
export { FileWatch, type WatchOptions } from "./file-watch.ts";
export { appFolderIcon };
export const TRASH = "/Home/Trash";
import { createVfsBroadcast, type VfsBroadcastChannel } from "./broadcast.ts";
import type { VfsBroadcastEvent } from "./vfs-instance.ts";
let broadcast: ReturnType<typeof createVfsBroadcast> | null = null;
let receiveBroadcast: (event: VfsBroadcastEvent) => void;
export function installBrowserFileBroadcast(channel: VfsBroadcastChannel | null): () => void {
  if (broadcast) {
    channel?.close();
    throw new Error("VFS change broadcast is already installed");
  }
  const owner = createVfsBroadcast(channel, receiveBroadcast);
  broadcast = owner;
  return () => {
    if (broadcast === owner) broadcast = null;
    owner.dispose();
  };
}
export const browserFileSystem = createVfsInstance({
  broadcast: (receive) => {
    receiveBroadcast = receive;
    return {
      post: (event) => broadcast?.post(event),
      dispose: () => {
        const owner = broadcast;
        broadcast = null;
        owner?.dispose();
      },
    };
  },
  onSuspend: onPageHide,
  userFs: userFS,
  mountedVolumes: appVolumes(userFS, {}, nativeAppsByCategory),
  neighbors: netFS,
  sharedPaths: getSharedPathsSync,
  participants: identityParticipants,
  storageEstimate: () => navigator.storage?.estimate?.() ?? Promise.resolve(undefined),
});
export const {
  unmount,
  isEjectable,
  listMounts,
  watch,
  list,
  stat,
  isUserReadOnly,
  exists,
  isWritablePath,
  isSharedPath,
  read,
  write,
  openWrite,
  storageQuotaShortfall,
  mkdir,
  patch,
  rename,
  copy,
  move,
  readBlob,
  readText,
  writeText,
  writeBlob,
  readFork,
  readURL,
  remove,
  statById,
  readById,
  writeById,
  patchById,
  removeById,
  renameById,
  listVersionsById,
  listVersions,
  readVersionById,
  restoreVersionById,
  deleteVersionById,
  checkpointById,
  checkpoint,
  labelVersionById,
  labelVersion,
  listSessionsById,
  listSessions,
  beginSessionById,
  beginSession,
  pathFor,
  mkAlias,
  resolveAlias,
  uniqueName,
  moveToTrash,
  restoreFromTrash,
  emptyTrash,
  invalidate,
  mount,
} = browserFileSystem;
setDevHook("vfs", vfsApi);

// The toolkit's FileList and FolderList read folders through this.
setFileSource({
  list: async (path) => (await list(path)).map((e) => ({ name: e.name ?? "", type: e.type })),
  url: async (path) => (await readURL(path)) ?? null,
});

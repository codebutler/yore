import { createFetchFileContentHost } from "../../../platform/fetch-file-content.ts";
// Browser composition. All filesystem behavior lives in createVfsInstance.
import { createVfsInstance, appFolderIcon } from "./vfs-instance.ts";
import { defaultLiveWriterRegistry } from "./open-write.ts";
import { userFS } from "./user-fs.ts";
import { netFS } from "../../neighbors.ts";
import { getSharedPathsSync } from "../../neighbors/identity.ts";
import { identityParticipants } from "./session-participants.ts";
import { onPageHide } from "../../../platform/lifecycle.ts";
import { setDevHook } from "../../../platform/dev-hooks.ts";
import * as vfsApi from "../../files.ts";

type StorageWithEstimate = { estimate: () => Promise<StorageEstimate> };

function hasStorageEstimate(value: unknown): value is StorageWithEstimate {
  return (
    typeof value === "object" &&
    value !== null &&
    "estimate" in value &&
    typeof value.estimate === "function"
  );
}

function storageEstimate(): Promise<StorageEstimate | undefined> {
  const storage: unknown = Reflect.get(navigator, "storage");
  return hasStorageEstimate(storage) ? storage.estimate() : Promise.resolve(undefined);
}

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
  fileContent: createFetchFileContentHost(new URL("../../../../", import.meta.url)),
  liveWriters: defaultLiveWriterRegistry(),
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
  neighbors: netFS,
  sharedPaths: getSharedPathsSync,
  participants: identityParticipants,
  storageEstimate,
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
  readTexts,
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

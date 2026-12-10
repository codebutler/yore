import { createFetchFileContentHost } from "../../../platform/fetch-file-content.ts";
// Browser composition. All filesystem behavior lives in createVfsInstance.
import { createVfsInstance, appFolderIcon } from "./vfs-instance.ts";
import { defaultLiveWriterRegistry } from "./open-write.ts";
import { inventoryBrowserUserFs, userFS } from "./user-fs.ts";
import type { UserFsInventory } from "./user-fs-inventory.ts";
import { createBrowserTreeUserFs, openBrowserHome } from "./backends/browser-tree-user-fs.ts";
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
import type { FileEntry } from "./entries.ts";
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
/** The /Home store used by the VFS and the package installer. */
const home = await openBrowserHome(globalThis.navigator.storage);
export const browserHomeBackend: "opfs" | "indexeddb" = home ? "opfs" : "indexeddb";
export const browserHomeSeedScope = home?.scope ?? "legacy";
export const browserUserFs = home ? await createBrowserTreeUserFs(home.root) : userFS;

/** Read-only inventory of whichever Home backend is active (OPFS or IndexedDB fallback). */
export function inventoryBrowserHome(): Promise<UserFsInventory> {
  return "inventory" in browserUserFs ? browserUserFs.inventory() : inventoryBrowserUserFs();
}
export const browserFileSystem = createVfsInstance({
  fileContent: createFetchFileContentHost(new URL("../../../../", import.meta.url)),
  liveWriters: defaultLiveWriterRegistry(),
  onSuspend: onPageHide,
  userFs: browserUserFs,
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

/**
 * Publishes a file another part of the desktop wrote and verified in OPFS
 * (the package installer's stage) to `path` by moving it in, where /Home runs
 * on the tree storage (#2558): no second copy of the bytes. Null, without
 * touching the file, where that cannot happen; the caller then writes its
 * Blob as usual. Once this has moved the file it is the storage's: a
 * rejection after that leaves the old file and record in place, and an
 * interrupted publication finishes at the next boot. A retry of an attempt
 * already published returns its receipt; a retry whose file was moved but
 * not published rejects with NotFoundError (download again).
 */
export async function adoptVerifiedFile(
  path: string,
  options: {
    readonly handle: FileSystemFileHandle;
    readonly attempt: string;
    readonly bytes: number;
    readonly record: Record<string, unknown>;
    /** The `sha256` of the install this replaces (null: none): a different
     *  one at `path` refuses the publication with EEXIST. */
    readonly replaces?: string | null;
  },
): Promise<FileEntry | null> {
  if (!("adoptVerifiedHandle" in browserUserFs)) return null;
  // Only where /Home itself owns the path: a volume mounted inside /Home (a
  // package directory placed elsewhere) routes its own writes.
  // The same first match the dispatcher routes a write by.
  const owner = browserFileSystem
    .listMounts()
    .find((mount) => path === mount.path || path.startsWith(`${mount.path}/`));
  if (owner?.path !== "/Home") return null;
  const movable = options.handle as FileSystemFileHandle & { move?: unknown };
  if (typeof movable.move !== "function") return null;
  const record = await browserUserFs.adoptVerifiedHandle(
    path.slice("/Home".length),
    options.handle,
    options,
  );
  const entry = { ...record, path } as FileEntry;
  browserFileSystem.invalidate(path, { id: entry.id });
  return entry;
}

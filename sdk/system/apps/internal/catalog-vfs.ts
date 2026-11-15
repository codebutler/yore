// Shared mount composition over explicitly supplied host resources. The caller
// chooses the user filesystem and the file-content reader; this module chooses
// neither a runtime nor a profile directory.
import type { FileContentHost } from "../../../platform/file-content.ts";
import type { UserFsBackend } from "../../files/internal/user-fs-contract.ts";
import {
  createVfsInstance,
  type VfsInstance,
  type VfsInstanceOptions,
} from "../../files/internal/vfs-instance.ts";
import { appVolumes, type BundledWap } from "./app-volumes.ts";
import type { NativeFileCatalog } from "./native-file-volume.ts";

export interface CatalogVfsOptions {
  readonly userFs: UserFsBackend;
  readonly fileContent: FileContentHost;
  readonly catalog: NativeFileCatalog;
  readonly bundledWaps?: readonly BundledWap[];
  readonly readBundledBody: (url: string) => Promise<string>;
  readonly participants?: VfsInstanceOptions["participants"];
  readonly storageEstimate?: VfsInstanceOptions["storageEstimate"];
  readonly liveWriters?: VfsInstanceOptions["liveWriters"];
}

/** Own the supplied user filesystem as /Home, with catalog-derived read-only
 * /Apps and /System mounts. A successfully returned owner disposes userFs;
 * the caller retains ownership of the file-content host. */
export function createCatalogVfs({
  userFs,
  fileContent,
  catalog,
  bundledWaps,
  readBundledBody,
  participants,
  storageEstimate,
  liveWriters,
}: CatalogVfsOptions): VfsInstance {
  return createVfsInstance({
    fileContent,
    userFs,
    mountedVolumes: appVolumes(userFs, catalog, undefined, bundledWaps, readBundledBody),
    participants,
    storageEstimate,
    liveWriters,
  });
}

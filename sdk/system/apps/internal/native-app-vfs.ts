import { createFetchFileContentHost } from "../../../platform/fetch-file-content.ts";
// Native-only VFS composition. The caller supplies the exact runtime catalog
// and owns the returned instance. No browser VFS, network backend, profile
// guessing, or mutable backend installer is imported here.

import { createNativeSqliteUserFs } from "../../files/internal/backends/native-sqlite-user-fs.ts";
import {
  createVfsInstance,
  type VfsInstance,
  type VfsInstanceOptions,
} from "../../files/internal/vfs-instance.ts";
import { appVolumes, type BundledWap } from "./app-volumes.ts";
import type { NativeFileCatalog } from "./native-file-volume.ts";

export interface NativeVfsOptions {
  readonly rootDirectory: string;
  readonly catalog: NativeFileCatalog;
  readonly bundledWaps?: readonly BundledWap[];
  readonly readBundledBody?: (url: string) => Promise<string>;
  readonly participants?: VfsInstanceOptions["participants"];
  readonly storageEstimate?: VfsInstanceOptions["storageEstimate"];
  readonly liveWriters?: VfsInstanceOptions["liveWriters"];
}

/** Construct one isolated native VFS with SQLite-backed `/Home` and the
 * catalog-derived read-only `/Apps` and `/System` mounts. `/Neighbors` is
 * absent until a real native peer backend is supplied by a later composition. */
export function createNativeVfs({
  rootDirectory,
  catalog,
  bundledWaps,
  readBundledBody,
  participants,
  storageEstimate,
  liveWriters,
}: NativeVfsOptions): VfsInstance {
  const userFs = createNativeSqliteUserFs({ rootDirectory });
  return createVfsInstance({
    fileContent: createFetchFileContentHost(new URL("../../../../", import.meta.url)),
    userFs,
    mountedVolumes: appVolumes(userFs, catalog, undefined, bundledWaps, readBundledBody),
    participants,
    storageEstimate,
    liveWriters,
  });
}

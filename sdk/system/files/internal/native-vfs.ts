// Native-only VFS composition. The caller supplies the exact runtime catalog
// and owns the returned instance. No browser VFS, network backend, profile
// guessing, or mutable backend installer is imported here.

import { createNativeSqliteUserFs } from "./backends/native-sqlite-user-fs.ts";
import {
  createVfsInstance,
  type VfsCatalog,
  type VfsInstance,
  type VfsInstanceOptions,
} from "./vfs-instance.ts";

export interface NativeVfsOptions {
  readonly rootDirectory: string;
  readonly catalog: VfsCatalog;
  readonly participants?: VfsInstanceOptions["participants"];
}

/** Construct one isolated native VFS with SQLite-backed `/Home` and the
 * catalog-derived read-only `/Apps` and `/System` mounts. `/Neighbors` is
 * absent until a real native peer backend is supplied by a later composition. */
export function createNativeVfs({
  rootDirectory,
  catalog,
  participants,
}: NativeVfsOptions): VfsInstance {
  return createVfsInstance({
    userFs: createNativeSqliteUserFs({ rootDirectory }),
    catalog,
    participants,
  });
}

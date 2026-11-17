// Bun-only composition of the shared catalog VFS. Existing native callers keep
// their profile/catalog API; other runtimes supply hosts to createCatalogVfs.
import { createFetchFileContentHost } from "../../../platform/fetch-file-content.ts";
import { createNativeSqliteUserFs } from "../../files/internal/backends/native-sqlite-user-fs.ts";
import { createCatalogVfs, type CatalogVfsOptions } from "./catalog-vfs.ts";
import type { VfsInstance } from "../../files/internal/vfs-instance.ts";

export interface NativeVfsOptions extends Omit<
  CatalogVfsOptions,
  "userFs" | "fileContent" | "readBundledBody"
> {
  readonly rootDirectory: string;
  readonly readBundledBody?: (url: string) => Promise<string>;
}

/** Construct one isolated native VFS with SQLite-backed /Home and the
 * catalog-derived read-only /Apps and /System mounts. */
export function createNativeVfs({
  rootDirectory,
  readBundledBody = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${String(response.status)}`);
    return response.text();
  },
  ...options
}: NativeVfsOptions): VfsInstance {
  return createCatalogVfs({
    ...options,
    readBundledBody,
    userFs: createNativeSqliteUserFs({ rootDirectory }),
    fileContent: createFetchFileContentHost(new URL("../../../../", import.meta.url)),
  });
}

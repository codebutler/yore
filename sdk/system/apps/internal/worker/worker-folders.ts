// Named folders in an app worker. `files.folder` and `files.appDataFolder`
// are synchronous, but everything else a worker's filesystem does is a call
// to the page. So the page answers them all up front: its `init` message
// carries the table this module builds (every FolderName → its path, or null
// where the page's filesystem refuses it with ENOTSUP) and the app-data root,
// and the worker answers from them without a round trip.
import { YoreError } from "../../../../std/errors.ts";
import type { FolderName } from "../../../files.ts";
import type { AppVfs } from "../../../files/internal/vfs-instance.ts";
import { checkAppDataId } from "../../../files/internal/vfs-folders.ts";
import { FOLDER_NAMES } from "../../../files/internal/folder-names.ts";

/** What the page tells the worker about its named folders. */
export interface NamedFolderTable {
  /** Each folder's path; null (or absent) where the filesystem has none. */
  readonly folders: Readonly<Record<string, string | null>>;
  /** The folder app data folders are in; null when the filesystem has none. */
  readonly appDataRoot: string | null;
}

const errorCode = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error ? error.code : undefined;

/** The page side: ask the page's filesystem for every named folder. A
 *  folder it refuses with ENOTSUP (or a filesystem with no named folders at
 *  all) is null; any other failure is a real one and propagates. */
export function namedFolderTable(
  vfs: Partial<Pick<AppVfs, "folder" | "appDataRoot">>,
): NamedFolderTable {
  const folders: Record<string, string | null> = {};
  for (const name of FOLDER_NAMES) {
    if (typeof vfs.folder !== "function") {
      folders[name] = null;
      continue;
    }
    try {
      folders[name] = vfs.folder(name);
    } catch (error) {
      if (errorCode(error) !== "ENOTSUP") throw error;
      folders[name] = null;
    }
  }
  let appDataRoot: string | null = null;
  if (typeof vfs.appDataRoot === "function") {
    try {
      appDataRoot = vfs.appDataRoot();
    } catch (error) {
      if (errorCode(error) !== "ENOTSUP") throw error;
    }
  }
  return { folders, appDataRoot };
}

/** The worker side: synchronous `folder`, `appDataFolder` and
 *  `appDataRoot`, answered from the page's table. */
export function workerFolders(
  table: NamedFolderTable,
): Pick<AppVfs, "folder" | "appDataFolder" | "appDataRoot"> {
  const root = (): string => {
    if (table.appDataRoot === null)
      throw new YoreError("ENOTSUP: this filesystem keeps no app data", "ENOTSUP");
    return table.appDataRoot;
  };
  return Object.freeze({
    folder: (name: FolderName): string => {
      const path = table.folders[name];
      if (path === null || path === undefined)
        throw new YoreError(`ENOTSUP: no folder named ${name} here`, "ENOTSUP");
      return path;
    },
    appDataFolder: (id: string): string => {
      checkAppDataId(id);
      return `${root()}/${id}`;
    },
    appDataRoot: root,
  });
}

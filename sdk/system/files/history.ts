// The older versions Yore keeps of files, as a whole: what they take, and
// deleting them. (A file's own versions are listed, read, named and restored
// through sdk/system/files.ts.) Not a Wren service: what a program deletes
// here nobody gets back.

import { boundFileSystem } from "./internal/files-binding.ts";
import type { FileEntry } from "../files.ts";
import type { HistoryFile, HistoryUsage } from "./internal/file-records.ts";
import { NOT_KEPT } from "./internal/real-file-versions.ts";

export type { HistoryFile, HistoryUsage };

/** What the older versions of all files take, or null where none are kept. */
export function historyUsage(): Promise<HistoryUsage | null> {
  return boundFileSystem().historyUsage();
}

/** Deletes every older version of the file `id`, named ones too. The file
 *  itself, if it is there, stays as it is, and versions of it are kept again from now on. */
export function clearFileHistory(id: string): Promise<void> {
  return boundFileSystem().clearVersionsById(id);
}

/** Makes the file `id`, which is gone, again at `path`, of its newest version.
 *  Its other versions are the new file's. */
export function restoreGoneFile(id: string, path: string): Promise<FileEntry> {
  return boundFileSystem().restoreGoneFile(id, path);
}

/** Whether a restore was refused because what the file holds now could not be
 *  kept first: `restoreVersionById`'s `anyway` does it all the same. */
export function isNotKept(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === NOT_KEPT;
}

/** Deletes every older version of every file, named ones too. */
export function clearAllHistory(): Promise<void> {
  return boundFileSystem().clearAllVersions();
}

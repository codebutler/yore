// Which folders may never be shared, given who answers where the folders are:
// the desktop's filesystem (sharing.ts) or a test's fake (test-sharing.ts).
import type { FolderName } from "../../files.ts";

/** The named-folder answers the rule needs. */
export interface ReservedFolders {
  folder(name: FolderName): string;
  appDataFolder(id: string): string;
}

/** Whether `path` may never be shared: the Trash, the Desktop, or the
 *  folder that holds every program's data folder (or anything in it). */
export function isReservedIn(path: string, folders: ReservedFolders): boolean {
  if (path === folders.folder("trash") || path === folders.folder("desktop")) return true;
  // Files names no folder for the programs' data folders' parent; any id's
  // data folder has it as its parent.
  const data = folders.appDataFolder("sharing");
  const library = data.slice(0, data.lastIndexOf("/"));
  return path === library || path.startsWith(library + "/");
}

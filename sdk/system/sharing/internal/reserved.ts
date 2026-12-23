// Which folders may never be shared, given who answers where the folders are:
// the desktop's filesystem (sharing.ts) or a test's fake (test-sharing.ts).
import type { FolderName } from "../../files.ts";

/** The named-folder answers the rule needs. */
export interface ReservedFolders {
  folder(name: FolderName): string;
  appDataFolder(id: string): string;
}

/** The folder that holds every program's data folder. Files names none for
 *  it; any id's data folder has it as its parent. */
function programData(folders: Pick<ReservedFolders, "appDataFolder">): string {
  const data = folders.appDataFolder("sharing");
  return data.slice(0, data.lastIndexOf("/"));
}

/** Whether giving `path` away gives every program's data away with it: the
 *  folder that holds it, or one above that (the home folder). */
export function holdsProgramData(
  path: string,
  folders: Pick<ReservedFolders, "appDataFolder">,
): boolean {
  return `${programData(folders)}/`.startsWith(`${path.replace(/\/+$/, "")}/`);
}

/** Whether `path` may never be shared: the Trash, the Desktop, the folder
 *  that holds every program's data folder, anything in it, or a folder that
 *  holds it. */
export function isReservedIn(path: string, folders: ReservedFolders): boolean {
  if (path === folders.folder("trash") || path === folders.folder("desktop")) return true;
  return holdsProgramData(path, folders) || path.startsWith(`${programData(folders)}/`);
}

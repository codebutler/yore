// Which folders may be given away, and how a shared one is written down, given
// who answers where the folders are: the desktop's filesystem (sharing.ts,
// neighbors/identity.ts) or a test's fake (test-sharing.ts).
import type { FolderName } from "../../files.ts";

/** The named-folder answers the rules need. */
export interface ReservedFolders {
  folder(name: FolderName): string;
  appDataFolder(id: string): string;
}

/** `path` with one slash between its parts and none after them ("/" for the
 *  root), or null for one with a "." or ".." part: every rule below compares
 *  text, so two spellings of one folder must not pass for two folders. */
export function plainPath(path: string): string | null {
  const parts = path.split("/").filter((part) => part !== "");
  return parts.some((part) => part === "." || part === "..") ? null : `/${parts.join("/")}`;
}

/** The folder that holds every program's data folder. Files names none for
 *  it; any id's data folder has it as its parent. */
function programData(folders: Pick<ReservedFolders, "appDataFolder">): string {
  const data = folders.appDataFolder("sharing");
  return data.slice(0, data.lastIndexOf("/"));
}

/** Whether giving `path` away gives every program's data away with it: the
 *  folder that holds it, or one above that (the home folder). A path that is
 *  not plain (`plainPath`) counts as one that does. */
export function holdsProgramData(
  path: string,
  folders: Pick<ReservedFolders, "appDataFolder">,
): boolean {
  const plain = plainPath(path);
  if (plain === null || plain === "/") return true;
  return `${programData(folders)}/`.startsWith(`${plain}/`);
}

/** The full path neighbors are served for `path`, which names a folder in the
 *  home folder either way: from the root (the home folder's path, then
 *  "/Pictures") or from the home folder ("/Pictures", as sharing stores it). Null when it names none, or
 *  when the stored form would itself read as a full path: a folder inside the
 *  home folder that repeats the home folder's own path (a folder "Home" in it)
 *  would be read back as another folder, so it cannot be shared. */
function servedPath(path: string, folders: Pick<ReservedFolders, "folder">): string | null {
  const plain = plainPath(path);
  if (plain === null) return null;
  const home = folders.folder("home");
  if (plain === "/" || plain === home) return home;
  const served = plain.startsWith(`${home}/`) ? plain : `${home}${plain}`;
  return `${served}/`.startsWith(`${home}${home}/`) ? null : served;
}

/** Whether `path` may never be shared: the Trash, the Desktop, the folder
 *  that holds every program's data folder, anything in it, or a folder that
 *  holds it. */
export function isReservedIn(path: string, folders: ReservedFolders): boolean {
  const served = servedPath(path, folders);
  if (served === null) return true;
  if (served === folders.folder("trash") || served === folders.folder("desktop")) return true;
  return holdsProgramData(served, folders) || served.startsWith(`${programData(folders)}/`);
}

/** How sharing stores the folder `path`: from the home folder, which is the
 *  root neighbors see ("/Pictures"). Null for one that may not be shared. */
export function sharedPathIn(path: string, folders: ReservedFolders): string | null {
  const served = servedPath(path, folders);
  return served === null || isReservedIn(path, folders)
    ? null
    : served.slice(folders.folder("home").length);
}

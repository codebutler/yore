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

/** Whether `path`, a full one, is a hidden folder or in one: a name with a dot
 *  at its start, below the home folder. Programs keep passwords and keys in
 *  those (`.ssh`, `.gnupg`, `.config`). */
export const isHiddenBelow = (path: string, home: string): boolean =>
  (path.startsWith(`${home}/`) ? path.slice(home.length) : path)
    .split("/")
    .some((part) => part.startsWith("."));

/** The same for a folder that is to be shared, spelled either way. */
export function isHiddenIn(path: string, folders: Pick<ReservedFolders, "folder">): boolean {
  const served = servedPath(path, folders);
  return served !== null && isHiddenBelow(served, folders.folder("home"));
}

/** What the user is told of a hidden folder that was shared. */
export const stoppedShareWords = (path: string) => ({
  title: "Folder Not Shared",
  text: `“${path.slice(path.lastIndexOf("/") + 1)}” can hold passwords and keys. It isn’t shared any more.`,
});

/** What of `shared` holds the folder `path`, or is in it; null for neither. */
export function overlapOf(
  path: string,
  shared: readonly string[],
): "inside" | "holds" | null {
  if (shared.some((each) => path.startsWith(`${each}/`))) return "inside";
  return shared.some((each) => each.startsWith(`${path}/`)) ? "holds" : null;
}

/** Whether `path` may never be shared: the Trash, the Desktop, a hidden folder
 *  or one in it, the folder that holds every program's data folder, anything in
 *  it, or a folder that holds it. */
export function isReservedIn(path: string, folders: ReservedFolders): boolean {
  const served = servedPath(path, folders);
  if (served === null) return true;
  if (served === folders.folder("trash") || served === folders.folder("desktop")) return true;
  if (isHiddenBelow(served, folders.folder("home"))) return true;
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

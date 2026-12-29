// The Yore VFS's answers to the named-folder questions (files.ts `folder`,
// `appDataFolder`, and the internal `appDataRoot` an app worker is told).
// Code above the filesystem asks for a folder by meaning; this table is
// where the VFS says where its folders are.
import { YoreError } from "../../../std/errors.ts";
import type { FolderName } from "../../files.ts";

/** Where the user's files are in Yore's own file system. */
export const HOME = "/Home";

const FOLDERS: Readonly<Record<FolderName, string>> = {
  home: HOME,
  documents: `${HOME}/Documents`,
  desktop: `${HOME}/Desktop`,
  downloads: `${HOME}/Downloads`,
  music: `${HOME}/Music`,
  movies: `${HOME}/Movies`,
  pictures: `${HOME}/Pictures`,
  games: `${HOME}/Games`,
  trash: `${HOME}/Trash`,
  shared: `${HOME}/Shared`,
  site: `${HOME}/Site`,
  sync: `${HOME}/Sync`,
};

export function vfsFolder(name: FolderName): string {
  const path = FOLDERS[name] as string | undefined;
  if (path === undefined) throw new YoreError(`EINVAL: no folder named ${name}`, "EINVAL");
  return path;
}

/** Every named folder's path. */
export function vfsFolders(): string[] {
  return Object.values(FOLDERS);
}

/** Refuse an id that is not exactly one path segment. Shared by every backend. */
export function checkAppDataId(id: string): void {
  if (id === "" || id === "." || id === ".." || id.includes("/") || id.includes("\0"))
    throw new YoreError(`EINVAL: not an app id: ${JSON.stringify(id)}`, "EINVAL");
}

/** The folder every app's data folder is in: an app's is `<root>/<id>`. */
export function vfsAppDataRoot(): string {
  return `${HOME}/Library`;
}

export function vfsAppDataFolder(id: string): string {
  checkAppDataId(id);
  return `${vfsAppDataRoot()}/${id}`;
}

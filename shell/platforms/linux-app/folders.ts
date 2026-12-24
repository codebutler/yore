// Where Yore's named folders are on Linux: the user's own.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UserPlaces } from "../../../sdk/platform/native/linux/programs/wide-folder.ts";
import type { XdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";

export const linuxNamedFolders = (folders: XdgFolders) => ({
  desktop: folders.user.desktop,
  documents: folders.user.documents,
  downloads: folders.user.downloads,
  music: folders.user.music,
  movies: folders.user.movies,
  pictures: folders.user.pictures,
  games: join(folders.home, "Games"),
  trash: join(folders.data, "Trash/files"),
  shared: folders.user.shared,
  site: join(folders.home, "Site"),
  sync: join(folders.home, "Sync"),
});

/** Where Yore keeps what is its own: the apps' data, the settings, and the
 *  records of the services every app shares. */
export const linuxYoreFolders = (folders: XdgFolders) => ({
  appData: join(folders.data, "yore/apps"),
  settings: join(folders.config, "yore"),
  records: join(folders.data, "yore/services"),
});

/** What tells a folder with one program in it from one with other things. */
export const linuxUserPlaces = (folders: XdgFolders): UserPlaces => ({
  home: folders.home,
  named: Object.values(linuxNamedFolders(folders)),
  library: [
    join(folders.home, "Library"),
    join(folders.data, "yore"),
    linuxYoreFolders(folders).settings,
  ],
  runtime: folders.runtime,
});

/** Where the neighbors' shared folders are; null outside a session. */
export const neighborsFolder = (folders: XdgFolders): string | null =>
  folders.runtime && join(folders.runtime, "yore/neighbors");

/** Where `yore-mounts` puts the folders of file servers, each by its name. */
export const serversFolder = (folders: XdgFolders): string | null =>
  folders.runtime && join(folders.runtime, "yore/servers");

/** The neighbors' folder while they are mounted there. (Asked of the kernel's list, not
 *  the folder itself: that could wait on what mounts it.) */
export function mountedNeighbors(folders: XdgFolders): string | null {
  const folder = neighborsFolder(folders);
  if (!folder) return null;
  const mounts = readFileSync("/proc/self/mounts", "utf8").split("\n");
  return mounts.some((line) => line.split(" ")[1] === folder) ? folder : null;
}

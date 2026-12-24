// Where folder-sync keeps things, as the bound filesystem names them. Asked
// at call time: the filesystem binds after these modules load.
import { YoreError } from "../../../std/errors.ts";
import { appDataFolder, folder } from "../../files.ts";
import { folderPolicyForPath } from "../../files/policy.ts";
import { holdsProgramData, plainPath } from "../../sharing/internal/reserved.ts";

/** Where share records (and nothing a peer may see) live: sync's data folder. */
export function libraryRoot(): string {
  return appDataFolder("sync");
}

/** The folder new shares are created and joined under by default. */
export function defaultSyncRoot(): string {
  return folder("sync");
}

/** The folder a share keeps in step, as its record names it; throws for one
 *  that may not be synced, whether the share is made here or joined. */
export function syncRoot(path: string): string {
  const root = plainPath(path);
  if (root === null) throw new YoreError(`EINVAL: not a folder's path: ${path}`, "EINVAL");
  if (!folderPolicyForPath(root).sync)
    throw new YoreError(`Folder policy disables sync for ${root}`, "EACCES");
  if (holdsProgramData(root, { appDataFolder }))
    throw new YoreError(
      `${root} holds the data of your apps and can’t be synced.`,
      "HOLDS_APP_DATA",
    );
  if (`${root}/`.startsWith(`${libraryRoot()}/`))
    throw new YoreError(`${root} holds the keys of every synced folder.`, "EACCES");
  return root;
}

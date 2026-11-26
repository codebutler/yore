// Where folder-sync keeps things, as the bound filesystem names them. Asked
// at call time: the filesystem binds after these modules load.
import { appDataFolder, folder } from "../../files.ts";

/** Where share records (and nothing a peer may see) live: sync's data folder. */
export function libraryRoot(): string {
  return appDataFolder("sync");
}

/** The folder new shares are created and joined under by default. */
export function defaultSyncRoot(): string {
  return folder("sync");
}

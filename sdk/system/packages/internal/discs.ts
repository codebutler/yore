// Where installed disc images live: the packages service's data folder, as
// the bound filesystem names it. Asked at call time — the filesystem binds
// after this module loads.
import { appDataFolder } from "../../files.ts";

/** The folder that holds every installed disc image and its sidecars. */
export function discsDir(): string {
  return `${appDataFolder("packages")}/Discs`;
}

/** The path of the file `name` in the discs folder. */
export function discPath(name: string): string {
  return `${discsDir()}/${name}`;
}

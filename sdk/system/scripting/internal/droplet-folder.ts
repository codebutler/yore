// Where droplets live: the Droplets folder in the scripts data folder, as the
// bound filesystem names it. Kept out of droplet-manifest.ts, which stays a
// headless leaf with no Files import. Asked at call time: the filesystem
// binds after this module loads.
import { appDataFolder } from "../../files.ts";

/** The folder whose scripts and projects the registry surfaces as droplets. */
export function dropletsDir(): string {
  return `${appDataFolder("scripts")}/Droplets`;
}

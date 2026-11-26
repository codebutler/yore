import { appDataFolder } from "../files.ts";

/**
 * The installed-copy store: the "Installed Apps" folder in a data folder
 * (by default the apps service's, as the bound filesystem names it).
 */
export function installedAppsRoot(dataFolder: string = appDataFolder("apps")): string {
  return `${dataFolder}/Installed Apps`;
}

/** The store path of the /Apps path `appPath`. */
export function installedStorePath(appPath: string, root: string = installedAppsRoot()): string {
  if (appPath !== "/Apps" && !appPath.startsWith("/Apps/"))
    throw new Error(`Not an app path: ${appPath}`);
  return root + appPath.slice("/Apps".length);
}

/** The read-only /Apps presentation of the store path `storePath`. */
export function installedAppPath(storePath: string, root: string = installedAppsRoot()): string {
  if (storePath !== root && !storePath.startsWith(root + "/"))
    throw new Error(`Not an installed app store path: ${storePath}`);
  return "/Apps" + storePath.slice(root.length);
}

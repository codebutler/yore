/** The installed-copy store and its read-only /Apps presentation. */
export const INSTALLED_APPS_ROOT = "/Home/Library/Installed Apps";

export function installedStorePath(appPath: string): string {
  if (appPath !== "/Apps" && !appPath.startsWith("/Apps/"))
    throw new Error(`Not an app path: ${appPath}`);
  return INSTALLED_APPS_ROOT + appPath.slice("/Apps".length);
}

export function installedAppPath(storePath: string): string {
  if (storePath !== INSTALLED_APPS_ROOT && !storePath.startsWith(INSTALLED_APPS_ROOT + "/"))
    throw new Error(`Not an installed app store path: ${storePath}`);
  return "/Apps" + storePath.slice(INSTALLED_APPS_ROOT.length);
}

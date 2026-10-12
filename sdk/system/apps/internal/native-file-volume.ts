// Native providers expose read-only app files independently of the live
// registry. Boot can enumerate these files before registering any app.
import { staticFs } from "../../files/internal/static-fs.ts";
import { appEntries, wpEntry, saverEntry } from "./native-file-entries.ts";
import { appsInCategory, type CategorizedApp } from "./app-categories.ts";

export interface NativeFileCatalogEntry {
  readonly label: string;
  readonly kind: string;
  readonly category?: string;
  readonly icon?: string;
  readonly formerLabels?: string[];
}
export type NativeFileCatalog = Readonly<Record<string, NativeFileCatalogEntry>>;

/** Stable composited folder icon for native app folders. */
export const appFolderIcon = (inside: string) => ({ base: "px-folder", inside });

export function nativeFileVolumes(
  catalog: NativeFileCatalog,
  listCategory?: (category: string) => CategorizedApp[],
) {
  const byCategory =
    listCategory ??
    ((category: string) =>
      appsInCategory(catalog, category).map((row) => ({ ...row, manifest: catalog[row.id] })));
  const apps = staticFs({
    mountPath: "/Apps",
    subtree: {
      "/": () => byCategory("app").flatMap(appEntries),
      "/Accessories": () => byCategory("accessories").flatMap(appEntries),
      "/Reference": () => byCategory("reference").flatMap(appEntries),
      "/Personal": () => byCategory("personal").flatMap(appEntries),
      "/System": () => byCategory("system").flatMap(appEntries),
      "/Games": () => byCategory("game").flatMap(appEntries),
      "/Games/Beta": () => byCategory("game-beta").flatMap(appEntries),
      "/Legacy": () => byCategory("legacy").flatMap(appEntries),
      "/Internet": () => byCategory("internet").flatMap(appEntries),
      "/Media": () => byCategory("media").flatMap(appEntries),
      "/Studio": () => byCategory("studio").flatMap(appEntries),
      "/Work": () => byCategory("desk").flatMap(appEntries),
    },
    xattrs: {
      "/": { icon: "px-blocks" },
      "/Games": { icon: appFolderIcon("px-gamepad") },
      "/Games/Beta": { icon: appFolderIcon("px-bug"), hideIfEmpty: true },
      "/Legacy": { icon: appFolderIcon("px-save") },
      "/Internet": { icon: appFolderIcon("px-cloud") },
      "/Media": { icon: appFolderIcon("px-image") },
      "/Accessories": { icon: appFolderIcon("px-toolcase") },
      "/Reference": { icon: appFolderIcon("px-library-2") },
      "/Personal": { icon: appFolderIcon("px-avatar-square") },
      "/System": { icon: appFolderIcon("px-cpu") },
      "/Studio": { icon: appFolderIcon("px-easel") },
      "/Work": { icon: appFolderIcon("px-briefcase") },
    },
  });
  const system = staticFs({
    mountPath: "/System",
    subtree: {
      "/Apps": () => byCategory("service").flatMap(appEntries),
      "/Toys": () => byCategory("wallpaper").map(wpEntry),
      "/Savers": () => byCategory("saver").map(saverEntry),
      "/Settings": () => byCategory("setting").flatMap(appEntries),
    },
    xattrs: {
      "/": { icon: "px-toolcase" },
      "/Apps": { icon: appFolderIcon("px-cpu") },
      "/Settings": { icon: appFolderIcon("px-settings-cog") },
      "/Toys": { icon: appFolderIcon("px-image") },
      "/Savers": { icon: appFolderIcon("px-moon") },
    },
  });
  return { apps, system };
}

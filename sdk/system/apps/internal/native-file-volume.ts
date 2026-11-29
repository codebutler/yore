// Native providers expose read-only app files independently of the live
// registry. Boot can enumerate these files before registering any app.
import { promiseFrom } from "../../../std/promise.ts";
import { staticFs } from "../../files/internal/static-fs.ts";
import { appEntries, wpEntry, saverEntry } from "./native-file-entries.ts";
import { appsInCategory, type CategorizedApp } from "./app-categories.ts";
import { systemWebPages } from "../../web/internal/system-pages.ts";
import type { FileEntry } from "../../files/internal/entries.ts";
import { bundledPictureEntries } from "../../appearance/internal/bundled-pictures.ts";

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
  extraApps: (sub: string) => Promise<FileEntry[]> = () => promiseFrom(() => []),
  dynamicApps?: (sub: string) => Promise<FileEntry[] | null>,
) {
  const byCategory =
    listCategory ??
    ((category: string) =>
      appsInCategory(catalog, category).map((row) => ({ ...row, manifest: catalog[row.id] })));
  const rows = async (sub: string, category: string) => [
    ...byCategory(category).flatMap(appEntries),
    ...(await extraApps(sub)),
  ];
  const apps = staticFs({
    mountPath: "/Apps",
    subtree: {
      "/": () => rows("/", "app"),
      "/Accessories": () => rows("/Accessories", "accessories"),
      "/Reference": () => rows("/Reference", "reference"),
      "/Personal": () => rows("/Personal", "personal"),
      "/System": () => rows("/System", "system"),
      "/Games": () => rows("/Games", "game"),
      "/Games/Beta": () => rows("/Games/Beta", "game-beta"),
      "/Legacy": () => rows("/Legacy", "legacy"),
      "/Internet": () => rows("/Internet", "internet"),
      "/Media": () => rows("/Media", "media"),
      "/Studio": () => rows("/Studio", "studio"),
      "/Work": () => rows("/Work", "desk"),
    },
    dynamicSubtree: dynamicApps,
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
      "/Pictures": () => bundledPictureEntries(),
      "/Web": systemWebPages,
    },
    xattrs: {
      "/": { icon: "px-toolcase" },
      "/Apps": { icon: appFolderIcon("px-cpu") },
      "/Settings": { icon: appFolderIcon("px-settings-cog") },
      "/Toys": { icon: appFolderIcon("px-image") },
      "/Savers": { icon: appFolderIcon("px-moon") },
      "/Pictures": { icon: appFolderIcon("px-gallery-thumbnails") },
      "/Web": { icon: appFolderIcon("px-globe") },
    },
  });
  return { apps, system };
}

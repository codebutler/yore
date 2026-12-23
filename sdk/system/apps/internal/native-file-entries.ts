import { appFolder } from "./app-categories.ts";
import type { FileEntry } from "../../files/internal/entries.ts";

// One registry row as consumed by the entry mappers below (structural
// subset of sdk/system/apps.ts's APPS entries).
type RegistryRow = {
  id: string;
  kind?: string;
  label: string;
  icon?: string | null;
  category?: string;
  formerLabels?: string[];
  manifest?: object;
};

function basename(label: string, ext: string) {
  // Use the label verbatim — labels are already human-readable. The
  // extension is the "file type" affordance (.app/.wp/.sav).
  return label + ext;
}

export function appEntry(row: RegistryRow) {
  // type carries launch semantics ('app' or 'game'); category controls
  // placement in the VFS tree. A windowed app can use type:'app' but
  // category:'game-beta' to live in /Apps/Games/Beta.
  const cat = row.category || row.kind;
  const name = basename(row.label, ".app");
  const base = appFolder(cat || "app");
  return {
    type: row.kind,
    name,
    path: `${base}/${name}`,
    appId: row.id,
    label: row.label,
    icon: row.icon ? { base: row.icon } : null,
    kind: row.kind,
    category: cat,
    ...(row.manifest ? { appManifest: row.manifest, shipped: true } : {}),
  };
}

/** Current app entry plus unlisted aliases for native app former labels. */
export function appEntries(row: RegistryRow): FileEntry[] {
  const current = appEntry(row);
  return [current, ...formerAppAliases(row, current.path)];
}

function appAlias(row: RegistryRow, label: string, target: string, extension: string): FileEntry {
  const cat = row.category || row.kind;
  const name = basename(label, extension);
  const base = appFolder(cat || "app");
  return {
    type: "alias",
    name,
    path: `${base}/${name}`,
    target,
    hidden: true,
    appId: row.id,
    label,
    icon: row.icon ? { base: row.icon } : null,
    kind: "alias",
    category: cat,
  };
}

/** Stat-only aliases from `formerLabels` → the current `.app` path. */
export function formerAppAliases(row: RegistryRow, currentPath: string): FileEntry[] {
  return (row.formerLabels || [])
    .filter((label) => label && label !== row.label)
    .map((label) => {
      return appAlias(row, label, currentPath, ".app");
    });
}

/** User-alias rewrites after a label change (`Display.app` → `Appearance.app`). */
export function formerAppPathRewrites(row: RegistryRow): Array<{
  from: string;
  to: string;
  oldFile: string;
  newFile: string;
}> {
  const current = appEntry(row);
  const to = current.path;
  const newFile = current.name;
  return formerAppAliases(row, to).map((alias) => ({
    from: alias.path as string,
    to,
    oldFile: alias.name as string,
    newFile,
  }));
}

export function wpEntry(row: RegistryRow) {
  return {
    type: "wallpaper",
    name: basename(row.label, ".wp"),
    path: "/System/Toys/" + basename(row.label, ".wp"),
    appId: row.id,
    label: row.label,
    icon: row.icon ? { base: row.icon } : null,
    kind: "wallpaper",
    ...(row.manifest ? { appManifest: row.manifest, shipped: true } : {}),
  };
}

export function saverEntry(row: RegistryRow) {
  return {
    type: "saver",
    name: basename(row.label, ".sav"),
    path: "/System/Savers/" + basename(row.label, ".sav"),
    appId: row.id,
    label: row.label,
    icon: row.icon ? { base: row.icon } : null,
    kind: "saver",
    ...(row.manifest ? { appManifest: row.manifest, shipped: true } : {}),
  };
}

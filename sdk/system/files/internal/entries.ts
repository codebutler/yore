// Pure entry-shape mappers. Each takes one registry row and shapes it
// into the virtual-file payload that the /Apps and /System staticFs
// backends return.
//
// All entries share { type, name, path }. Additional fields are per-type:
//   app/game/wallpaper/saver: appId, label, icon, kind
//
// Type values mirror the registry's `kind` plus 'folder', 'alias', 'page',
// 'music', 'movie' (the user-fs.js records).

// ── Shared record/entry vocabulary ───────────────────────────────────
// One structural type for the records that flow through the VFS seam:
// userFS rows, staticFs/read-only listings, and the dispatcher-reshaped
// entries apps see. The payload vocabulary (folder/alias/note/image/
// music/movie/file) is documented at the top of sdk/system/files/internal/user-fs.ts; the
// index signature carries per-type payload fields not named here.
// Deliberately a type alias (not an interface) so anonymous backend
// records get an implicit index signature and stay assignable.
export type VfsEntry = {
  id?: string;
  parentId?: string | null;
  name?: string;
  type?: string;
  path?: string | null;
  parent?: string | null;
  modifiedAt?: number;
  writable?: boolean;
  versioning?: boolean;
  icon?: unknown; // 'px-*' class or a { base, inside } composited spec
  target?: string; // alias
  body?: string; // note/image inline payload
  blob?: Blob; // OS-dragged bytes (single-payload files)
  /** Append-built multi-part payload from vfs.openWrite — prefer over `blob`. */
  blobs?: Blob[];
  file?: string; // seeded static asset path
  mime?: string;
  size?: number;
  kind?: string;
  origName?: string;
  originalPath?: string | null;
  x?: number;
  y?: number;
  /** Present on former-label aliases: list() omits them, stat() still finds them. */
  hidden?: boolean;
  [key: string]: unknown;
};

// One registry row as consumed by the entry mappers below (structural
// subset of sdk/system/apps.ts's APPS entries).
type RegistryRow = {
  id: string;
  kind?: string;
  label: string;
  icon?: string | null;
  category?: string;
  formerLabels?: string[];
};

function basename(label: string, ext: string) {
  // Use the label verbatim — labels are already human-readable. The
  // extension is the "file type" affordance (.app/.wp/.sav).
  return label + ext;
}

// Where each category's entries live in the VFS tree.
const CATEGORY_PATHS: Record<string, string> = {
  app: "/Apps/",
  accessories: "/Apps/Accessories/",
  reference: "/Apps/Reference/",
  personal: "/Apps/Personal/",
  system: "/Apps/System/",
  game: "/Apps/Games/",
  "game-beta": "/Apps/Games/Beta/",
  legacy: "/Apps/Legacy/",
  // Behind-the-scenes apps not meant to be launched from the Start menu
  // (it only enumerates /Apps). Setup and future driver/service apps live
  // here so they stay browsable in Filer but out of the menu.
  service: "/System/Apps/",
  internet: "/Apps/Internet/",
  media: "/Apps/Media/",
  studio: "/Apps/Studio/",
  desk: "/Apps/Work/",
  setting: "/System/Settings/",
};

export function appEntry(row: RegistryRow) {
  // type carries launch semantics ('app' or 'game'); category controls
  // placement in the VFS tree. Solitaire is type:'app' (windowed) but
  // category:'game-beta' so it lives in /Apps/Games/Beta.
  const cat = row.category || row.kind;
  const name = basename(row.label, ".app");
  const base = (cat && CATEGORY_PATHS[cat]) || CATEGORY_PATHS.app;
  return {
    type: row.kind,
    name,
    path: base + name,
    appId: row.id,
    label: row.label,
    icon: row.icon || null,
    kind: row.kind,
    category: cat,
  };
}

/** Current `.app` entry plus unlisted aliases for `formerLabels`. */
export function appEntries(row: RegistryRow): VfsEntry[] {
  const current = appEntry(row);
  return [current, ...formerAppAliases(row, current.path as string)];
}

/** Stat-only aliases from `formerLabels` → the current `.app` path. */
export function formerAppAliases(row: RegistryRow, currentPath: string): VfsEntry[] {
  return (row.formerLabels || [])
    .filter((label) => label && label !== row.label)
    .map((label) => {
      const name = basename(label, ".app");
      const cat = row.category || row.kind;
      const base = (cat && CATEGORY_PATHS[cat]) || CATEGORY_PATHS.app;
      return {
        type: "alias",
        name,
        path: base + name,
        target: currentPath,
        hidden: true,
        appId: row.id,
        label,
        icon: row.icon || null,
        kind: "alias",
        category: cat,
      };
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
  const to = current.path as string;
  const newFile = current.name as string;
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
    icon: row.icon || null,
    kind: "wallpaper",
  };
}

export function saverEntry(row: RegistryRow) {
  return {
    type: "saver",
    name: basename(row.label, ".sav"),
    path: "/System/Savers/" + basename(row.label, ".sav"),
    appId: row.id,
    label: row.label,
    icon: row.icon || null,
    kind: "saver",
  };
}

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
// music/movie/file) is documented at the top of js/vfs/user-fs.ts; the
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
  blob?: Blob; // OS-dragged bytes
  file?: string; // seeded static asset path
  mime?: string;
  size?: number;
  kind?: string;
  origName?: string;
  originalPath?: string | null;
  handle?: VfsFileHandle; // Chromium drag-import live handle
  x?: number;
  y?: number;
  [key: string]: unknown;
};

// The slice of a FileSystemFileHandle the VFS touches (structural — the
// permission methods are Chromium extensions absent from lib.dom).
export type VfsFileHandle = {
  queryPermission?: (opts: { mode: string }) => Promise<string>;
  requestPermission?: (opts: { mode: string }) => Promise<string>;
  getFile: () => Promise<File>;
};

// One registry row as consumed by the entry mappers below (structural
// subset of js/app-registry.ts's APPS entries).
type RegistryRow = {
  id: string;
  kind?: string;
  label: string;
  icon?: string | null;
  category?: string;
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

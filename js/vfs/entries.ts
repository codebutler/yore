// Pure entry-shape mappers. Each takes one registry row and shapes it
// into the virtual-file payload that the /Apps and /System staticFs
// backends return.
//
// All entries share { type, name, path }. Additional fields are per-type:
//   app/game/wallpaper/saver: appId, label, icon, kind
//
// Type values mirror the registry's `kind` plus 'folder', 'alias', 'page',
// 'music', 'movie' (the user-fs.js records).

function basename(label: any, ext: string) {
  // Use the label verbatim — labels are already human-readable. The
  // extension is the "file type" affordance (.app/.wp/.sav).
  return label + ext;
}

// Where each category's entries live in the VFS tree.
const CATEGORY_PATHS = {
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

export function appEntry(row: { category: any; kind: any; label: any; id: any; icon: any; }) {
  // type carries launch semantics ('app' or 'game'); category controls
  // placement in the VFS tree. Solitaire is type:'app' (windowed) but
  // category:'game-beta' so it lives in /Apps/Games/Beta.
  const cat = row.category || row.kind;
  const name = basename(row.label, ".app");
  const base = CATEGORY_PATHS[cat] || CATEGORY_PATHS.app;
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

export function wpEntry(row: { label: any; id: any; icon: any; }) {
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

export function saverEntry(row: { label: any; id: any; icon: any; }) {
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

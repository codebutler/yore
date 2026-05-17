// Pure entry-shape mappers. Each takes one registry row or manifest row
// and shapes it into the virtual-file payload that listing mounts return.
//
// All entries share { type, name, path }. Additional fields are per-type:
//   app/game/wallpaper/saver: appId, label, icon, kind
//   music:                    file, title, artist, duration
//
// Type values mirror the registry's `kind` plus 'folder', 'alias', 'doc',
// 'page' ('page' is a static document under /Pages; folder/alias/doc come
// from user-fs.js records).

function basename(label, ext) {
  // Use the label verbatim — labels are already human-readable. The
  // extension is the "file type" affordance (.app/.wp/.sav).
  return label + ext;
}

// Where each category's entries live in the VFS tree.
const CATEGORY_PATHS = {
  app:         '/Apps/',
  tool:        '/Apps/Tools/',
  game:        '/Apps/Games/',
  internet:    '/Apps/Internet/',
  media:       '/Apps/Media/',
  work:        '/Apps/Work/',
  setting:     '/System/Settings/',
};

export function appEntry(row) {
  // type carries launch semantics ('app' or 'game'); category controls
  // placement in the VFS tree. Cards is type:'app' (windowed) but
  // category:'game' so it lives in /Apps/Games.
  const cat = row.category || row.kind;
  const name = basename(row.label, '.app');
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

export function wpEntry(row) {
  return {
    type: 'wallpaper',
    name: basename(row.label, '.wp'),
    path: '/System/Toys/' + basename(row.label, '.wp'),
    appId: row.id,
    label: row.label,
    icon: row.icon || null,
    kind: 'wallpaper',
  };
}

export function saverEntry(row) {
  return {
    type: 'saver',
    name: basename(row.label, '.sav'),
    path: '/System/Savers/' + basename(row.label, '.sav'),
    appId: row.id,
    label: row.label,
    icon: row.icon || null,
    kind: 'saver',
  };
}

export function musicEntry(row) {
  return {
    type: 'music',
    name: row.title + '.mid',
    path: '/Home/Music/' + row.title + '.mid',
    file: row.file,
    title: row.title,
    artist: row.artist,
    duration: row.duration ?? null,
  };
}

// ASCII cinema — Flick reads `format` to pick the parser (currently
// only Simon Jansen's "asciimation" frame-stream is wired up, but
// .cast/.ttyrec can slot in later). The movie→Flick binding lives in
// the registry (`opens: ['movie']`) — file-opener falls back to that
// when an entry has no explicit creator.
export function movieEntry(row) {
  // No explicit `icon` — let icon-glyph fall through to the registry's
  // type→fileIcon mapping so Flick's `fileIcon: 'px-clapperboard'` wins.
  // Hardcoding here would shadow that and force Flick's launcher icon.
  return {
    type: 'movie',
    name: row.title,
    path: '/Home/Movies/' + row.title,
    file: row.file,
    title: row.title,
    credit: row.credit ?? null,
    format: row.format || 'asciimation',
  };
}

// A page is a static document under /pages/ served as a real file. The
// Browser app reads `file` (a same-origin URL) and either renders markdown
// (.md) or loads the file directly into its iframe (.html).
export function pageEntry(row, parentPath = '/Pages') {
  return {
    type: 'page',
    name: row.name,
    path: parentPath + '/' + row.name,
    file: 'pages/' + row.file,
    title: row.title || row.name,
    icon: 'px-file-text',
  };
}

// Shortcut — a .desktop-style descriptor: declares an icon (either a
// Pixelarticon class or an image URL via iconImg) and a target the
// double-click should open (URL, /Pages path, /Apps/X.app
// path, or null for inert).
//
// Used by /Work, /Projects, and anywhere we want a "file you can
// double-click to open something" without modeling a whole app for it.
export function shortcutEntry({ name, parentPath, icon, iconImg, target, ...meta }) {
  return {
    type: 'shortcut',
    name,
    path: parentPath + (parentPath.endsWith('/') ? '' : '/') + name,
    icon: icon || null,
    iconImg: iconImg || null,
    target: target || null,
    ...meta,
  };
}

// Single source of truth for everything launchable in the app — every
// Start menu entry, every desktop alias, every wallpaper. Each entry's
// `module` is a thunk returning a dynamic import; modules cache after
// first load so subsequent launches are a synchronous toggle.
//
// Four kinds:
//   app       — opens a window. Toggle show/hide.
//   game      — interactive full-screen takeover (Snake, Mines, etc.).
//   wallpaper — ambient full-screen visual (Matrix, Conway, etc.).
//   saver     — screensaver pool entry.
//
// Mutual exclusion spans game + wallpaper + saver — only one full-screen
// visual can run at a time (they all share the grid canvas).
//
// Standardized app surface (every app module exports the same names):
//   Windowed (kind: 'app'):
//     show(opts?)        — open the window (or new instance for filer/notes)
//     hide()             — close the window
//     isVisible()        — returns boolean
//   Visual (kind: 'game' | 'wallpaper' | 'saver'):
//     start(...args)     — begin the takeover
//     stop()             — end the takeover
//     isActive()         — returns boolean
//   Optional:
//     mount()            — eager-boot hook (for `eager: true` entries)
//     openFile(entry)    — file-handler hook (paired with `opens: [...]`)
//
// Registry entries are pure metadata — no thunks. The dispatcher in
// launchApp/startApp calls mod.show() / mod.start() / etc. directly.
//
// Optional fields:
//   icon        — Pixelarticon class hint (e.g. 'px-user'). Falls back to
//                 a generic mini-window glyph in the renderer.
//   eager       — true if the module must mount at boot.
//   opens       — list of VFS entry type codes this app handles. Looked
//                 up by file-opener.js when no creator overrides it.

export const APPS = {
  // Work, Projects, and Contact used to be custom apps with their own
  // window templates. They're now plain VFS folders (/Work, /Projects,
  // /Contact) full of .desktop-style shortcut files — see the mount
  // table in js/vfs/index.js. Desktop aliases for them point at the
  // folder paths; double-click opens a Filer window.

  // ── Lazy app windows ────────────────────────────────────────────────
  browser: {
    label: 'Browser',
    kind: 'app',
    category: 'internet',
    icon: 'px-globe',          // launcher glyph
    fileIcon: 'px-file-text',  // page-file glyph
    opens: ['page'],
    module: () => import('./apps/browser/index.js'),
  },
  buddies: {
    label: 'Buddies',
    kind: 'app',
    category: 'internet',
    icon: 'px-users',
    module: () => import('./apps/buddies/index.js'),
  },
  player: {
    // Lazy: tray icon + windows are created on first launch. The startClosed
    // window scaffolding in mount() is still used when the user opens it,
    // it just doesn't run at boot anymore.
    label: 'Player',
    kind: 'app',
    category: 'media',
    icon: 'px-music-hn',
    opens: ['music'],
    module: () => import('./apps/player/index.js'),
  },
  cam: {
    label: 'Cam',
    kind: 'app',
    category: 'media',
    icon: 'px-video',
    module: () => import('./apps/cam/index.js'),
  },
  groove: {
    label: 'Groove',
    kind: 'app',
    category: 'media',
    icon: 'px-keyboard-music',
    module: () => import('./apps/groove/index.js'),
  },
  flick: {
    label: 'Flick',
    kind: 'app',
    category: 'media',
    icon: 'px-video-np',        // launcher glyph
    fileIcon: 'px-clapperboard', // movie-file glyph
    opens: ['movie'],
    module: () => import('./apps/flick/index.js'),
  },
  calculator: {
    label: 'Calc',
    kind: 'app',
    category: 'tool',
    icon: 'px-calculator',
    module: () => import('./apps/calculator/index.js'),
  },
  notes: {
    label: 'Notes',
    kind: 'app',
    category: 'tool',
    icon: 'px-note',
    eager: true,                 // mount() runs the doc→note migration + seeds the welcome note
    opens:   ['note'],
    creates: [{
      label: 'Note',
      type:  'note',
      defaultName:   'New Note',
      defaultRecord: { type: 'note', creator: 'notes', body: '' },
    }],
    module: () => import('./apps/notes/index.js'),
  },
  write: {
    label: 'Write',
    kind: 'app',
    category: 'work',
    icon: 'px-pencil',
    fileIcon: 'px-file-text',
    opens:   ['doc'],
    creates: [{
      label: 'Write Document',
      type:  'doc',
      defaultName:   'New Document',
      defaultRecord: { type: 'doc', creator: 'write', body: '<p></p>' },
    }],
    module: () => import('./apps/write/index.js'),
  },
  solitaire: {
    label: 'Solitaire',
    kind: 'app',          // launch semantics: windowed
    category: 'game',     // listing placement: /Apps/Games
    icon: 'px-spade',
    module: () => import('./apps/solitaire/index.js'),
  },
  hearts: {
    label: 'Hearts',
    kind: 'app',
    category: 'game',
    icon: 'px-heart',
    module: () => import('./apps/hearts/index.js'),
  },
  paint: {
    label: 'Paint',
    kind: 'app',
    category: 'tool',
    icon: 'px-paint-brush',
    opens:   ['image'],
    creates: [{
      label: 'Image',
      type:  'image',
      defaultName:   'New Image',
      defaultRecord: { type: 'image', creator: 'paint', body: '' },
    }],
    module: () => import('./apps/paint/index.js'),
  },
  whiteboard: {
    label: 'Whiteboard',
    kind: 'app',
    category: 'internet',
    icon: 'px-pencil',
    module: () => import('./apps/whiteboard/index.js'),
  },
  clock: {
    label: 'Clock',
    kind: 'app',
    category: 'tool',
    icon: 'px-clock',
    module: () => import('./apps/clock/index.js'),
  },
  cards: {
    label: 'Cards',
    kind: 'app',
    category: 'tool',
    icon: 'px-archive',
    // TODO: VFS wiring — when the 'card' record type lands, add:
    //   opens:   ['card'],
    //   creates: [{
    //     label: 'Cards',
    //     type:  'card',
    //     defaultName:   'New Cards',
    //     defaultRecord: { type: 'card', creator: 'cards', cards: [] },
    //   }],
    module: () => import('./apps/cards/index.js'),
  },
  'task-manager': {
    label: 'Task Manager',
    kind: 'app',
    category: 'tool',
    icon: 'px-toolcase',
    module: () => import('./apps/task-manager/index.js'),
  },
  'settings-screensaver': {
    label: 'Screen Saver',
    kind: 'app',
    category: 'setting',     // lives in /System/Settings
    icon: 'px-settings-cog',
    module: () => import('./apps/settings-screensaver/index.js'),
  },
  'settings-sharing': {
    label: 'Sharing',
    kind: 'app',
    category: 'setting',
    icon: 'px-pc-case',
    module: () => import('./apps/settings-sharing/index.js'),
  },
  registry: {
    label: 'Registry Editor',
    kind: 'app',
    category: 'setting',
    icon: 'px-pc-case',
    module: () => import('./apps/registry/index.js'),
  },
  filer: {
    // Registry label + icon present as "PC" (entry point to browse
    // the whole VFS). The app itself is still Filer — each opened
    // window labels its titlebar with the current folder name, not
    // the registry label.
    //
    // category:'shell' keeps PC out of every /Apps* and /System* mount
    // (nothing lists `shell`). Launch surfaces are the desktop icon
    // and the hard-coded Start menu entry — PC is OS chrome, not
    // user-installed software, so it shouldn't appear browsing files.
    label: 'PC',
    kind: 'app',
    category: 'shell',
    icon: 'px-computer',      // launcher glyph (PC entry point)
    fileIcon: 'px-folder',    // folder-entry glyph
    opens:   ['folder'],
    creates: [{
      label: 'Folder',
      type:  'folder',
      defaultName:   'New Folder',
      defaultRecord: { type: 'folder' },
    }],
    module: () => import('./apps/filer/index.js'),
  },
  egg: {
    // Lazy: window + tray icon are created on first launch. The pet sim
    // only ticks while the app is loaded; it no longer runs from boot.
    label: 'Egg',
    kind: 'app',
    category: 'game',
    icon: 'px-egg',
    module: () => import('./apps/egg/index.js'),
  },
  reversi: {
    label: 'Reversi',
    kind: 'app',
    category: 'game',
    icon: 'px-target',
    module: () => import('./apps/reversi/index.js'),
  },

  // ── Games-as-wallpapers (interactive full-screen takeover). These
  //     live under /System/Toys + the desktop wallpaper picker
  //     because they're full-screen visuals — same launch semantics
  //     as ambient wallpapers (start/stop, mutually exclusive). Each
  //     also has a windowed twin below ('<name>-app') that runs the
  //     same game logic inside a cb-window.
  snake:    { label: 'Snake',    kind: 'game', category: 'wallpaper', icon: 'px-spiral',  module: () => import('./apps/snake/index.js') },
  arkanoid: { label: 'Arkanoid', kind: 'game', category: 'wallpaper', icon: 'px-gamepad', module: () => import('./apps/arkanoid/index.js') },
  chomp:    { label: 'Chomp',    kind: 'game', category: 'wallpaper', icon: 'px-ghost',   module: () => import('./apps/chomp/index.js') },
  invaders: { label: 'Invaders', kind: 'game', category: 'wallpaper', icon: 'px-alien',   module: () => import('./apps/invaders/index.js') },
  mines:    { label: 'Mines',    kind: 'game', category: 'wallpaper', icon: 'px-bomb',    module: () => import('./apps/mines/index.js') },
  walls:    { label: 'Walls',    kind: 'game', category: 'wallpaper', icon: 'px-volleyball',  module: () => import('./apps/walls/index.js') },

  // ── Toys-as-apps. Same game logic as the wallpaper twins above, but
  //     mounted in a cb-window with no desktop-window obstacles — the
  //     game plays inside its own window instead of taking over the
  //     screen. category:'game' places them in /Apps/Games alongside
  //     Cards and Egg.
  'snake-app':    { label: 'Snake',    kind: 'app', category: 'game', icon: 'px-spiral',  module: () => import('./apps/snake/app.js') },
  'arkanoid-app': { label: 'Arkanoid', kind: 'app', category: 'game', icon: 'px-gamepad', module: () => import('./apps/arkanoid/app.js') },
  'chomp-app':    { label: 'Chomp',    kind: 'app', category: 'game', icon: 'px-ghost',   module: () => import('./apps/chomp/app.js') },
  'invaders-app': { label: 'Invaders', kind: 'app', category: 'game', icon: 'px-alien',   module: () => import('./apps/invaders/app.js') },
  'mines-app':    { label: 'Mines',    kind: 'app', category: 'game', icon: 'px-bomb',    module: () => import('./apps/mines/app.js') },
  'walls-app':    { label: 'Walls',    kind: 'app', category: 'game', icon: 'px-volleyball',  module: () => import('./apps/walls/app.js') },
  'tetris-app':   { label: 'Tetris',   kind: 'app', category: 'game', icon: 'px-blocks',  module: () => import('./apps/tetris/app.js') },
  'asteroids-app': { label: 'Asteroids', kind: 'app', category: 'game', icon: 'px-asteroid', module: () => import('./apps/asteroids/app.js') },

  pinball: {
    label: 'Pinball',
    kind: 'app',
    category: 'game',
    icon: 'px-zap',
    module: () => import('./apps/pinball/index.js'),
  },

  // DOOM (chocolate-doom wasm vendored under vendor/doom/). Single
  // windowed app — no wallpaper twin; the engine takes too much canvas
  // real estate to read at desktop scale. P2P deathmatch will plug into
  // the existing Trystero stack via a WebSocket polyfill (see
  // js/apps/doom/net.js once it lands).
  doom: {
    label: 'DOOM',
    kind: 'app',
    category: 'game',
    icon: 'px-target',
    module: () => import('./apps/doom/index.js'),
  },

  // ── Wallpapers (ambient full-screen visual) ──────────────────────────
  matrix:     { label: 'Matrix',     kind: 'wallpaper', icon: 'px-square', module: () => import('./apps/matrix/index.js') },
  conway:     { label: 'Conway',     kind: 'wallpaper', icon: 'px-square', module: () => import('./apps/conway/index.js') },
  snow:       { label: 'Snow',       kind: 'wallpaper', icon: 'px-cloud',  module: () => import('./apps/snow/index.js') },
  sonar:      { label: 'Sonar',      kind: 'wallpaper', icon: 'px-radio',  module: () => import('./apps/sonar/index.js') },
  mandelbrot: { label: 'Mandelbrot', kind: 'wallpaper', icon: 'px-image',  module: () => import('./apps/mandelbrot/index.js') },
  turing:     { label: 'Turing',     kind: 'wallpaper', icon: 'px-square', module: () => import('./apps/turing/index.js') },

  // ── Savers (screensaver pool) ────────────────────────────────────────
  'bouncing-logo':   { label: 'Bouncing Logo',   kind: 'saver', icon: 'px-square', module: () => import('./apps/bouncing-logo/index.js') },
  starfield:         { label: 'Starfield',       kind: 'saver', icon: 'px-square', module: () => import('./apps/starfield/index.js') },
  pipes:             { label: 'Pipes',           kind: 'saver', icon: 'px-square', module: () => import('./apps/pipes/index.js') },
  'flying-toasters': { label: 'Flying Toasters', kind: 'saver', icon: 'px-square', module: () => import('./apps/flying-toasters/index.js') },
};

// Full-screen-visual kinds: any of these takes over the grid canvas.
// Mutual exclusion in launchApp / startApp / currentVisualId / screensaver
// spans this whole set — they can't coexist visually.
const VISUAL_KINDS = new Set(['wallpaper', 'saver', 'game']);

// Cache of resolved app modules. An app appears here only after its first
// launch — `isAppActive` for an unloaded app returns false (correct: an
// app you've never opened can't be active).
const loaded = new Map();

async function loadApp(id) {
  if (loaded.has(id)) return loaded.get(id);
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  const mod = await entry.module();
  loaded.set(id, mod);
  return mod;
}

// Auto-quit: an app is "running" if it has at least one non-closed
// window OR at least one tray icon. When both drop to zero (last
// window closed and no tray to anchor it), call mod.quit?.() and drop
// the module from the loaded map so the next launch starts fresh.
//
// Window ownership is matched via the `app` attribute (set by mountApp).
// Tray ownership is matched via the `<cb-tray-icon data-id>` matching
// the app id by default, or any id listed in entry.trayIds.
function appHasLiveWindow(id) {
  const sel = `cb-window[app="${id}"]:not([data-closed])`;
  return !!document.querySelector(sel);
}
function appHasTrayIcon(id) {
  const entry = APPS[id];
  const ids = entry?.trayIds || [id];
  for (const tid of ids) {
    if (document.querySelector(`cb-tray-icon[data-id="${tid}"]`)) return true;
  }
  return false;
}

// Snapshot of every app whose module is currently loaded. Task Manager
// uses this to render a row per running app. `windowCount` is a live
// DOM query — reflects actual cb-window count, not the app's internal
// idea of "open". Sorted by label for stable display.
export function listLoadedApps() {
  const out = [];
  for (const id of loaded.keys()) {
    const entry = APPS[id];
    if (!entry) continue;
    const windowCount = document.querySelectorAll(
      `cb-window[app="${id}"]:not([data-closed])`
    ).length;
    out.push({
      id,
      label: entry.label,
      windowCount,
      hasTray: appHasTrayIcon(id),
    });
  }
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}

export function maybeQuit(id) {
  if (!loaded.has(id)) return;
  if (appHasLiveWindow(id)) return;
  if (appHasTrayIcon(id)) return;
  const mod = loaded.get(id);
  try { mod.quit?.(); } catch (e) { console.error('[registry] quit threw:', id, e); }
  loaded.delete(id);
}

// Force-quit, used by the tray-icon Quit menu. Calls quit() and drops
// the module entry regardless of window/tray state. The quit() itself
// is expected to tear down its tray icon, so a subsequent maybeQuit
// is a no-op.
export function quitApp(id) {
  if (!loaded.has(id)) return;
  const mod = loaded.get(id);
  try { mod.quit?.(); } catch (e) { console.error('[registry] quit threw:', id, e); }
  loaded.delete(id);
}

// Stop a loaded visual and drop it from the loaded map. Visuals have no
// windows or tray, so the maybeQuit() auto-clean path never fires for
// them — this is the equivalent cleanup hook, keeping the
// loaded ⇔ running invariant true for the saver/wallpaper/game kinds.
function unloadVisual(id) {
  if (!loaded.has(id)) return;
  const mod = loaded.get(id);
  try { if (mod.isActive()) mod.stop(); }
  catch (e) { console.error('[registry] stop threw:', id, e); }
  loaded.delete(id);
}

// Hook into window-actions so every cluster close triggers an
// auto-quit check for the app the closed window belonged to.
import('./window-actions.js').then(({ onWindowClosed }) => {
  onWindowClosed((win) => {
    const id = win.getAttribute('app');
    if (id) {
      // Defer until the fade transition ends so the DOM is settled
      // when the check runs (data-closed is already on).
      setTimeout(() => maybeQuit(id), 0);
    }
  });
});

// Public alias — file-opener.js shares this cache so opening a file via
// a creator/type lookup uses the same module instance as launching the
// app from the Start menu.
export const loadAppModule = loadApp;

// Toggle launch: show ↔ hide for app windows; start ↔ stop for visuals
// (with mutual exclusion across game / wallpaper / saver). Args are
// forwarded to mod.start() / mod.show() so e.g. snake can take the
// click coords.
export async function launchApp(id, ...args) {
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  const mod = await loadApp(id);
  if (entry.kind === 'app') {
    if (mod.isVisible()) mod.hide();
    else mod.show(...args);
    return;
  }
  if (VISUAL_KINDS.has(entry.kind)) {
    if (mod.isActive()) { unloadVisual(id); return; }
    // Mutual exclusion: stop any visual that's already loaded + active.
    // Only check apps we've already loaded — unloaded ones can't be active.
    for (const [otherId, otherEntry] of Object.entries(APPS)) {
      if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
      if (otherId === id) continue;
      if (!loaded.has(otherId)) continue;
      unloadVisual(otherId);
    }
    mod.start(...args);
    return;
  }
}

// Synchronous "is this app active right now" — used by menus to render
// checkmarks. False for any app whose module hasn't loaded yet.
export function isAppActive(id) {
  if (!loaded.has(id)) return false;
  const entry = APPS[id];
  const mod = loaded.get(id);
  if (entry.kind === 'app')         return mod.isVisible();
  if (VISUAL_KINDS.has(entry.kind)) return mod.isActive();
  return false;
}

// Non-toggling start. Stops any currently-running visual (mutual
// exclusion) before starting the requested one. Idempotent: if the
// target is already running, this is a no-op.
export async function startApp(id, ...args) {
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  if (!VISUAL_KINDS.has(entry.kind)) {
    throw new Error('startApp only valid for visual kinds (game/wallpaper/saver): ' + id);
  }
  const mod = await loadApp(id);
  if (mod.isActive()) return mod;
  for (const [otherId, otherEntry] of Object.entries(APPS)) {
    if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
    if (otherId === id) continue;
    if (!loaded.has(otherId)) continue;
    unloadVisual(otherId);
  }
  mod.start(...args);
  return mod;
}

// Non-toggling stop. No-op if the app isn't loaded or isn't active.
export function stopApp(id) {
  const entry = APPS[id];
  if (!entry) return;
  if (!loaded.has(id)) return;
  if (VISUAL_KINDS.has(entry.kind)) unloadVisual(id);
}

// id of the currently-active visual (game/wallpaper/saver), or null.
// Used by the screensaver orchestrator to honour the "saver replaces
// wallpaper / game" rule.
export function currentVisualId() {
  for (const [id, entry] of Object.entries(APPS)) {
    if (!VISUAL_KINDS.has(entry.kind)) continue;
    if (!loaded.has(id)) continue;
    if (loaded.get(id).isActive()) return id;
  }
  return null;
}

// True when a `kind: 'game'` toy is the active full-screen visual. Used
// by the desktop's arrow-key icon nav to step aside — while Snake is
// running, arrows steer the snake, not the icon selection.
export function isGameActive() {
  const id = currentVisualId();
  return id != null && APPS[id].kind === 'game';
}

// All ids eligible for the screensaver pool — only `kind: 'saver'`.
// Games and wallpapers stay out of the saver rotation, but the visual
// mutual exclusion in launchApp/startApp/currentVisualId still spans
// all three because they share the grid canvas.
export function eligibleSaverIds() {
  return Object.entries(APPS)
    .filter(([, entry]) => entry.kind === 'saver')
    .map(([id]) => id);
}

// Boot helper: load + mount every entry marked `eager: true`. These are
// the apps with windows that need to be present at boot (so render.js
// can populate them, layoutWindows can position them).
export async function mountEagerApps() {
  const work = [];
  for (const [id, entry] of Object.entries(APPS)) {
    if (!entry.eager) continue;
    work.push(loadApp(id).then(mod => {
      if (typeof mod.mount === 'function') return mod.mount();
    }));
  }
  await Promise.all(work);
}

// ── VFS / launcher helpers ────────────────────────────────────────────

// All apps of a given kind, in declared order. Each result is
// `{ id, label, kind, category, icon }`. Used by the VFS listing mounts
// to populate /Apps, /Apps/Games, /System/Toys,
// /System/Savers.
//
// `category` defaults to `kind` but can be overridden per entry to place
// a windowed app in the Games folder (e.g. Cards is kind:'app' for
// launch semantics but category:'game' so it sits in /Apps/Games).
export function appsByKind(kind) {
  const out = [];
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.kind !== kind) continue;
    out.push({
      id, label: entry.label, kind: entry.kind,
      category: entry.category || entry.kind,
      icon: entry.icon,
    });
  }
  return out;
}

// All apps with a given listing-category. The /Apps and
// /Apps/Games mounts use this so entries can opt into the Games
// folder without changing their launch kind.
export function appsByCategory(category) {
  const out = [];
  for (const [id, entry] of Object.entries(APPS)) {
    const cat = entry.category || entry.kind;
    if (cat !== category) continue;
    out.push({
      id, label: entry.label, kind: entry.kind,
      category: cat,
      icon: entry.icon,
    });
  }
  return out;
}

// Canonical VFS .app path for a registry id (e.g. 'notes' →
// '/Apps/Tools/Notes.app'). Mirrors the mapping appEntry in
// vfs/entries.js uses to populate /Apps. Returns null for shells like
// Filer that don't surface under /Apps at all.
const CATEGORY_PATHS = {
  app:         '/Apps/',
  tool:        '/Apps/Tools/',
  game:        '/Apps/Games/',
  internet:    '/Apps/Internet/',
  media:       '/Apps/Media/',
  setting:     '/System/Settings/',
};
export function appPath(id) {
  const entry = APPS[id];
  if (!entry) return null;
  const cat = entry.category || entry.kind;
  const base = CATEGORY_PATHS[cat];
  if (!base) return null;   // 'shell' (Filer/PC), wallpaper, saver — not under /Apps
  return base + entry.label + '.app';
}

// Flat list of every `creates` entry across the registry, paired with
// the owning app id so the create-flow can stamp a creator tag onto
// the new record. Used by the desktop "New" submenu (and Filer's
// folder-empty-area menu, eventually) to populate items dynamically —
// no per-call-site hard-coding of "Folder / Note".
//
// Result shape: [{ appId, label, type, defaultName, defaultRecord,
//                  create? (optional async override), icon? }, ...]
export function creatableFiles() {
  const out = [];
  for (const [appId, app] of Object.entries(APPS)) {
    if (!Array.isArray(app.creates)) continue;
    for (const spec of app.creates) {
      out.push({ appId, icon: app.fileIcon || app.icon || null, ...spec });
    }
  }
  return out;
}

// File glyph for a VFS entry type, derived from the registry:
//   - If the owning app declares `fileIcon`, use it as-is (single
//     standalone glyph). Used when the file's appearance shouldn't
//     reference the launcher icon at all (folders, pages).
//   - Otherwise, compose a generic file-shape with the owning app's
//     launcher `icon` overlaid in the corner — classic Mac "doc with
//     creator badge" look.
//   - Returns a string (single class) or { base, overlay } (composed).
//     Renderers handle both shapes.
//
// Two distinct icons per app:
//   icon      — launcher glyph (Start menu, desktop alias).
//   fileIcon  — explicit file glyph (no composition). Set when the
//               composed look would be redundant or wrong.
export function iconForType(type) {
  if (!type) return null;
  for (const app of Object.values(APPS)) {
    if (!Array.isArray(app.opens) || !app.opens.includes(type)) continue;
    if (app.fileIcon) return app.fileIcon;
    if (app.icon)     return { base: 'px-file-text', overlay: app.icon };
    return null;
  }
  return null;
}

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
//     openUrl(url, p)    — URL-handler hook (paired with `scheme: '...'`).
//                          Called for cold launch AND while already
//                          running; the app shows/focuses its own window.
//                          See js/url-schemes.js for dispatcher + parsing.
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
//   scheme      — string (or array via `schemes`) of URL-scheme names
//                 this app additionally claims (e.g. snake-app claims
//                 'snake' to take the short name from its wallpaper
//                 twin). Every app already implicitly claims its id as
//                 a scheme, so most entries don't need to declare this.
//                 Resolved by js/url-schemes.js → mod.openUrl() if the
//                 app exports one, otherwise the dispatcher just
//                 launches the app.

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
  swap: {
    label: 'Swap',
    kind: 'app',
    category: 'internet',
    icon: 'px-lime',
    module: () => import('./apps/swap/index.js'),
  },
  amp: {
    // Lazy: tray icon + windows are created on first launch. The startClosed
    // window scaffolding in mount() is still used when the user opens it,
    // it just doesn't run at boot anymore.
    label: 'Amp',
    kind: 'app',
    category: 'media',
    icon: 'px-audio-waveform',
    opens: ['music'],
    module: () => import('./apps/amp/index.js'),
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
    icon: 'px-pen-square',
    fileIcon: 'px-file-text',
    opens:   ['doc'],
    creates: [{
      label: 'Document',
      type:  'doc',
      defaultName:   'New Document',
      defaultRecord: { type: 'doc', creator: 'write', body: '<p></p>' },
    }],
    module: () => import('./apps/write/index.js'),
  },
  sheet: {
    label: 'Sheet',
    kind: 'app',
    category: 'work',
    icon: 'px-grid-2x2',
    opens:   ['sheet'],
    creates: [{
      label: 'Sheet',
      type:  'sheet',
      defaultName:   'New Sheet',
      defaultRecord: {
        type: 'sheet',
        creator: 'sheet',
        body: '{"version":1,"cells":{},"cols":{},"rows":{},"images":[]}',
      },
    }],
    module: () => import('./apps/sheet/index.js'),
  },
  mail: {
    label: 'Mail',
    kind: 'app',
    category: 'internet',
    icon: 'px-mail',
    fileIcon: 'px-mail',
    opens:   ['mail'],
    module: () => import('./apps/mail/index.js'),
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
  clock: {
    label: 'Clock',
    kind: 'app',
    category: 'tool',
    icon: 'px-clock',
    module: () => import('./apps/clock/index.js'),
  },
  calendar: {
    label: 'Calendar',
    kind: 'app',
    category: 'tool',
    icon: 'px-calendar-2',
    module: () => import('./apps/calendar/index.js'),
  },
  cards: {
    label: 'Cards',
    kind: 'app',
    category: 'tool',
    icon: 'px-contact',
    opens:   ['card'],
    module: () => import('./apps/cards/index.js'),
  },
  monitor: {
    // Combined Task Manager + Bus Monitor + Registry Editor. Three tabs:
    // Processes (Quit / Kill), Bus (event log + property browser),
    // Registry (localStorage editor).
    label: 'Monitor',
    kind: 'app',
    category: 'tool',
    icon: 'px-list-box',
    module: () => import('./apps/monitor/index.js'),
  },
  glyphs: {
    // Character Map–style browser for every icon in img/icons/ (all
    // four vendored sets + pc/ + dotto). Click a tile to copy the
    // identifier (emoji char for dotto, filename for others).
    label: 'Glyphs',
    kind: 'app',
    category: 'tool',
    icon: 'px-icons',
    module: () => import('./apps/glyphs/index.js'),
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
  // scheme: 'snake' etc. — claim the short URL-scheme name from the
  // kind:'game' wallpaper twin so `snake:` opens the windowed app, not
  // the takeover. See js/url-schemes.js for the precedence rule.
  'snake-app':    { label: 'Snake',    kind: 'app', category: 'game', icon: 'px-spiral',  scheme: 'snake',    module: () => import('./apps/snake/app.js') },
  'arkanoid-app': { label: 'Arkanoid', kind: 'app', category: 'game', icon: 'px-gamepad', scheme: 'arkanoid', module: () => import('./apps/arkanoid/app.js') },
  'chomp-app':    { label: 'Chomp',    kind: 'app', category: 'game', icon: 'px-ghost',   scheme: 'chomp',    module: () => import('./apps/chomp/app.js') },
  'invaders-app': { label: 'Invaders', kind: 'app', category: 'game', icon: 'px-alien',   scheme: 'invaders', module: () => import('./apps/invaders/app.js') },
  'mines-app':    { label: 'Mines',    kind: 'app', category: 'game', icon: 'px-bomb',    scheme: 'mines',    module: () => import('./apps/mines/app.js') },
  'walls-app':    { label: 'Walls',    kind: 'app', category: 'game', icon: 'px-volleyball', scheme: 'walls', module: () => import('./apps/walls/app.js') },
  'tetris-app':   { label: 'Tetris',   kind: 'app', category: 'game', icon: 'px-blocks',  scheme: 'tetris',   module: () => import('./apps/tetris/app.js') },
  'asteroids-app': { label: 'Asteroids', kind: 'app', category: 'game', icon: 'px-asteroid', scheme: 'asteroids', module: () => import('./apps/asteroids/app.js') },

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
    icon: 'px-gun',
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

// ── Process records ──────────────────────────────────────────────────
//
// Every running app gets a ProcessRecord owned by this module. The record
// is the authoritative roster of resources the app holds: windows, tray
// icons, intervals, timeouts, RAFs, listeners, observers, bus subs,
// custom teardowns. Apps acquire resources through the `proc.*` helpers
// returned by getProc(id) so the registry can guarantee clean teardown
// on kill, even if the module's quit() is missing, broken, or no-ops.

import { emit as busEmit, on as busOn } from './bus.js';
import { TOPIC_WINDOW_CLOSED } from './window-actions.js';

export const TOPIC_PROCESSES_CHANGED = 'cb.processes.changed';
export const TOPIC_SERVICES_CHANGED  = 'cb.services.changed';

class ProcessRecord {
  constructor(id, entry) {
    this.id        = id;
    this.entry     = entry;
    this.module    = null;
    this.windows   = new Set();
    this.tray      = new Set();
    this.intervals = new Set();
    this.timeouts  = new Set();
    this.rafIds    = new Set();
    this.listeners = new Set();
    this.observers = new Set();
    this.unsubs    = new Set();
    this.teardowns = new Set();
  }
  hasLiveWindow() {
    for (const w of this.windows) if (!w.dataset.closed) return true;
    return false;
  }
  isAlive() {
    if (this.hasLiveWindow())                          return true;
    if (this.tray.size)                                return true;
    if (this.intervals.size || this.timeouts.size)     return true;
    if (this.rafIds.size   || this.listeners.size)     return true;
    if (this.observers.size || this.unsubs.size)       return true;
    if (this.teardowns.size)                           return true;
    if (VISUAL_KINDS.has(this.entry?.kind) && this.module) {
      try { return !!this.module.isActive?.(); } catch { return false; }
    }
    return false;
  }
}

const processes = new Map();

function ensureRecord(id) {
  let rec = processes.get(id);
  if (!rec) {
    rec = new ProcessRecord(id, APPS[id]);
    processes.set(id, rec);
  }
  return rec;
}

function notifyProcessesChanged() {
  busEmit(TOPIC_PROCESSES_CHANGED);
}

// Per-app handle. Apps stash this at module scope and use it for every
// resource acquisition. Each helper auto-records against the owning
// record so killApp(id) can walk and tear down even when the module's
// own quit() is missing, broken, or no-ops.
export function getProc(id) {
  const rec = ensureRecord(id);
  return {
    id,
    record: rec,

    setInterval(fn, ms) {
      const tid = setInterval(fn, ms);
      rec.intervals.add(tid);
      return tid;
    },
    clearInterval(tid) {
      clearInterval(tid);
      rec.intervals.delete(tid);
    },

    setTimeout(fn, ms) {
      const tid = setTimeout(() => { rec.timeouts.delete(tid); fn(); }, ms);
      rec.timeouts.add(tid);
      return tid;
    },
    clearTimeout(tid) {
      clearTimeout(tid);
      rec.timeouts.delete(tid);
    },

    rAF(fn) {
      const rid = requestAnimationFrame((t) => {
        rec.rafIds.delete(rid);
        fn(t);
      });
      rec.rafIds.add(rid);
      return rid;
    },
    cancelRAF(rid) {
      cancelAnimationFrame(rid);
      rec.rafIds.delete(rid);
    },

    addListener(target, type, handler, opts) {
      target.addEventListener(type, handler, opts);
      const entry = { target, type, handler, opts };
      rec.listeners.add(entry);
      return () => {
        target.removeEventListener(type, handler, opts);
        rec.listeners.delete(entry);
      };
    },

    // Register a pre-constructed observer (MutationObserver, ResizeObserver,
    // IntersectionObserver) so kill() can disconnect it. App still calls
    // observer.observe(target, opts) — wrapping that would hide the
    // target-list, which apps sometimes need.
    observe(observer) {
      rec.observers.add(observer);
      return observer;
    },

    onBus(topic, fn) {
      const unsub = busOn(topic, fn);
      const wrapped = () => { try { unsub(); } catch {} rec.unsubs.delete(wrapped); };
      rec.unsubs.add(wrapped);
      return wrapped;
    },

    registerTeardown(fn) {
      rec.teardowns.add(fn);
      return () => rec.teardowns.delete(fn);
    },
  };
}

// Registry-internal hooks for window + tray auto-registration. Imported
// by app-mount.js and taskbar/tray.js, not by app code.
export function registerWindow(id, winEl) {
  if (!id || !winEl) return;
  ensureRecord(id).windows.add(winEl);
  notifyProcessesChanged();
}
export function unregisterWindow(id, winEl) {
  const rec = processes.get(id);
  if (!rec) return;
  rec.windows.delete(winEl);
  notifyProcessesChanged();
}
export function registerTrayIcon(trayId, trayEl) {
  const ownerId = trayOwnerFor(trayId);
  if (!ownerId || !trayEl) return;
  ensureRecord(ownerId).tray.add(trayEl);
  notifyProcessesChanged();
}
export function unregisterTrayIcon(trayId, trayEl) {
  const ownerId = trayOwnerFor(trayId);
  const rec = ownerId && processes.get(ownerId);
  if (!rec) return;
  rec.tray.delete(trayEl);
  notifyProcessesChanged();
}

function trayOwnerFor(trayId) {
  if (APPS[trayId]) return trayId;
  for (const [appId, entry] of Object.entries(APPS)) {
    if (Array.isArray(entry.trayIds) && entry.trayIds.includes(trayId)) {
      return appId;
    }
  }
  return null;
}

function moduleFor(id) { return processes.get(id)?.module || null; }
function isLoaded(id)  { return !!moduleFor(id); }

async function loadApp(id) {
  const existing = moduleFor(id);
  if (existing) return existing;
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  const mod = await entry.module();
  ensureRecord(id).module = mod;
  notifyProcessesChanged();
  return mod;
}

// ── Quit / Kill ──────────────────────────────────────────────────────

// Cooperative shutdown. Calls mod.quit() (best-effort), then in the
// next microtask checks the record: if the module released everything
// it held, drop the record. Otherwise leave it — the Monitor keeps
// showing the row, the user can retry Quit or escalate to Kill.
export function quitApp(id) {
  const rec = processes.get(id);
  if (!rec) return;
  try { rec.module?.quit?.(); }
  catch (e) { console.error('[registry] quit threw:', id, e); }
  Promise.resolve().then(() => {
    const cur = processes.get(id);
    if (cur && !cur.isAlive()) processes.delete(id);
    notifyProcessesChanged();
  });
}

// Auto-quit hook: after a window cluster closes, check whether the
// owning record has any footprint left. If not, drop the record (and
// give the module one last quit() call). Triggered by the bus signal
// window-actions emits after hideWindowGroup completes.
//
// Apps with module-level state (a cached `mountPromise`, a cached `win`
// ref) MUST export a `quit()` that resets that state — otherwise the
// next launch thinks it's already mounted but finds the DOM gone.
// Apps that don't define `quit()` still get their cb-windows removed
// here as a safety net, so the DOM doesn't leak; the module-state
// staleness is on the app to fix.
export function maybeQuit(id) {
  const rec = processes.get(id);
  if (!rec) return;
  if (rec.isAlive()) return;
  try { rec.module?.quit?.(); }
  catch (e) { console.error('[registry] quit threw:', id, e); }
  // Sweep any cb-windows the module didn't remove itself. hideWindowGroup
  // only marks them data-closed=1; without this they'd persist in the
  // DOM until reload even though the app's "process" is gone.
  for (const w of rec.windows) {
    try { w.remove(); } catch {}
  }
  processes.delete(id);
  notifyProcessesChanged();
}

// Forceful shutdown. Best-effort mod.quit() to give the module a chance
// to flush state, then walk the record and tear down every tracked
// resource ourselves. Drop the record regardless of what the module did.
export function killApp(id) {
  const rec = processes.get(id);
  if (!rec) return;
  try { rec.module?.quit?.(); }
  catch (e) { console.error('[registry] quit (during kill) threw:', id, e); }

  for (const winEl of rec.windows)   { try { winEl.remove();   } catch {} }
  for (const trayEl of rec.tray)     { try { trayEl.remove();  } catch {} }
  for (const tid of rec.intervals)   { try { clearInterval(tid); } catch {} }
  for (const tid of rec.timeouts)    { try { clearTimeout(tid);  } catch {} }
  for (const rid of rec.rafIds)      { try { cancelAnimationFrame(rid); } catch {} }
  for (const l of rec.listeners) {
    try { l.target.removeEventListener(l.type, l.handler, l.opts); } catch {}
  }
  for (const obs of rec.observers)   { try { obs.disconnect(); } catch {} }
  for (const fn of rec.unsubs)       { try { fn(); } catch (e) { console.error('[registry] unsub threw:', id, e); } }
  for (const fn of rec.teardowns)    { try { fn(); } catch (e) { console.error('[registry] teardown threw:', id, e); } }

  if (VISUAL_KINDS.has(rec.entry?.kind)) {
    try { rec.module?.stop?.(); }
    catch (e) { console.error('[registry] stop threw:', id, e); }
  }
  processes.delete(id);
  notifyProcessesChanged();
}

// Cooperative stop for a visual. Visuals have no module-level quit()
// and own no DOM/tray footprint, so the quit/maybeQuit flow doesn't
// fit. Used by launchApp's toggle and the mutual-exclusion sweep when
// another visual takes over the grid canvas. Also clears any resources
// the visual registered through proc.* so an uncooperative stop() can't
// leak.
function unloadVisual(id) {
  const rec = processes.get(id);
  if (!rec) return;
  try { if (rec.module?.isActive?.()) rec.module.stop(); }
  catch (e) { console.error('[registry] stop threw:', id, e); }
  for (const rid of rec.rafIds)    { try { cancelAnimationFrame(rid); } catch {} }
  for (const tid of rec.intervals) { try { clearInterval(tid); } catch {} }
  for (const tid of rec.timeouts)  { try { clearTimeout(tid);  } catch {} }
  for (const l of rec.listeners) {
    try { l.target.removeEventListener(l.type, l.handler, l.opts); } catch {}
  }
  for (const obs of rec.observers) { try { obs.disconnect(); } catch {} }
  for (const fn of rec.unsubs)    { try { fn(); } catch {} }
  for (const fn of rec.teardowns) { try { fn(); } catch {} }
  processes.delete(id);
  notifyProcessesChanged();
}

// Auto-quit on last-window-closed. The bus signal fires after a cluster
// hide completes; defer one tick so data-closed is set on every member
// before maybeQuit re-checks isAlive().
busOn(TOPIC_WINDOW_CLOSED, (win) => {
  const id = win.getAttribute('app');
  if (id) setTimeout(() => maybeQuit(id), 0);
});

// ── Process + service listings ───────────────────────────────────────

// Rows for the Monitor app's Processes tab. Sorted by label.
export function listRunningProcesses() {
  const out = [];
  for (const [id, rec] of processes) {
    if (!rec.isAlive()) continue;
    const entry = rec.entry || {};
    out.push({
      id,
      label: entry.label || id,
      icon: entry.icon || null,
      kind: entry.kind || 'app',
      isVisual: VISUAL_KINDS.has(entry.kind),
      windowCount: [...rec.windows].filter((w) => !w.dataset.closed).length,
      hasTray: rec.tray.size > 0,
    });
  }
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}

// ── Services ─────────────────────────────────────────────────────────
// Background subsystems with no window or tray (e.g. the net-fs lobby).
// The Monitor surfaces them in a distinct section. Each spec is
// { label, isActive(), quit() }. Listeners subscribe to
// TOPIC_SERVICES_CHANGED for live updates without polling.

const services = new Map();

export function registerService(id, spec) {
  if (!id || typeof spec?.isActive !== 'function') return;
  services.set(id, spec);
  notifyServicesChanged();
}

export function listActiveServices() {
  const out = [];
  for (const [id, spec] of services) {
    try {
      if (!spec.isActive()) continue;
    } catch (e) {
      console.warn('[registry] service isActive threw:', id, e);
      continue;
    }
    out.push({ id, label: spec.label || id, quit: spec.quit });
  }
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}

export function notifyServicesChanged() {
  busEmit(TOPIC_SERVICES_CHANGED);
}

// Public alias — file-opener.js shares this cache so opening a file via
// a creator/type lookup uses the same module instance as launching the
// app from the Start menu.
export const loadAppModule = loadApp;

// Focus-or-launch — show the app's window (or activate a visual) and
// never hide/stop it as a side-effect. Used by entrypoints whose
// semantics are "open this app", not "toggle": Start menu, Run dialog,
// Quick Launch, file-opener (double-click), taskbar right-click "Open".
// Tray icons use `toggleAppVisibility` instead (clicking a tray icon
// for an open app should hide it, since the tray entry persists).
export async function openApp(id, ...args) {
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  const mod = await loadApp(id);
  if (entry.kind === 'app') {
    mod.show(...args);
    return;
  }
  if (VISUAL_KINDS.has(entry.kind)) {
    // Already active → no-op (Start-menu "Wallpaper > X" shouldn't
    // turn off the wallpaper).
    if (mod.isActive()) return;
    for (const [otherId, otherEntry] of Object.entries(APPS)) {
      if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
      if (otherId === id) continue;
      if (!isLoaded(otherId)) continue;
      unloadVisual(otherId);
    }
    mod.start(...args);
  }
}

// Toggle visibility: show ↔ hide for app windows; start ↔ stop for
// visuals (with mutual exclusion across game / wallpaper / saver).
// Args forwarded to mod.start() / mod.show(). Use for tray icon
// onClick — launchers (Start menu, Run dialog, file open, Quick
// Launch) must call openApp instead so they never accidentally close
// an already-running app.
export async function toggleAppVisibility(id, ...args) {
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
      if (!isLoaded(otherId)) continue;
      unloadVisual(otherId);
    }
    mod.start(...args);
    return;
  }
}

// Synchronous "is this app active right now" — used by menus to render
// checkmarks. False for any app whose module hasn't loaded yet.
export function isAppActive(id) {
  const mod = moduleFor(id);
  if (!mod) return false;
  const entry = APPS[id];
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
    if (!isLoaded(otherId)) continue;
    unloadVisual(otherId);
  }
  mod.start(...args);
  return mod;
}

// Non-toggling stop. No-op if the app isn't loaded or isn't active.
export function stopApp(id) {
  const entry = APPS[id];
  if (!entry) return;
  if (!isLoaded(id)) return;
  if (VISUAL_KINDS.has(entry.kind)) unloadVisual(id);
}

// id of the currently-active visual (game/wallpaper/saver), or null.
// Used by the screensaver orchestrator to honour the "saver replaces
// wallpaper / game" rule.
export function currentVisualId() {
  for (const [id, entry] of Object.entries(APPS)) {
    if (!VISUAL_KINDS.has(entry.kind)) continue;
    const mod = moduleFor(id);
    if (mod && mod.isActive()) return id;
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
  work:        '/Apps/Work/',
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

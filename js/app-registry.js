// Single source of truth for everything launchable in the app — every
// dock icon, every right-click toy, every wallpaper. Each entry's
// `module` is a thunk returning a dynamic import; modules cache after
// first load so subsequent launches are a synchronous toggle.
//
// Three flavors:
//   windowed  — opens a window (or window group). Toggle show/hide.
//   wallpaper — full-screen overlay. Toggle start/stop, mutually
//               exclusive with other wallpapers.
//
// Optional fields:
//   eager       — true if the module must mount at boot (shells with
//                 dock icons). Most apps stay lazy.
//   dock        — { label, order } if the app should appear in the dock.
//                 Order is integer; lower = leftmost.
//   inMenu      — false to hide from the desktop right-click menu (used
//                 for shells that already have dock icons).

export const APPS = {
  // ── Shell apps (eager, in dock, hidden from right-click menu) ───────
  about: {
    label: 'About',
    kind: 'windowed',
    eager: true,
    dock: { label: 'ABOUT', order: 0 },
    inMenu: false,
    module: () => import('./apps/about/index.js'),
    show:      (m) => m.showAbout(),
    hide:      (m) => m.hideAbout(),
    isVisible: (m) => m.isAboutVisible(),
    mount:     (m) => m.ensureMounted(),
  },
  work: {
    label: 'Work',
    kind: 'windowed',
    eager: true,
    dock: { label: 'WORK', order: 1 },
    inMenu: false,
    module: () => import('./apps/work/index.js'),
    show:      (m) => m.showWork(),
    hide:      (m) => m.hideWork(),
    isVisible: (m) => m.isWorkVisible(),
    mount:     (m) => m.ensureMounted(),
  },
  projects: {
    label: 'Projects',
    kind: 'windowed',
    eager: true,
    dock: { label: 'PROJECTS', order: 2 },
    inMenu: false,
    module: () => import('./apps/projects/index.js'),
    show:      (m) => m.showProjects(),
    hide:      (m) => m.hideProjects(),
    isVisible: (m) => m.isProjectsVisible(),
    mount:     (m) => m.ensureMounted(),
  },
  timeline: {
    label: 'Timeline',
    kind: 'windowed',
    eager: true,
    dock: { label: 'TIMELINE', order: 3 },
    inMenu: false,
    module: () => import('./apps/timeline/index.js'),
    show:      (m) => m.showTimeline(),
    hide:      (m) => m.hideTimeline(),
    isVisible: (m) => m.isTimelineVisible(),
    mount:     (m) => m.ensureMounted(),
  },
  contact: {
    label: 'Contact',
    kind: 'windowed',
    eager: true,
    dock: { label: 'CONTACT', order: 4 },
    inMenu: false,
    module: () => import('./apps/contact/index.js'),
    show:      (m) => m.showContact(),
    hide:      (m) => m.hideContact(),
    isVisible: (m) => m.isContactVisible(),
    mount:     (m) => m.ensureMounted(),
  },

  // ── Lazy windowed apps (right-click menu only) ──────────────────────
  chat: {
    label: 'Buddies',
    kind: 'windowed',
    module: () => import('./apps/chat/index.js'),
    show:      (m) => m.showChat(),
    hide:      (m) => m.hideChat(),
    isVisible: (m) => m.isChatVisible(),
  },
  player: {
    label: 'Player',
    kind: 'windowed',
    module: () => import('./apps/player/index.js'),
    show:      (m) => m.showPlayer(),
    hide:      (m) => m.hidePlayer(),
    isVisible: (m) => m.isPlayerVisible(),
  },
  calculator: {
    label: 'Calculator',
    kind: 'windowed',
    module: () => import('./apps/calculator/index.js'),
    show:      (m) => m.showCalculator(),
    hide:      (m) => m.hideCalculator(),
    isVisible: (m) => m.isCalculatorVisible(),
  },
  notes: {
    label: 'Notes',
    kind: 'windowed',
    module: () => import('./apps/notes/index.js'),
    show:      (m) => m.showNotes(),
    hide:      (m) => m.hideNotes(),
    isVisible: (m) => m.isNotesVisible(),
  },
  cards: {
    label: 'Cards',
    kind: 'windowed',
    module: () => import('./apps/cards/index.js'),
    show:      (m) => m.showCards(),
    hide:      (m) => m.hideCards(),
    isVisible: (m) => m.isCardsVisible(),
  },
  paint: {
    label: 'Paint',
    kind: 'windowed',
    module: () => import('./apps/paint/index.js'),
    show:      (m) => m.showPaint(),
    hide:      (m) => m.hidePaint(),
    isVisible: (m) => m.isPaintVisible(),
  },
  whiteboard: {
    label: 'Whiteboard',
    kind: 'windowed',
    module: () => import('./apps/whiteboard/index.js'),
    show:      (m) => m.showWhiteboard(),
    hide:      (m) => m.hideWhiteboard(),
    isVisible: (m) => m.isWhiteboardVisible(),
  },
  'saver-config': {
    label: 'Saver…',
    kind: 'windowed',
    module: () => import('./apps/saver-config/index.js'),
    show:      (m) => m.showSaverConfig(),
    hide:      (m) => m.hideSaverConfig(),
    isVisible: (m) => m.isSaverConfigVisible(),
  },
  blueprint: {
    label: 'Blueprint',
    kind: 'windowed',
    module: () => import('./apps/blueprint/index.js'),
    show:      (m) => m.showBlueprint(),
    hide:      (m) => m.hideBlueprint(),
    isVisible: (m) => m.isBlueprintVisible(),
  },
  tamagotchi: {
    // Eager because the pet keeps ticking in the background — the window
    // mounts at boot (minimized) so the dock icon exists for attention
    // badges and so `bootTamagotchi()` can resume sim/alerts without
    // needing the user to open the app first.
    label: 'Tamagotchi',
    kind: 'windowed',
    eager: true,
    dock: { label: 'TAMA', order: 5 },
    module: () => import('./apps/tamagotchi/index.js'),
    show:      (m) => m.showTamagotchi(),
    hide:      (m) => m.hideTamagotchi(),
    isVisible: (m) => m.isTamagotchiVisible(),
    mount:     (m) => m.ensureMounted(),
  },

  // ── Wallpapers ───────────────────────────────────────────────────────
  snake: {
    label: 'Snake',
    kind: 'wallpaper',
    module: () => import('./apps/snake/index.js'),
    start: (m, x, y) => m.startSnake(x, y),
    stop:  (m) => m.stopSnake(),
    isActive: (m) => m.isSnakeActive(),
  },
  matrix: {
    label: 'Matrix',
    kind: 'wallpaper',
    module: () => import('./apps/matrix/index.js'),
    start: (m) => m.startMatrix(),
    stop:  (m) => m.stopMatrix(),
    isActive: (m) => m.isMatrixActive(),
  },
  conway: {
    label: 'Conway',
    kind: 'wallpaper',
    module: () => import('./apps/conway/index.js'),
    start: (m) => m.startConway(),
    stop:  (m) => m.stopConway(),
    isActive: (m) => m.isConwayActive(),
  },
  snow: {
    label: 'Snow',
    kind: 'wallpaper',
    module: () => import('./apps/snow/index.js'),
    start: (m) => m.startSnow(),
    stop:  (m) => m.stopSnow(),
    isActive: (m) => m.isSnowActive(),
  },
  sonar: {
    label: 'Sonar',
    kind: 'wallpaper',
    module: () => import('./apps/sonar/index.js'),
    start: (m) => m.startSonar(),
    stop:  (m) => m.stopSonar(),
    isActive: (m) => m.isSonarActive(),
  },
  arkanoid: {
    label: 'Arkanoid',
    kind: 'wallpaper',
    module: () => import('./apps/arkanoid/index.js'),
    start: (m) => m.startArkanoid(),
    stop:  (m) => m.stopArkanoid(),
    isActive: (m) => m.isArkanoidActive(),
  },
  chomp: {
    label: 'Chomp',
    kind: 'wallpaper',
    module: () => import('./apps/chomp/index.js'),
    start: (m) => m.startChomp(),
    stop:  (m) => m.stopChomp(),
    isActive: (m) => m.isChompActive(),
  },
  invaders: {
    label: 'Invaders',
    kind: 'wallpaper',
    module: () => import('./apps/invaders/index.js'),
    start: (m) => m.startInvaders(),
    stop:  (m) => m.stopInvaders(),
    isActive: (m) => m.isInvadersActive(),
  },
  mines: {
    label: 'Mines',
    kind: 'wallpaper',
    module: () => import('./apps/mines/index.js'),
    start: (m) => m.startMines(),
    stop:  (m) => m.stopMines(),
    isActive: (m) => m.isMinesActive(),
  },
  turing: {
    label: 'Turing',
    kind: 'wallpaper',
    module: () => import('./apps/turing/index.js'),
    start: (m) => m.startTuring(),
    stop:  (m) => m.stopTuring(),
    isActive: (m) => m.isTuringActive(),
  },
  mandelbrot: {
    label: 'Mandelbrot',
    kind: 'wallpaper',
    module: () => import('./apps/mandelbrot/index.js'),
    start: (m) => m.startMandelbrot(),
    stop:  (m) => m.stopMandelbrot(),
    isActive: (m) => m.isMandelbrotActive(),
  },

  // ── Saver-only visuals ───────────────────────────────────────────────
  // kind: 'saver' is hidden from the desktop right-click menu (the menu
  // only iterates 'windowed' and 'wallpaper' kinds). These show up only
  // inside the Saver config window.
  'bouncing-logo': {
    label: 'Bouncing Logo',
    kind: 'saver',
    module: () => import('./apps/bouncing-logo/index.js'),
    start: (m) => m.startBouncingLogo(),
    stop:  (m) => m.stopBouncingLogo(),
    isActive: (m) => m.isBouncingLogoActive(),
  },
  starfield: {
    label: 'Starfield',
    kind: 'saver',
    module: () => import('./apps/starfield/index.js'),
    start: (m) => m.startStarfield(),
    stop:  (m) => m.stopStarfield(),
    isActive: (m) => m.isStarfieldActive(),
  },
  pipes: {
    label: 'Pipes',
    kind: 'saver',
    module: () => import('./apps/pipes/index.js'),
    start: (m) => m.startPipes(),
    stop:  (m) => m.stopPipes(),
    isActive: (m) => m.isPipesActive(),
  },
  'flying-toasters': {
    label: 'Flying Toasters',
    kind: 'saver',
    module: () => import('./apps/flying-toasters/index.js'),
    start: (m) => m.startFlyingToasters(),
    stop:  (m) => m.stopFlyingToasters(),
    isActive: (m) => m.isFlyingToastersActive(),
  },
};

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

// Toggle launch: show ↔ hide for windowed apps; start ↔ stop for
// wallpapers (with mutual exclusion). Args are forwarded to start() so
// e.g. snake can take the click coords.
export async function launchApp(id, ...args) {
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  const mod = await loadApp(id);
  if (entry.kind === 'windowed') {
    if (entry.isVisible(mod)) entry.hide(mod);
    else entry.show(mod);
    return;
  }
  if (entry.kind === 'wallpaper' || entry.kind === 'saver') {
    if (entry.isActive(mod)) { entry.stop(mod); return; }
    // Mutual exclusion across wallpapers AND savers (only one visual
    // at a time). Only check apps we've already loaded — unloaded ones
    // can't be active.
    for (const [otherId, otherEntry] of Object.entries(APPS)) {
      if (otherEntry.kind !== 'wallpaper' && otherEntry.kind !== 'saver') continue;
      if (otherId === id) continue;
      if (!loaded.has(otherId)) continue;
      const otherMod = loaded.get(otherId);
      if (otherEntry.isActive(otherMod)) otherEntry.stop(otherMod);
    }
    entry.start(mod, ...args);
    return;
  }
}

// Synchronous "is this app active right now" — used by the desktop menu
// to render checkmarks. False for any app whose module hasn't loaded yet.
export function isAppActive(id) {
  if (!loaded.has(id)) return false;
  const entry = APPS[id];
  const mod = loaded.get(id);
  if (entry.kind === 'windowed')  return entry.isVisible(mod);
  if (entry.kind === 'wallpaper' || entry.kind === 'saver') return entry.isActive(mod);
  return false;
}

// Non-toggling start. Stops any currently-running visual of either kind
// (mutual exclusion) before starting the requested one. Idempotent: if
// the target is already running, this is a no-op.
export async function startApp(id, ...args) {
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  if (entry.kind !== 'wallpaper' && entry.kind !== 'saver') {
    throw new Error('startApp only valid for wallpaper/saver: ' + id);
  }
  const mod = await loadApp(id);
  if (entry.isActive(mod)) return mod;
  for (const [otherId, otherEntry] of Object.entries(APPS)) {
    if (otherEntry.kind !== 'wallpaper' && otherEntry.kind !== 'saver') continue;
    if (otherId === id) continue;
    if (!loaded.has(otherId)) continue;
    const otherMod = loaded.get(otherId);
    if (otherEntry.isActive(otherMod)) otherEntry.stop(otherMod);
  }
  entry.start(mod, ...args);
  return mod;
}

// Non-toggling stop. No-op if the app isn't loaded or isn't active.
export function stopApp(id) {
  const entry = APPS[id];
  if (!entry) return;
  if (!loaded.has(id)) return;
  const mod = loaded.get(id);
  if (entry.kind === 'wallpaper' || entry.kind === 'saver') {
    if (entry.isActive(mod)) entry.stop(mod);
  }
}

// id of the currently-active wallpaper OR saver, or null. Used by the
// screensaver orchestrator to honour the "saver replaces wallpaper" rule.
export function currentVisualId() {
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.kind !== 'wallpaper' && entry.kind !== 'saver') continue;
    if (!loaded.has(id)) continue;
    if (entry.isActive(loaded.get(id))) return id;
  }
  return null;
}

// All ids eligible for the screensaver pool. Savers are a fully
// distinct category from desktop toys/wallpapers — only `kind: 'saver'`
// entries are pickable. Toys (interactive games + ambient wallpapers
// both) stay out of the saver pool entirely. The mutual exclusion in
// startApp/launchApp/currentVisualId still spans both kinds because
// they share the grid canvas and can't coexist visually.
export function eligibleSaverIds() {
  return Object.entries(APPS)
    .filter(([, entry]) => entry.kind === 'saver')
    .map(([id]) => id);
}

// Boot helper: load + mount every entry marked `eager: true`. These are
// the shells that own dock icons and need their windows present at boot
// (so render.js can populate them, layoutWindows can position them).
export async function mountEagerApps() {
  const work = [];
  for (const [id, entry] of Object.entries(APPS)) {
    if (!entry.eager) continue;
    work.push(loadApp(id).then(mod => {
      if (typeof entry.mount === 'function') return entry.mount(mod);
    }));
  }
  await Promise.all(work);
}

// Dock helper: return the registry entries that want a dock icon, in
// declared order. Each result has the title (for cb-window lookup), the
// label (rendered in the icon), and a canonical dockId.
export function dockEntries() {
  const out = [];
  for (const [id, entry] of Object.entries(APPS)) {
    if (!entry.dock) continue;
    out.push({
      id,
      title: entry.label,             // matches cb-window[title="..."]
      label: entry.dock.label,        // shown on the dock icon
      order: entry.dock.order ?? 0,
      dockId: 'dock-' + id,
    });
  }
  out.sort((a, b) => a.order - b.order);
  return out;
}

// Right-click menu helper: registry entries minus shells (they're in the
// dock; hiding them from the menu avoids redundancy).
export function menuEntries() {
  return Object.entries(APPS)
    .filter(([, e]) => e.inMenu !== false)
    .map(([id, e]) => ({ id, label: e.label, kind: e.kind }));
}

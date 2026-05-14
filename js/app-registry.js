// Single source of truth for everything that can be launched from the
// desktop right-click menu. Each entry's `module` is a thunk returning a
// dynamic import — the module is only fetched + parsed the first time the
// app is launched. Modules are cached after first load, so subsequent
// launches are a synchronous toggle.
//
// Two kinds:
//   windowed  — opens a window (or window group). Toggles show/hide.
//   wallpaper — full-screen overlay. Toggles start/stop, mutually
//               exclusive with other wallpapers.
//
// The shell apps (About / Contact / Work / Projects / Timeline) live in
// the dock and are eager-mounted at boot — they're not in this registry.

export const APPS = {
  // ── Windowed apps ────────────────────────────────────────────────────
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
  if (entry.kind === 'wallpaper') {
    if (entry.isActive(mod)) { entry.stop(mod); return; }
    // Mutual exclusion: stop any other active wallpaper. Only check
    // wallpapers we've already loaded — unloaded ones can't be active.
    for (const [otherId, otherEntry] of Object.entries(APPS)) {
      if (otherEntry.kind !== 'wallpaper' || otherId === id) continue;
      if (!loaded.has(otherId)) continue;
      const otherMod = loaded.get(otherId);
      if (otherEntry.isActive(otherMod)) otherEntry.stop(otherMod);
    }
    entry.start(mod, ...args);
  }
}

// Synchronous "is this app active right now" — used by the desktop menu
// to render checkmarks. False for any app whose module hasn't loaded yet.
export function isAppActive(id) {
  if (!loaded.has(id)) return false;
  const entry = APPS[id];
  const mod = loaded.get(id);
  if (entry.kind === 'windowed')  return entry.isVisible(mod);
  if (entry.kind === 'wallpaper') return entry.isActive(mod);
  return false;
}

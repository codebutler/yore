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
// Optional fields:
//   icon        — Pixelarticon class hint (e.g. 'px-user'). Falls back to
//                 a generic mini-window glyph in the renderer.
//   eager       — true if the module must mount at boot (apps with windows
//                 that need to exist before user input — currently the
//                 portfolio shells + Tamagotchi).

export const APPS = {
  // ── Portfolio shell apps (eager — windows exist at boot) ────────────
  work: {
    label: 'Work',
    kind: 'app',
    icon: 'px-briefcase',
    eager: true,
    module: () => import('./apps/work/index.js'),
    show:      (m) => m.showWork(),
    hide:      (m) => m.hideWork(),
    isVisible: (m) => m.isWorkVisible(),
    mount:     (m) => m.ensureMounted(),
    // Start-menu submenu: companies (current + archive), each opens the
    // Work window. The renderer treats subItems as a flyout.
    async subItems() {
      const { workCurrent, workArchive } = await import('./data/work.js');
      const open = () => launchApp('work');
      return [...workCurrent, ...workArchive].map((w) => ({
        label: w.label, icon: 'px-briefcase', onClick: open,
      }));
    },
  },
  projects: {
    label: 'Projects',
    kind: 'app',
    icon: 'px-folder',
    eager: true,
    module: () => import('./apps/projects/index.js'),
    show:      (m) => m.showProjects(),
    hide:      (m) => m.hideProjects(),
    isVisible: (m) => m.isProjectsVisible(),
    mount:     (m) => m.ensureMounted(),
    async subItems() {
      const { projectsCurrent, projectsArchive } = await import('./data/projects.js');
      const open = () => launchApp('projects');
      return [...projectsCurrent, ...projectsArchive].map((p) => ({
        label: p.label, icon: 'px-folder', onClick: open,
      }));
    },
  },
  contact: {
    label: 'Contact',
    kind: 'app',
    icon: 'px-mail',
    eager: true,
    module: () => import('./apps/contact/index.js'),
    show:      (m) => m.showContact(),
    hide:      (m) => m.hideContact(),
    isVisible: (m) => m.isContactVisible(),
    mount:     (m) => m.ensureMounted(),
    // External-link shortcuts. Click opens the URL in a new tab.
    async subItems() {
      const { contactItems } = await import('./data/contact.js');
      const iconMap = {
        github: 'px-github',
        linkedin: 'px-linkedin',
        email: 'px-mail',
        twitter: 'px-twitter',
      };
      return contactItems.map((c) => ({
        label: c.label,
        icon: iconMap[c.icon] || 'px-mail',
        onClick: () => { if (c.href) window.open(c.href, '_blank', 'noopener'); },
      }));
    },
  },

  // ── Lazy app windows ────────────────────────────────────────────────
  browser: {
    label: 'Browser',
    kind: 'app',
    icon: 'px-globe',
    module: () => import('./apps/browser/index.js'),
    show:      (m) => m.showBrowser(),
    hide:      (m) => m.hideBrowser(),
    isVisible: (m) => m.isBrowserVisible(),
  },
  chat: {
    label: 'Buddies',
    kind: 'app',
    icon: 'px-message',
    module: () => import('./apps/chat/index.js'),
    show:      (m) => m.showChat(),
    hide:      (m) => m.hideChat(),
    isVisible: (m) => m.isChatVisible(),
  },
  player: {
    label: 'Player',
    kind: 'app',
    icon: 'px-music',
    module: () => import('./apps/player/index.js'),
    show:      (m) => m.showPlayer(),
    hide:      (m) => m.hidePlayer(),
    isVisible: (m) => m.isPlayerVisible(),
  },
  calculator: {
    label: 'Calculator',
    kind: 'app',
    icon: 'px-calculator',
    module: () => import('./apps/calculator/index.js'),
    show:      (m) => m.showCalculator(),
    hide:      (m) => m.hideCalculator(),
    isVisible: (m) => m.isCalculatorVisible(),
  },
  notes: {
    label: 'Notes',
    kind: 'app',
    icon: 'px-note',
    module: () => import('./apps/notes/index.js'),
    show:      (m) => m.showNotes(),
    hide:      (m) => m.hideNotes(),
    isVisible: (m) => m.isNotesVisible(),
  },
  cards: {
    label: 'Cards',
    kind: 'app',          // launch semantics: windowed
    category: 'game',     // listing placement: /Applications/Games
    icon: 'px-trophy',
    module: () => import('./apps/cards/index.js'),
    show:      (m) => m.showCards(),
    hide:      (m) => m.hideCards(),
    isVisible: (m) => m.isCardsVisible(),
  },
  paint: {
    label: 'Paint',
    kind: 'app',
    icon: 'px-image',
    module: () => import('./apps/paint/index.js'),
    show:      (m) => m.showPaint(),
    hide:      (m) => m.hidePaint(),
    isVisible: (m) => m.isPaintVisible(),
  },
  'saver-config': {
    label: 'Saver…',
    kind: 'app',
    icon: 'px-settings-cog',
    module: () => import('./apps/saver-config/index.js'),
    show:      (m) => m.showSaverConfig(),
    hide:      (m) => m.hideSaverConfig(),
    isVisible: (m) => m.isSaverConfigVisible(),
  },
  blueprint: {
    label: 'Blueprint',
    kind: 'app',
    icon: 'px-square',
    module: () => import('./apps/blueprint/index.js'),
    show:      (m) => m.showBlueprint(),
    hide:      (m) => m.hideBlueprint(),
    isVisible: (m) => m.isBlueprintVisible(),
  },
  finder: {
    label: 'Finder',
    kind: 'app',
    icon: 'px-folder',
    module: () => import('./apps/finder/index.js'),
    show:      (m) => m.showFinder(),
    hide:      (m) => m.hideFinder(),
    isVisible: (m) => m.isFinderVisible(),
  },
  tamagotchi: {
    // Eager because the pet keeps ticking in the background — the
    // window mounts at boot (minimized) so the tray icon registers and
    // the sim/alerts can run without the user opening the app first.
    label: 'Tamagotchi',
    kind: 'app',
    icon: 'px-bug',
    eager: true,
    module: () => import('./apps/tamagotchi/index.js'),
    show:      (m) => m.showTamagotchi(),
    hide:      (m) => m.hideTamagotchi(),
    isVisible: (m) => m.isTamagotchiVisible(),
    mount:     (m) => m.ensureMounted(),
  },

  // ── Games-as-wallpapers (interactive full-screen takeover). These
  //     live under /System/Wallpapers + the desktop wallpaper picker
  //     because they're full-screen visuals — same launch semantics
  //     as ambient wallpapers (start/stop, mutually exclusive). Cards
  //     is the only "real" game (windowed) and stays under /Games.
  snake: {
    label: 'Snake',
    kind: 'game',
    category: 'wallpaper',
    icon: 'px-gamepad',
    module: () => import('./apps/snake/index.js'),
    start: (m, x, y) => m.startSnake(x, y),
    stop:  (m) => m.stopSnake(),
    isActive: (m) => m.isSnakeActive(),
  },
  arkanoid: {
    label: 'Arkanoid',
    kind: 'game',
    category: 'wallpaper',
    icon: 'px-gamepad',
    module: () => import('./apps/arkanoid/index.js'),
    start: (m) => m.startArkanoid(),
    stop:  (m) => m.stopArkanoid(),
    isActive: (m) => m.isArkanoidActive(),
  },
  chomp: {
    label: 'Chomp',
    kind: 'game',
    category: 'wallpaper',
    icon: 'px-gamepad',
    module: () => import('./apps/chomp/index.js'),
    start: (m) => m.startChomp(),
    stop:  (m) => m.stopChomp(),
    isActive: (m) => m.isChompActive(),
  },
  invaders: {
    label: 'Invaders',
    kind: 'game',
    category: 'wallpaper',
    icon: 'px-target',
    module: () => import('./apps/invaders/index.js'),
    start: (m) => m.startInvaders(),
    stop:  (m) => m.stopInvaders(),
    isActive: (m) => m.isInvadersActive(),
  },
  mines: {
    label: 'Mines',
    kind: 'game',
    category: 'wallpaper',
    icon: 'px-bomb',
    module: () => import('./apps/mines/index.js'),
    start: (m) => m.startMines(),
    stop:  (m) => m.stopMines(),
    isActive: (m) => m.isMinesActive(),
  },
  turing: {
    label: 'Turing',
    kind: 'game',
    category: 'wallpaper',
    icon: 'px-square',
    module: () => import('./apps/turing/index.js'),
    start: (m) => m.startTuring(),
    stop:  (m) => m.stopTuring(),
    isActive: (m) => m.isTuringActive(),
  },
  walls: {
    label: 'Walls',
    kind: 'game',
    category: 'wallpaper',
    icon: 'px-shield',
    module: () => import('./apps/walls/index.js'),
    start: (m) => m.startWalls(),
    stop:  (m) => m.stopWalls(),
    isActive: (m) => m.isWallsActive(),
  },

  // ── Wallpapers (ambient full-screen visual) ──────────────────────────
  matrix: {
    label: 'Matrix',
    kind: 'wallpaper',
    icon: 'px-square',
    module: () => import('./apps/matrix/index.js'),
    start: (m) => m.startMatrix(),
    stop:  (m) => m.stopMatrix(),
    isActive: (m) => m.isMatrixActive(),
  },
  conway: {
    label: 'Conway',
    kind: 'wallpaper',
    icon: 'px-square',
    module: () => import('./apps/conway/index.js'),
    start: (m) => m.startConway(),
    stop:  (m) => m.stopConway(),
    isActive: (m) => m.isConwayActive(),
  },
  snow: {
    label: 'Snow',
    kind: 'wallpaper',
    icon: 'px-cloud',
    module: () => import('./apps/snow/index.js'),
    start: (m) => m.startSnow(),
    stop:  (m) => m.stopSnow(),
    isActive: (m) => m.isSnowActive(),
  },
  sonar: {
    label: 'Sonar',
    kind: 'wallpaper',
    icon: 'px-radio',
    module: () => import('./apps/sonar/index.js'),
    start: (m) => m.startSonar(),
    stop:  (m) => m.stopSonar(),
    isActive: (m) => m.isSonarActive(),
  },
  mandelbrot: {
    label: 'Mandelbrot',
    kind: 'wallpaper',
    icon: 'px-image',
    module: () => import('./apps/mandelbrot/index.js'),
    start: (m) => m.startMandelbrot(),
    stop:  (m) => m.stopMandelbrot(),
    isActive: (m) => m.isMandelbrotActive(),
  },

  // ── Savers (screensaver pool) ────────────────────────────────────────
  'bouncing-logo': {
    label: 'Bouncing Logo',
    kind: 'saver',
    icon: 'px-square',
    module: () => import('./apps/bouncing-logo/index.js'),
    start: (m) => m.startBouncingLogo(),
    stop:  (m) => m.stopBouncingLogo(),
    isActive: (m) => m.isBouncingLogoActive(),
  },
  starfield: {
    label: 'Starfield',
    kind: 'saver',
    icon: 'px-square',
    module: () => import('./apps/starfield/index.js'),
    start: (m) => m.startStarfield(),
    stop:  (m) => m.stopStarfield(),
    isActive: (m) => m.isStarfieldActive(),
  },
  pipes: {
    label: 'Pipes',
    kind: 'saver',
    icon: 'px-square',
    module: () => import('./apps/pipes/index.js'),
    start: (m) => m.startPipes(),
    stop:  (m) => m.stopPipes(),
    isActive: (m) => m.isPipesActive(),
  },
  'flying-toasters': {
    label: 'Flying Toasters',
    kind: 'saver',
    icon: 'px-square',
    module: () => import('./apps/flying-toasters/index.js'),
    start: (m) => m.startFlyingToasters(),
    stop:  (m) => m.stopFlyingToasters(),
    isActive: (m) => m.isFlyingToastersActive(),
  },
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

// Toggle launch: show ↔ hide for app windows; start ↔ stop for visuals
// (with mutual exclusion across game / wallpaper / saver). Args are
// forwarded to start() / show() so e.g. snake can take the click coords.
export async function launchApp(id, ...args) {
  const entry = APPS[id];
  if (!entry) throw new Error('Unknown app: ' + id);
  const mod = await loadApp(id);
  if (entry.kind === 'app') {
    if (entry.isVisible(mod)) entry.hide(mod);
    else entry.show(mod, ...args);
    return;
  }
  if (VISUAL_KINDS.has(entry.kind)) {
    if (entry.isActive(mod)) { entry.stop(mod); return; }
    // Mutual exclusion: stop any visual that's already loaded + active.
    // Only check apps we've already loaded — unloaded ones can't be active.
    for (const [otherId, otherEntry] of Object.entries(APPS)) {
      if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
      if (otherId === id) continue;
      if (!loaded.has(otherId)) continue;
      const otherMod = loaded.get(otherId);
      if (otherEntry.isActive(otherMod)) otherEntry.stop(otherMod);
    }
    entry.start(mod, ...args);
    return;
  }
}

// Synchronous "is this app active right now" — used by menus to render
// checkmarks. False for any app whose module hasn't loaded yet.
export function isAppActive(id) {
  if (!loaded.has(id)) return false;
  const entry = APPS[id];
  const mod = loaded.get(id);
  if (entry.kind === 'app')         return entry.isVisible(mod);
  if (VISUAL_KINDS.has(entry.kind)) return entry.isActive(mod);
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
  if (entry.isActive(mod)) return mod;
  for (const [otherId, otherEntry] of Object.entries(APPS)) {
    if (!VISUAL_KINDS.has(otherEntry.kind)) continue;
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
  if (VISUAL_KINDS.has(entry.kind)) {
    if (entry.isActive(mod)) entry.stop(mod);
  }
}

// id of the currently-active visual (game/wallpaper/saver), or null.
// Used by the screensaver orchestrator to honour the "saver replaces
// wallpaper / game" rule.
export function currentVisualId() {
  for (const [id, entry] of Object.entries(APPS)) {
    if (!VISUAL_KINDS.has(entry.kind)) continue;
    if (!loaded.has(id)) continue;
    if (entry.isActive(loaded.get(id))) return id;
  }
  return null;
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
      if (typeof entry.mount === 'function') return entry.mount(mod);
    }));
  }
  await Promise.all(work);
}

// ── VFS / launcher helpers ────────────────────────────────────────────

// All apps of a given kind, in declared order. Each result is
// `{ id, label, kind, category, icon }`. Used by the VFS listing mounts
// to populate /Applications, /Applications/Games, /System/Wallpapers,
// /System/Savers.
//
// `category` defaults to `kind` but can be overridden per entry to place
// a windowed app in the Games folder (e.g. Cards is kind:'app' for
// launch semantics but category:'game' so it sits in /Applications/Games).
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

// All apps with a given listing-category. The /Applications and
// /Applications/Games mounts use this so entries can opt into the Games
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

// Icon class hint for a registry id, or null if absent. Renderers
// (desktop, taskbar, start menu, finder) fall back to a generic
// mini-window glyph when this returns null.
export function iconFor(id) {
  return APPS[id]?.icon ?? null;
}


// First-boot "what does a fresh install look like" policy. Owns the
// default desktop layout and Quick Launch pins — system-wide curation,
// not the responsibility of any single app. App-owned content (e.g.
// the Notes scratch welcome) lives in that app's own module.
//
// Each section is gated by its own localStorage version key. Bumping
// the version re-seeds on next boot: the existing folder is wiped, the
// new defaults are written. Within a stable version, user changes
// survive (a deliberately emptied desktop stays empty).

import { list, remove, mkAlias } from './vfs/index.js';

// Bump when the default desktop layout changes shape (icons added,
// removed, repositioned).
const DESKTOP_SEED_VERSION = 18;
const DESKTOP_SEED_VERSION_KEY = 'cb.desktop-seed-version';
const QUICKLAUNCH_SEED_VERSION = 7;
const QUICKLAUNCH_SEED_VERSION_KEY = 'cb.quicklaunch-seed-version';

// Left-edge column on the desktop: y stack PC (built-in, y=40),
// Network (built-in, y=120), Home (y=200), Player (y=280), Buddies
// (y=360), Trash (built-in, anchored bottom). PC and Trash are NOT
// seeded — the desktop renderer stamps them as built-in DOM-only icons.
// Explicit `icon` on each seed alias so they don't inherit from the
// resolved target (fragile: Home resolves to a folder root with no
// icon; an app's category may move under /Apps).
const DESKTOP_ALIASES = [
  { name: 'Home',    target: '/Home',                      icon: 'px-home',     x: 40, y: 200 },
  { name: 'Player',  target: '/Apps/Media/Player.app',     icon: 'px-music-hn', x: 40, y: 280 },
  { name: 'Buddies', target: '/Apps/Internet/Buddies.app', icon: 'px-users',    x: 40, y: 360 },
];

// Win98-style strip at the taskbar's bottom-left. Pins are regular
// aliases; js/taskbar/quick-launch.js sorts by `ordinal`.
const QUICKLAUNCH_PINS = [
  { name: 'Browser', target: '/Apps/Internet/Browser.app', icon: 'px-globe',      ordinal: 100 },
  { name: 'Notes',   target: '/Apps/Tools/Notes.app',      icon: 'px-note',       ordinal: 200 },
  { name: 'Calc',    target: '/Apps/Tools/Calc.app',       icon: 'px-calculator', ordinal: 300 },
];

async function reseedFolder(folder, seeds, decorate) {
  const existing = await list(folder);
  for (const e of existing) {
    try { await remove(e.path); } catch { /* keep going */ }
  }
  for (const s of seeds) {
    await mkAlias(folder + '/' + s.name, s.target, decorate(s));
  }
}

async function seedDesktop() {
  const stored = parseInt(localStorage.getItem(DESKTOP_SEED_VERSION_KEY) || '0', 10);
  // Version match → user owns the desktop, even if they've emptied it.
  // Re-seeding when the desktop is empty would resurrect icons the
  // user deliberately moved to the trash.
  if (stored === DESKTOP_SEED_VERSION) return;
  await reseedFolder('/Home/Desktop', DESKTOP_ALIASES, s => ({ x: s.x, y: s.y, icon: s.icon }));
  try { localStorage.setItem(DESKTOP_SEED_VERSION_KEY, String(DESKTOP_SEED_VERSION)); }
  catch { /* private mode — re-seed harmlessly each load */ }
}

async function seedQuickLaunch() {
  const stored = parseInt(localStorage.getItem(QUICKLAUNCH_SEED_VERSION_KEY) || '0', 10);
  if (stored === QUICKLAUNCH_SEED_VERSION) return;
  await reseedFolder('/Home/Quick Launch', QUICKLAUNCH_PINS, p => ({ ordinal: p.ordinal, icon: p.icon }));
  try { localStorage.setItem(QUICKLAUNCH_SEED_VERSION_KEY, String(QUICKLAUNCH_SEED_VERSION)); }
  catch { /* private mode */ }
}

// Run after initVFS() so the target folders exist. Idempotent and
// version-gated — safe to call on every boot.
export async function seedSystemDefaults() {
  await seedDesktop();
  await seedQuickLaunch();
}

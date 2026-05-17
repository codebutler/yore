// Bootstrap: imports trigger module side effects (canvas-grid attaches its
// own listeners + starts its RAF loop; component modules self-register their
// custom-element classes). Remaining setup runs here in dependency order.

// Global crash screen — registers window 'error' + 'unhandledrejection'
// handlers. Loaded first so it covers faults thrown during the rest of
// the bootstrap sequence.
import './bsod.js';

// Mobile gate. Sets html.mobile from (pointer: coarse) on import — must
// run before any consumer reads the class. long-press.js is gated by it.
import './mobile.js';
import './long-press.js';

// Meta-tracker must register its window-capture key listeners BEFORE
// the keyboard broker (which can stopImmediatePropagation chord keys).
// Module-load order = listener-registration order on the same node.
import './meta-tracker.js';
import './canvas-grid.js';
import './keyboard.js';
import './components/cb-window.js';
import './components/cb-toolbar.js';
import './components/cb-taskbar.js';
import './components/cb-start-menu.js';
import './components/cb-desktop.js';
import { initWindows } from './windows.js';
import { initTaskbar } from './taskbar/index.js';
import { initDesktop } from './desktop/index.js';
import { initBackendMenu } from './apps/player/menu.js';
import { initDesktopContextMenu } from './desktop/context-menu.js';
import { initWindowShortcuts } from './window-shortcuts.js';
import { mountEagerApps } from './app-registry.js';
import { initScreensaver } from './screensaver-orchestrator.js';
import { initNetwork } from './network/index.js';
import { init as initVFS } from './vfs/index.js';
import { seedSystemDefaults } from './system-defaults.js';
import { finishBootstrap as finishTrayBootstrap } from './taskbar/tray.js';
// Open the VFS first. Subsequent modules (taskbar, desktop, filer)
// all assume the VFS is open. Then seed the first-boot defaults
// (desktop icons + Quick Launch pins) — app-owned content (e.g. the
// Notes scratch welcome body) is seeded lazily by the owning app.
await initVFS();
await seedSystemDefaults();

// Taskbar must mount before eager apps so Egg can register its tray
// icon during boot.
initTaskbar();

// Network service: registers its own (always-present) tray icon so the
// dial-up status is visible from boot. Must run after initTaskbar() so
// the tray container exists.
initNetwork();

// Tray icons are now registered by each app the first time it boots
// (Player on first show, Buddies on first show, Egg eagerly). The
// tray icon IS the "this app is running" indicator — no pre-registering
// from the system.

// Mount the eager shells (Contact / Work / Projects / Egg) — their
// windows need to exist at boot. Everything else (Browser, Player,
// Calculator, Notes, all wallpapers/games) is lazy-loaded on first launch
// from the registry.
await mountEagerApps();

// Now that every eager app has had a chance to register its tray icon,
// drop the bootstrapping flag so the next add/remove animates. Doing
// this before the await above was racing the async eager mounts —
// late registrations slid in.
finishTrayBootstrap();

// Auto-set window title from inner card-title text for any grid-highlight
// element that doesn't already have one. Used by the canvas-grid hover label.
document.querySelectorAll('.grid-highlight').forEach(elem => {
  const el = /** @type {HTMLElement} */ (elem);
  if (!el.title) {
    const t = el.querySelector('.card-title');
    if (t) el.title = t.textContent;
  }
});

// Fade-in: hide content until fonts are ready, then stagger:
// watermark → windows
document.fonts.ready.then(() => {
  document.getElementById('content').classList.add('fonts-loaded');
  setTimeout(() => {
    document.querySelectorAll('cb-window.fade-in').forEach(el => el.classList.add('visible'));
  }, 500);
});

// Theme changes mid-session would invalidate already-cloned <img> sources for
// the mono blueprint filter, so the simplest fix is a reload.
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  location.reload();
});

initWindows();
initDesktop();
initBackendMenu();
initDesktopContextMenu();
initWindowShortcuts();
initScreensaver();

// Wrap each file-tile icon with stacked duplicates (mono + lit overlays).
// Must run after the music grid is populated so newly-inserted tiles are
// covered as well.
document.querySelectorAll('.file-tile-img').forEach(img => {
  if (img.parentElement.classList.contains('file-tile-img-wrap')) return;
  const wrap = document.createElement('div');
  wrap.className = 'file-tile-img-wrap';
  img.parentNode.insertBefore(wrap, img);
  const mono = /** @type {HTMLElement} */ (img.cloneNode(true));
  mono.classList.add('file-tile-img-mono');
  wrap.appendChild(mono);
  wrap.appendChild(img);
  const lit = /** @type {HTMLElement} */ (img.cloneNode(true));
  lit.classList.add('file-tile-img-lit');
  wrap.appendChild(lit);
});

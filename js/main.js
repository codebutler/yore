// Bootstrap: imports trigger module side effects (canvas-grid attaches its
// own listeners + starts its RAF loop; component modules self-register their
// custom-element classes). Remaining setup runs here in dependency order.

// Meta-tracker must register its window-capture key listeners BEFORE
// the keyboard broker (which can stopImmediatePropagation chord keys).
// Module-load order = listener-registration order on the same node.
import './meta-tracker.js';
import './canvas-grid.js';
import './keyboard.js';
import './components/cb-window.js';
import './components/cb-taskbar.js';
import './components/cb-start-menu.js';
import './components/cb-desktop.js';
import { renderAll } from './render.js';
import { initWindows } from './windows.js';
import { initTaskbar } from './taskbar/index.js';
import { initDesktop } from './desktop/index.js';
// Side-effect imports: wire the cb-open-folder / cb-open-doc document
// events so desktop double-clicks open Finder / Notes without waiting
// for the lazy registry load on first use.
import './apps/finder/index.js';
import './apps/notes/index.js';
import './apps/browser/index.js';
import { initBackendMenu } from './apps/player/menu.js';
import { initDesktopContextMenu } from './desktop/context-menu.js';
import { initWindowShortcuts } from './window-shortcuts.js';
import { initScramble } from './apps/scramble/index.js';
import { mountEagerApps } from './app-registry.js';
import { initScreensaver } from './screensaver-orchestrator.js';
import { init as initVFS } from './vfs/index.js';
import { add as addTray } from './taskbar/tray.js';
import { launchApp } from './app-registry.js';

// Open the VFS first. Seeds /User/Desktop on first boot. Subsequent
// modules (taskbar, desktop, finder) all assume the VFS is open.
await initVFS();

// Taskbar must mount before eager apps so Tamagotchi.initTamagotchi can
// register its tray icon during boot.
initTaskbar();

// Pre-register tray icons for the lazy apps that should always be one
// click away (Player, Buddies). Click lazy-loads + launches the app.
// Tamagotchi adds its own tray icon during initTamagotchi (eager).
addTray({ id: 'player', label: 'Player',  icon: 'px-music',   onClick: () => launchApp('player') });
addTray({ id: 'chat',   label: 'Buddies', icon: 'px-message', onClick: () => launchApp('chat') });

// Mount the eager shells (Contact / Work / Projects / Tamagotchi) — their
// windows need to exist at boot. Everything else (Browser, Player,
// Calculator, Notes, all wallpapers/games) is lazy-loaded on first launch
// from the registry.
await mountEagerApps();

// Populate the data-driven window bodies. Their shells were just mounted
// above; this fills them.
renderAll();

// Auto-set window title from inner card-title text for any grid-highlight
// element that doesn't already have one. Used by the canvas-grid hover label.
document.querySelectorAll('.grid-highlight').forEach(el => {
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
initScramble();
initScreensaver();

// Wrap each file-tile icon with stacked duplicates (mono + lit overlays).
// Must run after the music grid is populated so newly-inserted tiles are
// covered as well.
document.querySelectorAll('.file-tile-img').forEach(img => {
  if (img.parentElement.classList.contains('file-tile-img-wrap')) return;
  const wrap = document.createElement('div');
  wrap.className = 'file-tile-img-wrap';
  img.parentNode.insertBefore(wrap, img);
  const mono = img.cloneNode(true);
  mono.classList.add('file-tile-img-mono');
  wrap.appendChild(mono);
  wrap.appendChild(img);
  const lit = img.cloneNode(true);
  lit.classList.add('file-tile-img-lit');
  wrap.appendChild(lit);
});

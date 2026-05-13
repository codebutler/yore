// Bootstrap: imports trigger module side effects (canvas-grid attaches its
// own listeners + starts its RAF loop; component modules self-register their
// custom-element classes). Remaining setup runs here in dependency order:
// content renders before listeners get attached, then the audio backend is
// dynamically imported and handed to the music player.

import './canvas-grid.js';
import './components/cb-window.js';
import './components/cb-dock-icon.js';
import { renderAll } from './render.js';
import { initWindows } from './windows.js';
import { initDock, minimizeWindow } from './dock.js';
import { initMusicPlayer, playerPlay, playerPause, playerStop, playerToggleViz, swapBackend } from './apps/player/index.js';
import { initTimeline } from './apps/timeline/index.js';
import { createBackend } from './apps/player/backend.js';
import { initBackendMenu } from './apps/player/menu.js';
import { initDesktopMenu } from './desktop-menu.js';
import { initScramble } from './apps/scramble/index.js';

// Backend selection: defaults to the hardcoded value below but can be
// overridden at runtime via the Player's right-click context menu (which
// stores the choice in localStorage and reloads).
const BACKEND = localStorage.getItem('cb-backend') || 'fluidsynth';

// Populate window contents from js/data/*.js BEFORE wiring window/dock/
// timeline listeners — those listeners query the rendered DOM.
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
// watermark → dock → windows
document.fonts.ready.then(() => {
  document.getElementById('content').classList.add('fonts-loaded');
  document.querySelectorAll('h1.fade-in').forEach(el => el.classList.add('visible'));
  setTimeout(() => {
    document.querySelector('cb-dock').classList.add('visible');
  }, 250);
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
initDock();
initTimeline();
const backend = await createBackend(BACKEND);
initMusicPlayer(backend);
initBackendMenu();
initDesktopMenu();
initScramble();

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

// cb-close needs a way to invoke the minimize animation that lives in dock.js;
// expose via window to avoid a circular import from the component class.
window.minimizeWindow = minimizeWindow;

// Player buttons in the body still use inline onclick="…"; expose those.
window.playerPlay = playerPlay;
window.playerPause = playerPause;
window.playerStop = playerStop;
window.playerToggleViz = playerToggleViz;
window.__cbSwapBackend = swapBackend;

// Bootstrap: imports trigger module side effects (canvas-grid attaches its
// own listeners and starts its RAF loop). Remaining setup runs here in
// dependency order, then a few legacy onclick="..." attribute targets are
// re-exposed on `window` until web-component migration removes them.

import './canvas-grid.js';
import { renderAll } from './render.js';
import { initWindows } from './windows.js';
import { initDock, minimizeWindow, restoreWindow } from './dock.js';
import { initMusicPlayer, playerPlay, playerPause, playerStop, playerToggleViz } from './midi-player.js';
import { initTimeline } from './timeline.js';
import { toggleCollapse, showArchive, hideArchive } from './windows.js';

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
    document.getElementById('dock').classList.add('visible');
  }, 250);
  setTimeout(() => {
    document.querySelectorAll('.schematic.fade-in').forEach(el => el.classList.add('visible'));
  }, 500);
});

// Theme changes mid-session would invalidate already-cloned <img> sources for
// the mono blueprint filter, so the simplest fix is a reload.
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  location.reload();
});

// Component initialisation order:
//   windows (wires drag/resize/activate + initial layout) →
//   dock (needs window.dataset.dockId from windows-init? No — independent)
//   timeline / music
initWindows();
initDock();
initTimeline();
initMusicPlayer();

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

// Expose handlers that are still wired via inline onclick="..." attributes
// in index.html. These get removed in the upcoming web-component pass when
// <cb-close>, <cb-collapse>, etc. take ownership of their own clicks.
window.minimizeWindow = minimizeWindow;
window.restoreWindow = restoreWindow;
window.toggleCollapse = toggleCollapse;
window.showArchive = showArchive;
window.hideArchive = hideArchive;
window.playerPlay = playerPlay;
window.playerPause = playerPause;
window.playerStop = playerStop;
window.playerToggleViz = playerToggleViz;

// Cross-window helpers: initial layout, opening minimized windows directly,
// archive-toggle thunks invoked by file-tile actions.
//
// Per-window behavior (drag, resize, activate, collapse, applyHeight) lives
// on the <cb-window> custom element class; see js/components/cb-window.js.

import { CELL } from './state.js';
import { activateWindow, focusPrevious, removeFromActiveStack } from './components/cb-window.js';

export { activateWindow, focusPrevious, removeFromActiveStack };

export function showArchive(btn) {
  btn.closest('cb-window')?.toggleArchive(true);
}
export function hideArchive(btn) {
  btn.closest('cb-window')?.toggleArchive(false);
}

// Open a minimized window directly (e.g. from the music tile click handler).
export function openWindow(targetId) {
  const win = document.querySelector(`cb-window[data-min-id="${targetId}"]`);
  if (!win) return;
  win.classList.remove('minimized');
  delete win.dataset.minId;
  const icon = document.querySelector(`cb-dock-icon[data-target="${targetId}"]`);
  if (icon) icon.setAttribute('empty', '');
  activateWindow(win);
}

// Dynamic three-column layout, run on load + every viewport resize. Snaps
// every coordinate to the 10px CELL grid so windows always land on the bg.
export function layoutWindows() {
  const snap = v => Math.round(v / CELL) * CELL;
  const RESERVED_RIGHT = 100;
  const W = window.innerWidth - RESERVED_RIGHT;
  const P = 30;
  const gap = 20;

  const availW = W - P * 2;
  const leftWidth = 360;
  let rightWidth = snap(Math.min(560, availW - leftWidth - gap));
  if (rightWidth < 320) rightWidth = 320;

  const leftLeft = P;
  const rightLeft = snap(W - rightWidth - P);

  // `group` scopes the lookup when a title is shared across windows (the
  // Player cluster has its own "Timeline" panel, distinct from the dock
  // Timeline app — both carry title="Timeline" but the player's lives
  // inside group="player").
  function set(title, opts, group = null) {
    const sel = group
      ? `cb-window[title="${title}"][group="${group}"]`
      : `cb-window[title="${title}"]`;
    const el = document.querySelector(sel);
    if (!el) return;
    if (opts.left != null) el.style.left = snap(opts.left) + 'px';
    if (opts.top != null) el.style.top = snap(opts.top) + 'px';
    if (opts.width != null) el.style.width = snap(opts.width) + 'px';
    if (opts.height != null) el.style.height = snap(opts.height) + 'px';
  }

  const midWidth = 340;
  const sideWidth = 340;
  const midLeft = snap(leftLeft + sideWidth + gap);
  const tlWidth = snap(Math.min(560, W - sideWidth - gap - midWidth - gap - P * 2));
  const tlLeft = snap(W - tlWidth - P);

  set('About', { left: leftLeft, top: P, width: sideWidth });
  set('Work', { left: midLeft, top: P + 20, width: midWidth });
  set('Projects', { left: leftLeft, width: sideWidth });
  set('Timeline', { left: tlLeft, top: P, width: tlWidth });

  // Project window stacks below the About window — height-dependent, so
  // measure after the first layout pass settles.
  requestAnimationFrame(() => {
    const get = (title) => document.querySelector(`cb-window[title="${title}"]`);
    const aboutEl = get('About');
    const projectsEl = get('Projects');
    if (aboutEl && projectsEl) {
      projectsEl.style.top = snap(P + aboutEl.offsetHeight + 30) + 'px';
    }
  });

  set('Contact', { left: leftLeft + 20, top: P + 80, width: leftWidth });
  set('Work / Archive', { left: leftLeft + 80, top: P + 340, width: leftWidth });
  set('Projects / Archive', { left: leftLeft + 130, top: P + 620, width: leftWidth });
  // Winamp-style three-window stack: Player (controls) on top, Viz in the
  // middle, Playlist on the bottom. Adjacent — no visible gap — so they
  // read as docked together. The Player has `group-lead` in HTML, so
  // dragging its titlebar carries the trio. Each can still be dragged
  // individually by its own titlebar.
  const playerW = 360;
  const playerY = P + 100;
  const ctrlH = 140;     // titlebar 20 + body (LCD display + volume + progress + controls + 6×2 padding + 4×3 gap)
  const vizH = 150;      // smaller titlebar (14) + canvas fills the rest
  const playlistH = 220;
  const timelineH = 140; // per-track activity strip below the playlist
  set('Player',   { left: midLeft, top: playerY,                                              width: playerW, height: ctrlH },     'player');
  set('Viz',      { left: midLeft, top: playerY + ctrlH,                                      width: playerW, height: vizH },      'player');
  set('Playlist', { left: midLeft, top: playerY + ctrlH + vizH,                               width: playerW, height: playlistH }, 'player');
  set('Timeline', { left: midLeft, top: playerY + ctrlH + vizH + playlistH,                   width: playerW, height: timelineH }, 'player');
}

export function initWindows() {
  layoutWindows();
  window.addEventListener('resize', layoutWindows);
  // Initial active window
  const firstWin = document.querySelector('cb-window:not(.minimized)');
  if (firstWin) firstWin.classList.add('active');
}

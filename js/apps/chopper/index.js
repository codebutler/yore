// Chopper — faithful Armor Alley homage. Side-scrolling 2D RTS with
// player-flown helicopter, autonomous ground armies, three difficulty
// levels, and P2P multiplayer. See docs/superpowers/specs/2026-05-17-
// chopper-design.md for the full design.
//
// This module is the public surface (show/hide/quit/isVisible) and
// owns the cb-window mount. Game simulation lives in game.js;
// rendering in render.js; input in input.js. Lifecycle mirrors the
// pinball pattern: the window stays in DOM across hide/show, so a
// paused match is resumed instead of restarted.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';

const TITLE = 'Chopper';

let win = null;
let mountPromise = null;
let canvas = null;
let ctx = null;

function findWin() { return document.querySelector(`cb-window[title="${TITLE}"]`); }

export function isVisible() {
  const w = win || findWin();
  return !!(w && !w.classList.contains('minimized') && !w.dataset.closed);
}

export async function show() {
  await ensureMounted();
  showWindowGroup(win);
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function quit() {
  // Future: cancel RAF, tear down audio context, leave Trystero rooms.
  // Skeleton has nothing to tear down yet.
}

function ensureMounted() {
  if (!mountPromise) mountPromise = init();
  return mountPromise;
}

async function init() {
  win = await mountApp({
    app: 'chopper',
    title: TITLE,
    minimized: true,
    minWidth: 720,
    minHeight: 440,
    body: () => loadTemplate('js/apps/chopper/template.html', 'tpl-chopper'),
  });
  if (!win.style.width)  win.style.width  = '960px';
  if (!win.style.height) win.style.height = '480px';

  canvas = win.querySelector('.chopper-canvas');
  ctx    = canvas.getContext('2d');

  // Placeholder render so the canvas isn't blank at first open.
  drawPlaceholder();
  return win;
}

function drawPlaceholder() {
  if (!ctx) return;
  const cs = getComputedStyle(win);
  const fg = cs.getPropertyValue('--c-fg').trim() || '230 230 230';
  ctx.fillStyle = `rgb(${fg} / 0.4)`;
  ctx.font = "16px 'VT323', monospace";
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('CHOPPER — coming online…', canvas.width / 2, canvas.height / 2);
}

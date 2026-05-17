// Glider — paper-airplane house-traversal game faithful to John
// Calhoun's 1988 Mac original. Pattern A (single-entry, canvas-only
// physics) matching js/apps/pinball/index.js. Fixed 512x342 playfield
// — the classic compact-Mac screen. 1-bit visuals are drawn
// programmatically (see game.js when it lands); palette inverts under
// dark mode by sampling `prefers-color-scheme` in the render loop.
//
// Module surface matches the standard windowed-app contract:
//   show()  — mount on first call, then show the window
//   hide()  — hide the window (kept in DOM for fast re-show)
//   isVisible()
//   quit()  — drop the RAF + listener; window stays mounted

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';
import { isTextInput } from '../../keyboard.js';

const TITLE = 'Glider';
const W = 512;
const H = 342;

// ── Module state ───────────────────────────────────────────────────
let win = null;
let mountPromise = null;
let canvas = null;
let ctx = null;
let overlayEl = null;
let rafId = null;
let lastT = 0;

// ── Lifecycle ──────────────────────────────────────────────────────

function findWin() { return document.querySelector(`cb-window[title="${TITLE}"]`); }

export function isVisible() {
  const w = win || findWin();
  return !!(w && !w.classList.contains('minimized') && !w.dataset.closed);
}

function ensureMounted() {
  if (!mountPromise) mountPromise = init();
  return mountPromise;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(win);
  if (rafId === null) {
    lastT = performance.now();
    rafId = requestAnimationFrame(loop);
  }
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function quit() {
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
}

function loop(now) {
  rafId = requestAnimationFrame(loop);
  if (!win || win.classList.contains('minimized')) {
    lastT = now;
    return;
  }
  lastT = now;
  render();
}

// ── Render (scaffold) ──────────────────────────────────────────────
// Just clears + draws a placeholder room so the canvas is visible. The
// proper room rendering arrives in step 4.
function render() {
  if (!ctx) return;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, 22);          // ceiling band
  ctx.fillRect(0, 320, W, H - 320);   // floor band
  ctx.fillRect(0, 0, 4, H);           // left wall
  ctx.fillRect(W - 4, 0, 4, H);       // right wall
}

// ── Input (scaffold no-op) ─────────────────────────────────────────
function onKeyDown(e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  // Real input handling lands in step 2 (manual plane movement).
  return false;
}

// ── Mount ──────────────────────────────────────────────────────────
async function init() {
  win = await mountApp({
    app: 'glider',
    title: TITLE,
    minimized: true,
    noResize: true,
    noMaximize: true,
    minWidth:  W,
    minHeight: H + 60,
    body: () => loadTemplate('js/apps/glider/template.html', 'tpl-glider'),
  });

  canvas    = /** @type {HTMLCanvasElement} */ (win.querySelector('#glider-canvas'));
  ctx       = canvas.getContext('2d');
  if (ctx) ctx.imageSmoothingEnabled = false;
  overlayEl = win.querySelector('#glider-overlay');

  win.setKeyHandler(onKeyDown);

  return win;
}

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

import { PLANE, PLANE_W, PLANE_H } from './sprites.js';

const TITLE = 'Glider';
const W = 512;
const H = 342;

// Room interior — kept loose for now; finalised when room data lands.
const CEIL_Y  = 22;
const FLOOR_Y = 320;
const WALL_W  = 4;

// Manual-step velocity for step 2. Replaced by physics-driven motion in step 3.
const MANUAL_STEP = 3;

// ── Module state ───────────────────────────────────────────────────
let win = null;
let mountPromise = null;
let canvas = null;
let ctx = null;
let overlayEl = null;
let rafId = null;
let lastT = 0;

// Plane state. Real physics (vx/vy + gravity) arrives in step 3 — for now
// arrow keys nudge the plane in integer steps each frame they're held.
const plane = {
  x: 60,
  y: 180,
  facing: +1,
};

const input = {
  leftHeld:  false,
  rightHeld: false,
  upHeld:    false,
  downHeld:  false,
};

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
    document.addEventListener('keyup', onDocumentKeyUp, true);
    lastT = performance.now();
    rafId = requestAnimationFrame(loop);
  }
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function quit() {
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  document.removeEventListener('keyup', onDocumentKeyUp, true);
  input.leftHeld = input.rightHeld = input.upHeld = input.downHeld = false;
}

function loop(now) {
  rafId = requestAnimationFrame(loop);
  if (!win || win.classList.contains('minimized')) {
    lastT = now;
    return;
  }
  lastT = now;
  step();
  render();
}

// ── Step (manual movement; placeholder for physics in step 3) ──────
function step() {
  if (input.leftHeld)  plane.x -= MANUAL_STEP;
  if (input.rightHeld) plane.x += MANUAL_STEP;
  if (input.upHeld)    plane.y -= MANUAL_STEP;
  if (input.downHeld)  plane.y += MANUAL_STEP;
  // Clamp to room interior so the plane can't wander into the chrome.
  if (plane.x < WALL_W)              plane.x = WALL_W;
  if (plane.x + PLANE_W > W - WALL_W) plane.x = W - WALL_W - PLANE_W;
  if (plane.y < CEIL_Y)              plane.y = CEIL_Y;
  if (plane.y + PLANE_H > FLOOR_Y)   plane.y = FLOOR_Y - PLANE_H;
}

// ── Render ─────────────────────────────────────────────────────────
function render() {
  if (!ctx) return;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, CEIL_Y);              // ceiling band
  ctx.fillRect(0, FLOOR_Y, W, H - FLOOR_Y);   // floor band
  ctx.fillRect(0, 0, WALL_W, H);              // left wall
  ctx.fillRect(W - WALL_W, 0, WALL_W, H);     // right wall
  drawPlane();
}

function drawPlane() {
  ctx.fillStyle = '#000';
  const flipped = plane.facing < 0;
  for (let r = 0; r < PLANE.length; r++) {
    const row = PLANE[r];
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      const dx = flipped ? (row.length - 1 - c) : c;
      ctx.fillRect(Math.floor(plane.x + dx), Math.floor(plane.y + r), 1, 1);
    }
  }
}

// ── Input ──────────────────────────────────────────────────────────
function onKeyDown(e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const k = e.key;
  if (k === 'ArrowLeft')  { input.leftHeld  = true; plane.facing = -1; return true; }
  if (k === 'ArrowRight') { input.rightHeld = true; plane.facing = +1; return true; }
  if (k === 'ArrowUp')    { input.upHeld    = true; return true; }
  if (k === 'ArrowDown')  { input.downHeld  = true; return true; }
  if (k === ' ' || k === 'Spacebar') {
    plane.facing = -plane.facing;
    return true;
  }
  return false;
}

function onDocumentKeyUp(e) {
  if (!win || win.classList.contains('minimized')) return;
  const k = e.key;
  if (k === 'ArrowLeft')  input.leftHeld  = false;
  if (k === 'ArrowRight') input.rightHeld = false;
  if (k === 'ArrowUp')    input.upHeld    = false;
  if (k === 'ArrowDown')  input.downHeld  = false;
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

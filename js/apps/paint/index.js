// MS Paint, Win95-style. Two canvases stacked: `base` holds the committed
// pixels, `preview` shows the in-progress shape while the user is dragging
// (so we can rubber-band a rectangle/ellipse/line without disturbing what's
// already drawn). On pointerup the preview is composited into the base and
// cleared.
//
// Left mouse paints with the foreground color; right mouse paints with the
// background — same convention as Win95 Paint. Picker swaps fg/bg the same
// way. Undo keeps a small history of full-canvas ImageData snapshots.

import { showWindowGroup, hideWindowGroup, setWindowDirty } from '../../window-actions.js';
import { activateWindow } from '../../windows.js';
import { isTextInput } from '../../keyboard.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import {
  stampLine, strokeRect, strokeEllipse,
  floodFill as floodFillCtx, pickColorAt as pickColorAtCtx,
} from './drawing.js';
import { buildPalette } from './palette.js';

const UNDO_LIMIT = 24;

const state = {
  tool: 'pencil',
  size: 1,
  fg: '#000000',
  bg: '#ffffff',
  base: null,        // committed canvas
  baseCtx: null,
  preview: null,     // overlay canvas for shape preview
  previewCtx: null,
  drawing: false,
  button: 0,         // 0 = left (fg), 2 = right (bg)
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
  undo: [],          // stack of ImageData snapshots
};

function paintWin() {
  return document.querySelector('cb-window[title="Paint"]');
}

export function isVisible() {
  const w = paintWin();
  return !!(w && !w.classList.contains('minimized'));
}

let mountPromise = null;
function ensureMounted() {
  if (!mountPromise) mountPromise = initPaint();
  return mountPromise;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(paintWin());
}

export function hide() {
  const w = paintWin();
  if (w) hideWindowGroup(w);
}

// ── Coordinate helpers ───────────────────────────────────────────────
// The canvas is fixed at its intrinsic 480×320 pixel size visually, so
// CSS-to-canvas mapping is 1:1 as long as we read offsetX/offsetY. We
// still floor to integer pixels — sub-pixel coordinates leave half-lit
// edges that ruin the crisp-pixel look.
function px(e) {
  const r = state.base.getBoundingClientRect();
  return {
    x: Math.floor((e.clientX - r.left) * state.base.width / r.width),
    y: Math.floor((e.clientY - r.top)  * state.base.height / r.height),
  };
}

function activeColor() {
  return state.button === 2 ? state.bg : state.fg;
}

function setStatus(text) {
  const s = document.getElementById('paint-status');
  if (s) s.textContent = text;
}

// ── Undo ─────────────────────────────────────────────────────────────
function pushUndo() {
  const snap = state.baseCtx.getImageData(0, 0, state.base.width, state.base.height);
  state.undo.push(snap);
  if (state.undo.length > UNDO_LIMIT) state.undo.shift();
  // Every drawing operation calls pushUndo first, so this is the single
  // funnel for "the canvas has been touched" — mark the window dirty
  // so the close prompt fires.
  setWindowDirty(paintWin(), true);
}
function undo() {
  if (!state.undo.length) return;
  const snap = state.undo.pop();
  state.baseCtx.putImageData(snap, 0, 0);
  clearPreview();
}
function clearAll() {
  pushUndo();
  state.baseCtx.fillStyle = state.bg;
  state.baseCtx.fillRect(0, 0, state.base.width, state.base.height);
}

// ── Drawing primitives ───────────────────────────────────────────────
// stampLine / strokeRect / strokeEllipse / floodFillCtx / pickColorAtCtx
// come from drawing.js (shared with the Whiteboard app). Anything that
// needs Paint's state (e.g. routing the fill onto the committed canvas)
// is a thin wrapper here.

function clearPreview() {
  state.previewCtx.clearRect(0, 0, state.preview.width, state.preview.height);
}

function floodFill(x, y, targetHex) {
  floodFillCtx(state.baseCtx, x, y, targetHex);
}

function pickColorAt(x, y) {
  return pickColorAtCtx(state.baseCtx, x, y);
}

// ── Pointer handling ─────────────────────────────────────────────────
function onPointerDown(e) {
  if (e.button !== 0 && e.button !== 2) return;
  state.base.setPointerCapture(e.pointerId);
  state.drawing = true;
  state.button = e.button;
  const { x, y } = px(e);
  state.startX = state.lastX = x;
  state.startY = state.lastY = y;

  const color = activeColor();

  if (state.tool === 'picker') {
    const c = pickColorAt(x, y);
    if (state.button === 2) setBg(c); else setFg(c);
    state.drawing = false;
    return;
  }

  if (state.tool === 'fill') {
    pushUndo();
    floodFill(x, y, color);
    state.drawing = false;
    return;
  }

  // Stroke tools: snapshot once at the start so the whole drag is one
  // undoable step. Pencil/brush/eraser draw onto the base immediately;
  // shape tools draw onto the preview and only commit on pointerup.
  pushUndo();
  if (state.tool === 'pencil' || state.tool === 'brush' || state.tool === 'eraser') {
    const size = state.tool === 'pencil' ? 1 : state.size;
    const c = state.tool === 'eraser' ? state.bg : color;
    stampLine(state.baseCtx, x, y, x, y, c, size);
  }
}

function onPointerMove(e) {
  const { x, y } = px(e);
  setStatus(`${toolLabel()} · ${x},${y}`);
  if (!state.drawing) return;

  const color = activeColor();

  if (state.tool === 'pencil' || state.tool === 'brush' || state.tool === 'eraser') {
    const size = state.tool === 'pencil' ? 1 : state.size;
    const c = state.tool === 'eraser' ? state.bg : color;
    stampLine(state.baseCtx, state.lastX, state.lastY, x, y, c, size);
    state.lastX = x;
    state.lastY = y;
    return;
  }

  // Shape tools — repaint the preview from scratch each frame.
  clearPreview();
  if (state.tool === 'line') {
    stampLine(state.previewCtx, state.startX, state.startY, x, y, color, state.size);
  } else if (state.tool === 'rect') {
    strokeRect(state.previewCtx, state.startX, state.startY, x, y, color, state.size);
  } else if (state.tool === 'ellipse') {
    strokeEllipse(state.previewCtx, state.startX, state.startY, x, y, color, state.size);
  }
}

function onPointerUp(e) {
  if (!state.drawing) return;
  state.drawing = false;
  state.base.releasePointerCapture?.(e.pointerId);

  // Commit any pending shape preview to the base canvas, then wipe it.
  if (state.tool === 'line' || state.tool === 'rect' || state.tool === 'ellipse') {
    state.baseCtx.drawImage(state.preview, 0, 0);
    clearPreview();
  }
}

// ── UI plumbing ──────────────────────────────────────────────────────
function setTool(tool) {
  state.tool = tool;
  document.querySelectorAll('.paint-tool').forEach(b => {
    b.classList.toggle('is-active', b.dataset.tool === tool);
  });
  const canvas = state.base;
  if (canvas) {
    canvas.classList.remove('tool-fill', 'tool-picker', 'tool-eraser');
    if (tool === 'fill')   canvas.classList.add('tool-fill');
    if (tool === 'picker') canvas.classList.add('tool-picker');
    if (tool === 'eraser') canvas.classList.add('tool-eraser');
  }
  setStatus(toolLabel());
}

function setSize(size) {
  state.size = size;
  document.querySelectorAll('.paint-size').forEach(b => {
    b.classList.toggle('is-active', Number(b.dataset.size) === size);
  });
}

function setFg(hex) {
  state.fg = hex;
  const el = document.getElementById('paint-swatch-fg');
  if (el) el.style.background = hex;
}
function setBg(hex) {
  state.bg = hex;
  const el = document.getElementById('paint-swatch-bg');
  if (el) el.style.background = hex;
}

function toolLabel() {
  return {
    pencil: 'Pencil', brush: 'Brush', eraser: 'Eraser', fill: 'Fill',
    picker: 'Pick color', line: 'Line', rect: 'Rectangle', ellipse: 'Ellipse',
  }[state.tool] || 'Paint';
}

function onKey(e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey) {
    if (e.key === 'z' || e.key === 'Z') { undo(); return true; }
    return false;
  }
  if (e.altKey) return false;
  switch (e.key.toLowerCase()) {
    case 'p': setTool('pencil');  return true;
    case 'b': setTool('brush');   return true;
    case 'e': setTool('eraser');  return true;
    case 'f': setTool('fill');    return true;
    case 'k': setTool('picker');  return true;
    case 'l': setTool('line');    return true;
    case 'r': setTool('rect');    return true;
    case 'o': setTool('ellipse'); return true;
    case 'delete':
    case 'backspace': clearAll(); return true;
  }
  return false;
}

export async function initPaint() {
  const win = await mountApp({
    app: 'paint',
    title: 'Paint',
    minimized: true,
    noResize: true,
    body: () => loadTemplate('templates/paint.html', 'tpl-paint'),
  });

  state.base       = win.querySelector('#paint-canvas');
  state.baseCtx    = state.base.getContext('2d');
  state.preview    = win.querySelector('#paint-preview');
  state.previewCtx = state.preview.getContext('2d');
  state.baseCtx.imageSmoothingEnabled = false;
  state.previewCtx.imageSmoothingEnabled = false;

  // Initial white fill so saves/picks see solid pixels instead of
  // transparent ones (and so the eraser has something to overwrite to).
  state.baseCtx.fillStyle = state.bg;
  state.baseCtx.fillRect(0, 0, state.base.width, state.base.height);

  // Tool palette
  win.querySelector('.paint-tools').addEventListener('click', (e) => {
    const b = e.target.closest('.paint-tool');
    if (!b) return;
    activateWindow(win);
    setTool(b.dataset.tool);
  });

  // Brush sizes
  win.querySelector('#paint-sizes').addEventListener('click', (e) => {
    const b = e.target.closest('.paint-size');
    if (!b) return;
    activateWindow(win);
    setSize(Number(b.dataset.size));
  });

  // Color palette
  const palette = win.querySelector('#paint-palette');
  buildPalette(palette);
  palette.addEventListener('mousedown', (e) => {
    const b = e.target.closest('button[data-color]');
    if (!b) return;
    e.preventDefault();
    activateWindow(win);
    if (e.button === 2) setBg(b.dataset.color);
    else setFg(b.dataset.color);
  });
  palette.addEventListener('contextmenu', (e) => e.preventDefault());

  // Click the swatch stack to swap fg/bg.
  win.querySelector('.paint-current').addEventListener('click', () => {
    const t = state.fg;
    setFg(state.bg);
    setBg(t);
  });

  // Canvas drawing
  state.base.addEventListener('pointerdown', (e) => { activateWindow(win); onPointerDown(e); });
  state.base.addEventListener('pointermove', onPointerMove);
  state.base.addEventListener('pointerup',   onPointerUp);
  state.base.addEventListener('pointercancel', onPointerUp);
  state.base.addEventListener('contextmenu', (e) => e.preventDefault());

  win.setKeyHandler(onKey);
  setTool('pencil');
  setSize(1);
  setStatus('Pencil · 480 × 320');
}

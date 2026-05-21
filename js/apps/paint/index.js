// MS Paint, Win95-style. Two canvases stacked: `base` holds the committed
// pixels, `preview` shows the in-progress shape while the user is dragging
// (so we can rubber-band a rectangle/ellipse/line without disturbing what's
// already drawn). On pointerup the preview is composited into the base and
// cleared.
//
// Left mouse paints with the foreground color; right mouse paints with the
// background — same convention as Win95 Paint. Picker swaps fg/bg the same
// way. Undo keeps a small history of full-canvas ImageData snapshots.
//
// File-bound, like Notes: each opened image gets its own window keyed by
// VFS path. The default "Paint" entry opens /Home/Documents/Paintings/
// Scratch.png. Saves are debounced PNG data-URL writes; flushed on close
// and pagehide so the latest pixels survive a crash/reload.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup, closeWindow, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { activateWindow } from '../../windows.js';
import { isTextInput } from '../../keyboard.js';
import { mountWindow } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { read as vfsRead, write as vfsWrite, isWritablePath } from '../../vfs/index.js';
import {
  stampLine, strokeRect, strokeEllipse,
  floodFill as floodFillCtx, pickColorAt as pickColorAtCtx,
} from './drawing.js';
import { buildPalette } from './palette.js';
import { newStrokeId } from './strokes.js';

// Sharing module is lazy — the network stack stays offline until the
// user actually clicks Share. Cached after the first import.
let _share = null;
async function shareModule() {
  if (!_share) _share = await import('./share.js');
  return _share;
}

const DEFAULT_PATH = '/Home/Documents/Paintings/Scratch';
const SAVE_DEBOUNCE_MS = 600;
const UNDO_LIMIT = 24;

// Map<path, entry>. mountPromise resolves to the entry itself once the
// window is built — handles the race where two near-simultaneous
// show(path) calls land before the first one finishes mounting.
const paintWindows = new Map();

// Only the scratch image counts for the dock/menu toggle. File-specific
// windows opened via Filer are independent.
export function isVisible() {
  const entry = paintWindows.get(DEFAULT_PATH);
  return !!(entry && entry.win && !entry.win.classList.contains('minimized') && !entry.win.dataset.closed);
}

export async function show(path) {
  const target = path || DEFAULT_PATH;
  const entry = await ensurePaintWindow(target);
  showWindowGroup(entry.win);
}

export function hide() {
  const entry = paintWindows.get(DEFAULT_PATH);
  if (entry && entry.win) {
    flushSave(entry);
    hideWindowGroup(entry.win);
  }
}

// File-opener entry point. Called by file-opener.js when an `image` type
// (or a file with creator='paint') is double-clicked.
export function openFile(entry) {
  if (entry?.path) show(entry.path);
}

async function ensurePaintWindow(path) {
  const existing = paintWindows.get(path);
  if (existing) return existing.mountPromise;
  const entry = newEntry(path);
  entry.mountPromise = buildPaintWindow(entry).then(() => entry);
  paintWindows.set(path, entry);
  return entry.mountPromise;
}

function newEntry(path) {
  return {
    win: null,
    path,
    // Canvas refs filled in by buildPaintWindow.
    base: null, baseCtx: null,
    preview: null, previewCtx: null,
    cursors: null,
    // Tool/color state (per-window so two paintings can carry different
    // tool selections without stepping on each other).
    tool: 'pencil',
    size: 1,
    fg: '#000000',
    bg: '#ffffff',
    // Drag state.
    drawing: false,
    button: 0,
    startX: 0, startY: 0,
    lastX: 0, lastY: 0,
    // Stroke envelope being assembled while pointer is down (shared mode
    // only). Populated by onPointerDown, broadcast on pointerup.
    draft: null,
    // Undo + save scheduling.
    undo: [],
    saveTimer: null,
    // Set by share.js when this entry is the active shared canvas.
    share: null,
  };
}

function pathLabel(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.replace(/\.[^.]+$/, '') || 'Paint';
}

// ── Window build ─────────────────────────────────────────────────────
async function buildPaintWindow(entry) {
  entry.win = await mountWindow({
    app: 'paint',
    title: entry.path,
    label: pathLabel(entry.path),
    minimized: true,
    minWidth: 360,
    minHeight: 260,
    width: 580,
    height: 440,
    body: () => loadTemplate('js/apps/paint/template.html', 'tpl-paint'),
  });
  // Default size that fits the 56px toolbox + 480×320 canvas + palette row
  // with a little breathing room. Without this the window collapses to the
  // body's intrinsic width (the canvas wrap has min-width:0 in the grid).

  const win = entry.win;
  entry.base       = win.querySelector('.paint-canvas');
  entry.baseCtx    = entry.base.getContext('2d');
  entry.preview    = win.querySelector('.paint-preview');
  entry.previewCtx = entry.preview.getContext('2d');
  entry.cursors    = win.querySelector('.paint-cursors');
  entry.baseCtx.imageSmoothingEnabled = false;
  entry.previewCtx.imageSmoothingEnabled = false;

  // White ground so saves/picks see solid pixels (and the eraser has
  // something to overwrite to). Replaced by loadInto if the file
  // already has bytes.
  entry.baseCtx.fillStyle = entry.bg;
  entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);

  await loadInto(entry);

  // Tool palette
  win.querySelector('.paint-tools').addEventListener('click', (e) => {
    const b = e.target.closest('.paint-tool');
    if (!b) return;
    activateWindow(win);
    setTool(entry, b.dataset.tool);
  });

  // Brush sizes
  win.querySelector('.paint-sizes').addEventListener('click', (e) => {
    const b = e.target.closest('.paint-size');
    if (!b) return;
    activateWindow(win);
    setSize(entry, Number(b.dataset.size));
  });

  // Color palette
  const palette = win.querySelector('.paint-palette');
  buildPalette(palette);
  palette.addEventListener('mousedown', (e) => {
    const b = e.target.closest('button[data-color]');
    if (!b) return;
    e.preventDefault();
    activateWindow(win);
    if (e.button === 2) setBg(entry, b.dataset.color);
    else setFg(entry, b.dataset.color);
  });
  palette.addEventListener('contextmenu', (e) => e.preventDefault());

  // Click the swatch stack to swap fg/bg.
  win.querySelector('.paint-current').addEventListener('click', () => {
    const t = entry.fg;
    setFg(entry, entry.bg);
    setBg(entry, t);
  });

  // Canvas drawing
  entry.base.addEventListener('pointerdown', (e) => { activateWindow(win); onPointerDown(entry, e); });
  entry.base.addEventListener('pointermove', (e) => onPointerMove(entry, e));
  entry.base.addEventListener('pointerup',   (e) => onPointerUp(entry, e));
  entry.base.addEventListener('pointercancel', (e) => onPointerUp(entry, e));
  entry.base.addEventListener('contextmenu', (e) => e.preventDefault());

  // Share button — wired to the dialog/start/stop flow in ./share.js.
  // The button toggles label between "Share…" and "Leave" based on the
  // entry's current sharing state; the actual networking is lazy-loaded
  // only on first click so Paint stays offline by default.
  win.querySelector('.paint-share').addEventListener('click', () => {
    activateWindow(win);
    onShareClick(entry);
  });

  wireResizeHandles(entry);
  wireHandleProximity(entry);
  positionHandles(entry);

  win.setKeyHandler((e) => onKey(entry, e));
  setTool(entry, 'pencil');
  setSize(entry, 1);
  setStatus(entry, toolLabel(entry));
}

// ── Persistence ──────────────────────────────────────────────────────
async function loadInto(entry) {
  let body = '';
  try {
    const rec = await vfsRead(entry.path);
    body = rec.body || '';
  } catch (e) {
    body = '';
  }
  if (!body) return;
  // Data URL → Image → drawImage. Resize the canvas to match the source
  // before drawing so larger files (Cam snapshots, imports) aren't cut
  // off at the legacy 480×320 default. Wait for decode so the canvas
  // isn't blank on the first paint.
  await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        resizeCanvas(entry, img.naturalWidth, img.naturalHeight);
        // Setting width/height on a canvas clears it — repaint the
        // background swatch first so any transparency in the source
        // doesn't bleed through to a black void.
        entry.baseCtx.fillStyle = entry.bg;
        entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);
        entry.baseCtx.drawImage(img, 0, 0);
      } catch (err) { console.error('[paint] draw failed:', err); }
      resolve();
    };
    img.onerror = () => resolve();
    img.src = body;
  });
}

// Set the base + preview canvases to the given pixel dimensions. The wrap
// stays at its grid-cell size — when the cell is smaller than the canvas
// the wrap's overflow:auto scrolls; when larger, empty paper shows around
// the canvas. Clears the undo stack — the prior snapshots are stale at
// the new size.
function resizeCanvas(entry, w, h) {
  if (entry.base.width !== w)  entry.base.width  = w;
  if (entry.base.height !== h) entry.base.height = h;
  if (entry.preview.width !== w)  entry.preview.width  = w;
  if (entry.preview.height !== h) entry.preview.height = h;
  entry.baseCtx.imageSmoothingEnabled = false;
  entry.previewCtx.imageSmoothingEnabled = false;
  entry.undo.length = 0;
  positionHandles(entry);
}

// Resize the canvas while preserving existing pixels — new area is
// painted with the current background color (MS Paint convention), and
// pixels beyond the new dims are cropped. Pushes an undo snapshot first
// so the user can revert.
function preserveResize(entry, w, h) {
  pushUndo(entry);
  // Stash the existing pixels at their current dims; setting canvas.width
  // clears the bitmap, so we have to capture first and re-stamp after.
  const oldW = entry.base.width;
  const oldH = entry.base.height;
  const stash = entry.baseCtx.getImageData(0, 0, oldW, oldH);
  resizeCanvas(entry, w, h);
  // Paint the whole new surface with bg first so any newly-revealed
  // area (when growing) isn't transparent.
  entry.baseCtx.fillStyle = entry.bg;
  entry.baseCtx.fillRect(0, 0, w, h);
  entry.baseCtx.putImageData(stash, 0, 0);
  scheduleSave(entry);
}

// Inset constant — matches the canvas's CSS top:1px / left:1px so the
// handles and outline preview align with the actual canvas edges.
const CANVAS_INSET = 1;
const HANDLE_HALF  = 4;  // half of handle box (7px + 1px border) ~ 4

function positionHandles(entry) {
  if (!entry.win) return;
  const w = entry.base.width;
  const h = entry.base.height;
  const handles = entry.win.querySelectorAll('.paint-handle');
  for (const handle of handles) {
    const edge = handle.dataset.edge;
    if (edge === 'right') {
      handle.style.left = (CANVAS_INSET + w - HANDLE_HALF) + 'px';
      handle.style.top  = (CANVAS_INSET + Math.round(h / 2) - HANDLE_HALF) + 'px';
    } else if (edge === 'bottom') {
      handle.style.left = (CANVAS_INSET + Math.round(w / 2) - HANDLE_HALF) + 'px';
      handle.style.top  = (CANVAS_INSET + h - HANDLE_HALF) + 'px';
    } else if (edge === 'corner') {
      handle.style.left = (CANVAS_INSET + w - HANDLE_HALF) + 'px';
      handle.style.top  = (CANVAS_INSET + h - HANDLE_HALF) + 'px';
    }
  }
}

function showResizeOutline(entry, w, h) {
  const o = entry.win?.querySelector('.paint-resize-outline');
  if (!o) return;
  o.hidden = false;
  o.style.width  = w + 'px';
  o.style.height = h + 'px';
}
function hideResizeOutline(entry) {
  const o = entry.win?.querySelector('.paint-resize-outline');
  if (o) o.hidden = true;
}

const MIN_CANVAS_DIM = 8;
const MAX_CANVAS_DIM = 4000;
function clampDim(v) {
  return Math.max(MIN_CANVAS_DIM, Math.min(MAX_CANVAS_DIM, Math.round(v)));
}

// Show handles only when the pointer comes within HANDLE_NEAR_PX of one
// of them. Without this they'd appear whenever the user hovers anywhere
// inside the canvas wrap — distracting while drawing in open paper away
// from the edges.
const HANDLE_NEAR_PX = 28;
function wireHandleProximity(entry) {
  const wrap = entry.win.querySelector('.paint-canvas-wrap');
  if (!wrap) return;
  const handles = [...entry.win.querySelectorAll('.paint-handle')];
  const update = (cx, cy) => {
    for (const h of handles) {
      const r = h.getBoundingClientRect();
      const hx = r.left + r.width / 2;
      const hy = r.top + r.height / 2;
      const dx = cx - hx;
      const dy = cy - hy;
      h.classList.toggle('is-near', (dx * dx + dy * dy) < HANDLE_NEAR_PX * HANDLE_NEAR_PX);
    }
  };
  wrap.addEventListener('pointermove', (e) => {
    if (wrap.classList.contains('is-resizing')) return;
    update(e.clientX, e.clientY);
  });
  wrap.addEventListener('pointerleave', () => {
    if (wrap.classList.contains('is-resizing')) return;
    for (const h of handles) h.classList.remove('is-near');
  });
}

function wireResizeHandles(entry) {
  for (const handle of entry.win.querySelectorAll('.paint-handle')) {
    const edge = handle.dataset.edge;
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      activateWindow(entry.win);
      handle.setPointerCapture(e.pointerId);
      const wrap = entry.win.querySelector('.paint-canvas-wrap');
      wrap?.classList.add('is-resizing');
      const startW = entry.base.width;
      const startH = entry.base.height;
      const startX = e.clientX;
      const startY = e.clientY;
      let newW = startW;
      let newH = startH;
      showResizeOutline(entry, newW, newH);

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (edge === 'right' || edge === 'corner')  newW = clampDim(startW + dx);
        if (edge === 'bottom' || edge === 'corner') newH = clampDim(startH + dy);
        showResizeOutline(entry, newW, newH);
        setCoords(entry, newW, newH);
      };
      const onUp = (ev) => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        handle.releasePointerCapture?.(ev.pointerId);
        wrap?.classList.remove('is-resizing');
        hideResizeOutline(entry);
        if (newW !== startW || newH !== startH) {
          preserveResize(entry, newW, newH);
        }
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
    });
  }
}

function flushSave(entry) {
  if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
  if (!entry.base || !entry.path) return;
  if (!isWritablePath(entry.path)) return;
  // While the canvas is shared the bits don't belong to one file — peers'
  // strokes would overwrite the user's local image. Saves resume once
  // they Leave the board.
  if (entry.share) return;
  const body = entry.base.toDataURL('image/png');
  vfsWrite(entry.path, { type: 'image', creator: 'paint', body }).catch((err) => {
    console.error('[paint] save failed:', err);
  });
}

function scheduleSave(entry) {
  if (entry.share) return;
  if (entry.saveTimer) clearTimeout(entry.saveTimer);
  entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
}

// ── Coordinate helpers ───────────────────────────────────────────────
// Canvas dimensions adapt to whatever file is loaded (default 480×320,
// but Cam snapshots and imports can be anything). The rect/intrinsic
// ratio handles either case; we still floor to integer pixels so the
// crisp-pixel look isn't ruined by half-lit edges.
function px(entry, e) {
  const r = entry.base.getBoundingClientRect();
  return {
    x: Math.floor((e.clientX - r.left) * entry.base.width / r.width),
    y: Math.floor((e.clientY - r.top)  * entry.base.height / r.height),
  };
}

function activeColor(entry) {
  return entry.button === 2 ? entry.bg : entry.fg;
}

function setStatus(entry, text) {
  const s = entry.win?.querySelector('.paint-status');
  if (s) s.textContent = text;
}
function setCoords(entry, x, y) {
  const c = entry.win?.querySelector('.paint-coords');
  if (c) c.textContent = `${x}, ${y}`;
}

// ── Undo ─────────────────────────────────────────────────────────────
function pushUndo(entry) {
  const snap = entry.baseCtx.getImageData(0, 0, entry.base.width, entry.base.height);
  entry.undo.push(snap);
  if (entry.undo.length > UNDO_LIMIT) entry.undo.shift();
  // Every drawing operation calls pushUndo first, so this is the single
  // funnel for "the canvas changed" — schedule a debounced save.
  scheduleSave(entry);
}
function undo(entry) {
  if (!entry.undo.length) return;
  const snap = entry.undo.pop();
  entry.baseCtx.putImageData(snap, 0, 0);
  clearPreview(entry);
  scheduleSave(entry);
}
function clearAll(entry) {
  pushUndo(entry);
  entry.baseCtx.fillStyle = entry.bg;
  entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);
  if (entry.share && _share) {
    _share.broadcastStroke(entry, {
      strokeId: newStrokeId(), tool: 'clear', color: '#ffffff', size: 1,
    });
  }
}

// ── Drawing primitives ───────────────────────────────────────────────
// stampLine / strokeRect / strokeEllipse / floodFillCtx / pickColorAtCtx
// come from drawing.js. They're also called from strokes.js when
// replaying peer strokes in shared mode.

function clearPreview(entry) {
  entry.previewCtx.clearRect(0, 0, entry.preview.width, entry.preview.height);
}

// ── Pointer handling ─────────────────────────────────────────────────
function startDraft(entry, tool, color, size) {
  if (!entry.share) return null;
  return { strokeId: newStrokeId(), tool, color, size };
}

function onPointerDown(entry, e) {
  if (e.button !== 0 && e.button !== 2) return;
  entry.base.setPointerCapture(e.pointerId);
  entry.drawing = true;
  entry.button = e.button;
  const { x, y } = px(entry, e);
  entry.startX = entry.lastX = x;
  entry.startY = entry.lastY = y;

  const color = activeColor(entry);

  if (entry.tool === 'picker') {
    const c = pickColorAtCtx(entry.baseCtx, x, y);
    if (entry.button === 2) setBg(entry, c); else setFg(entry, c);
    entry.drawing = false;
    return;
  }

  if (entry.tool === 'fill') {
    pushUndo(entry);
    floodFillCtx(entry.baseCtx, x, y, color);
    entry.drawing = false;
    if (entry.share) {
      // Fill is one-shot — broadcast a single-point envelope so peers
      // replay the same flood from the same seed pixel.
      broadcastDraft(entry, { tool: 'fill', color, size: 1, point: { x, y } });
    }
    return;
  }

  // Stroke tools: snapshot once at the start so the whole drag is one
  // undoable step. Pencil/brush/eraser draw onto the base immediately;
  // shape tools draw onto the preview and only commit on pointerup.
  pushUndo(entry);
  if (entry.tool === 'pencil' || entry.tool === 'brush' || entry.tool === 'eraser') {
    const size = entry.tool === 'pencil' ? 1 : entry.size;
    const c = entry.tool === 'eraser' ? entry.bg : color;
    stampLine(entry.baseCtx, x, y, x, y, c, size);
    if (entry.share) {
      // Eraser is wire-coded as a tool with color=white (applyStroke
      // honors that). entry.bg is forced white at the start of sharing
      // so the local and remote pixels stay in lockstep.
      entry.draft = startDraft(entry, entry.tool, entry.tool === 'eraser' ? '#ffffff' : color, size);
      entry.draft.points = [{ x, y }];
    }
    return;
  }

  if (entry.tool === 'line' || entry.tool === 'rect' || entry.tool === 'ellipse') {
    if (entry.share) {
      entry.draft = startDraft(entry, entry.tool, color, entry.size);
      entry.draft.start = { x, y };
      entry.draft.end = { x, y };
    }
  }
}

function onPointerMove(entry, e) {
  const { x, y } = px(entry, e);
  setCoords(entry, x, y);

  // Throttled cursor pulse — always while sharing, even if we're not
  // mid-stroke, so peers can see us hovering.
  if (entry.share && _share) _share.broadcastCursor(entry, x, y);

  if (!entry.drawing) return;

  const color = activeColor(entry);

  if (entry.tool === 'pencil' || entry.tool === 'brush' || entry.tool === 'eraser') {
    const size = entry.tool === 'pencil' ? 1 : entry.size;
    const c = entry.tool === 'eraser' ? entry.bg : color;
    stampLine(entry.baseCtx, entry.lastX, entry.lastY, x, y, c, size);
    if (entry.draft) entry.draft.points.push({ x, y });
    entry.lastX = x;
    entry.lastY = y;
    return;
  }

  // Shape tools — repaint the preview from scratch each frame.
  clearPreview(entry);
  if (entry.tool === 'line') {
    stampLine(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
  } else if (entry.tool === 'rect') {
    strokeRect(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
  } else if (entry.tool === 'ellipse') {
    strokeEllipse(entry.previewCtx, entry.startX, entry.startY, x, y, color, entry.size);
  }
  if (entry.draft) entry.draft.end = { x, y };
}

function onPointerUp(entry, e) {
  if (!entry.drawing) return;
  entry.drawing = false;
  entry.base.releasePointerCapture?.(e.pointerId);

  // Commit any pending shape preview to the base canvas, then wipe it.
  if (entry.tool === 'line' || entry.tool === 'rect' || entry.tool === 'ellipse') {
    entry.baseCtx.drawImage(entry.preview, 0, 0);
    clearPreview(entry);
    // Shape drag mutated only the preview during move; commit means the
    // base now differs from the last undo snapshot — schedule a save.
    scheduleSave(entry);
  }

  if (entry.draft) {
    broadcastDraft(entry, entry.draft);
    entry.draft = null;
  }
}

function broadcastDraft(entry, draft) {
  if (!entry.share || !_share) return;
  _share.broadcastStroke(entry, draft);
}

// ── UI plumbing ──────────────────────────────────────────────────────
function setTool(entry, tool) {
  entry.tool = tool;
  entry.win.querySelectorAll('.paint-tool').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.tool === tool);
  });
  const canvas = entry.base;
  if (canvas) {
    canvas.classList.remove('tool-fill', 'tool-picker', 'tool-eraser');
    if (tool === 'fill')   canvas.classList.add('tool-fill');
    if (tool === 'picker') canvas.classList.add('tool-picker');
    if (tool === 'eraser') canvas.classList.add('tool-eraser');
  }
  setStatus(entry, toolLabel(entry));
}

function setSize(entry, size) {
  entry.size = size;
  entry.win.querySelectorAll('.paint-size').forEach((b) => {
    b.classList.toggle('is-active', Number(b.dataset.size) === size);
  });
}

function setFg(entry, hex) {
  entry.fg = hex;
  const el = entry.win?.querySelector('.paint-swatch-fg');
  if (el) el.style.background = hex;
}
function setBg(entry, hex) {
  entry.bg = hex;
  const el = entry.win?.querySelector('.paint-swatch-bg');
  if (el) el.style.background = hex;
}

function toolLabel(entry) {
  return {
    pencil: 'Pencil', brush: 'Brush', eraser: 'Eraser', fill: 'Fill',
    picker: 'Pick color', line: 'Line', rect: 'Rectangle', ellipse: 'Ellipse',
  }[entry.tool] || 'Paint';
}

function onKey(entry, e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey) {
    if (e.key === 'z' || e.key === 'Z') { undo(entry); return true; }
    return false;
  }
  if (e.altKey) return false;
  switch (e.key.toLowerCase()) {
    case 'p': setTool(entry, 'pencil');  return true;
    case 'b': setTool(entry, 'brush');   return true;
    case 'e': setTool(entry, 'eraser');  return true;
    case 'f': setTool(entry, 'fill');    return true;
    case 'k': setTool(entry, 'picker');  return true;
    case 'l': setTool(entry, 'line');    return true;
    case 'r': setTool(entry, 'rect');    return true;
    case 'o': setTool(entry, 'ellipse'); return true;
    case 'delete':
    case 'backspace': clearAll(entry); return true;
  }
  return false;
}

// ── Sharing ──────────────────────────────────────────────────────────
// Default board name. Stored across opens of the same window so the
// dialog repopulates with whatever you last typed.
const DEFAULT_SHARE_SLUG = 'main';
let lastShareSlug = DEFAULT_SHARE_SLUG;

async function onShareClick(entry) {
  if (entry.share) {
    const mod = await shareModule();
    await mod.stopSharing(entry);
    return;
  }
  openShareDialog(entry);
}

async function openShareDialog(entry) {
  // Utility window — same chrome convention as buddies prefs and the
  // properties panel: no minimize/maximize/task button so it acts like
  // a modal helper, not a regular app window.
  const dlg = await mountWindow({
    app: 'paint',
    title: 'Share Canvas',
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    noResize: true,
    minWidth: 280,
    body: () => loadTemplate('js/apps/paint/template.html', 'tpl-paint-share'),
  });
  if (!dlg.style.width) dlg.style.width = '320px';

  const input = dlg.querySelector('.paint-share-name');
  input.value = lastShareSlug;
  const close = () => closeWindow(dlg);

  dlg.querySelector('.paint-share-cancel').addEventListener('click', close);
  dlg.querySelector('.paint-share-go').addEventListener('click', async () => {
    // Slug shape mirrors Whiteboard's old convention: lowercase, hyphen-
    // separated, alphanumerics only — it goes straight into a Trystero
    // room name so anything exotic could land us in an unintended room.
    const v = input.value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    close();
    if (!v) return;
    lastShareSlug = v;
    await beginSharing(entry, v);
  });
  dlg.setKeyHandler?.((e) => {
    if (e.key === 'Enter')  { dlg.querySelector('.paint-share-go').click(); return true; }
    if (e.key === 'Escape') { close(); return true; }
    return false;
  });
  setTimeout(() => input.focus(), 50);
}

async function beginSharing(entry, slug) {
  // Flush any pending writes so the local file holds the pre-share
  // canvas — joining replaces the in-memory bitmap, but the file is
  // still there to reopen after Leave.
  flushSave(entry);

  // Normalize to a known canvas size so peers paint at the same coords.
  // The dimensions match the legacy Whiteboard board and keep a fresh
  // surface for everyone — easier than negotiating dims at join time.
  resizeCanvas(entry, 800, 500);
  entry.baseCtx.fillStyle = '#ffffff';
  entry.baseCtx.fillRect(0, 0, entry.base.width, entry.base.height);
  clearPreview(entry);
  // Force bg to white so the local eraser matches the shared wire color
  // (applyStroke hardcodes white for the 'eraser' tool).
  setBg(entry, '#ffffff');

  // Cursor overlay tracks the base dims and stays on top until Leave.
  entry.cursors.width = entry.base.width;
  entry.cursors.height = entry.base.height;
  entry.cursors.style.width = entry.base.width + 'px';
  entry.cursors.style.height = entry.base.height + 'px';
  entry.cursors.hidden = false;

  const mod = await shareModule();
  await mod.startSharing(entry, slug, {
    onStart: (s) => {
      setShareBtnState(entry, true);
      setShareInfo(entry, s, 1);
      mod.startCursorLoop(entry, entry.cursors);
    },
    onStop: () => {
      setShareBtnState(entry, false);
      setShareInfo(entry, null, 0);
      mod.stopCursorLoop(entry, entry.cursors);
      entry.cursors.hidden = true;
      // Resume saves now that the canvas is local again.
      scheduleSave(entry);
    },
    onMembersChange: (count) => setShareInfo(entry, slug, count),
    onRemoteStroke: () => {
      // Peer pixels landed — keep the undo stack stable (don't snapshot
      // remote work) but make sure we don't immediately overwrite the
      // local file with shared state. flushSave is already gated on
      // entry.share so nothing to do here.
    },
  });
}

function setShareBtnState(entry, on) {
  const btn = entry.win?.querySelector('.paint-share');
  if (!btn) return;
  btn.classList.toggle('is-active', on);
  btn.textContent = on ? 'Leave' : 'Share…';
}

function setShareInfo(entry, slug, count) {
  const info = entry.win?.querySelector('.paint-share-info');
  if (!info) return;
  if (!slug) { info.hidden = true; return; }
  info.hidden = false;
  const boardEl = info.querySelector('.paint-share-board');
  const memEl = info.querySelector('.paint-share-members');
  if (boardEl) boardEl.textContent = '#' + slug;
  if (memEl) memEl.textContent = `${count} here`;
}

// Flush pending writes when a Paint window closes (X button) so the
// latest pixels survive, then drop the entry — registry's maybeQuit
// sweep removes the cb-window, so a cached entry pointing at the
// detached element would silently no-op next time the user re-opened
// the same path.
busOn(TOPIC_BEFORE_CLOSE, (win) => {
  for (const [key, entry] of paintWindows) {
    if (entry.win === win) {
      if (entry.share && _share) _share.stopSharing(entry);
      flushSave(entry);
      paintWindows.delete(key);
      return;
    }
  }
});

// Last-window quit cleanup. maybeQuit fires when no Paint windows
// remain alive, so all entries are stale — drop them and any timers.
export function quit() {
  for (const entry of paintWindows.values()) {
    if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    if (entry.share && _share) { try { _share.stopSharing(entry); } catch {} }
  }
  paintWindows.clear();
}

// Flush every open Paint on page hide.
window.addEventListener('pagehide', () => {
  for (const entry of paintWindows.values()) flushSave(entry);
});

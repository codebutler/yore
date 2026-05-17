// Whiteboard app. Shared pixel-art canvas backed by Trystero peer-to-
// peer rooms — every completed stroke is broadcast to everyone else in
// the same board, and new joiners get a backfill of recent strokes.
//
// Reuses Paint's primitives (via paint/drawing.js + paint/palette.js)
// and Paint's two-canvas pattern (base = committed pixels, preview =
// rubber-band in-progress shape). The Paint app's local-only stroke
// path is replaced here with a "draw locally + broadcast on pointerup"
// flow that mirrors the apply path peers will use to render the
// stroke remotely.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { activateWindow } from '../../windows.js';
import { isTextInput } from '../../keyboard.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { buildPalette } from '../paint/palette.js';
import { stampLine, pickColorAt as pickColorAtCtx } from '../paint/drawing.js';
import { applyStroke, previewShape, newStrokeId } from './strokes.js';
import {
  joinBoard, leaveBoard, getCurrent, onBoardEvent, emit, getMembers,
  recordStroke, STROKE_BUFFER_CAP,
} from './net.js';
import { loadOrCreate as loadIdentity, current as currentIdentity } from '../../identity.js';
import { networkState } from '../../network/index.js';

const DEFAULT_BOARD = 'main';

const state = {
  tool: 'pencil',
  size: 1,
  color: '#000000',
  base: null,
  baseCtx: null,
  preview: null,
  previewCtx: null,
  // In-progress stroke being assembled while the pointer is down.
  draft: null,
  drawing: false,
  startX: 0, startY: 0,
  lastX: 0, lastY: 0,
  unsub: null,
  boardSlug: null,
  // Other peers' last-seen cursor positions. Keyed by pubkey; an entry
  // is dropped if no update arrives for CURSOR_STALE_MS so we don't
  // leave ghosts behind when someone goes idle or disconnects.
  cursors: new Map(), // pubkey → { x, y, name, ts }
  lastCursorSentAt: 0,
};

// Throttle cursor pulses to one every ~50ms. Roughly 20fps — smooth
// enough for live cursors, light enough to not flood Trystero on dense
// pointermove streams (mice can fire hundreds per second).
const CURSOR_THROTTLE_MS = 50;
const CURSOR_STALE_MS = 4000;
const CURSOR_COLORS = ['#e91e63', '#3f51b5', '#00bcd4', '#ff9800', '#9c27b0', '#4caf50', '#795548'];
function cursorColorFor(pubkey) {
  // Hash the pubkey down to a CURSOR_COLORS index so the same user gets
  // the same color from session to session.
  let h = 0;
  for (let i = 0; i < pubkey.length; i++) h = (h * 31 + pubkey.charCodeAt(i)) | 0;
  return CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length];
}

let win = null;

function whiteboardWin() { return win; }

export function isVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

let mountPromise = null;
function ensureMounted() {
  if (!mountPromise) mountPromise = init();
  return mountPromise;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(win);
  startCursorLoop();
  // Auto-join the default board on first open if we're not already in one.
  if (!getCurrent()) await switchTo(DEFAULT_BOARD);
}

export async function hide() {
  if (win) hideWindowGroup(win);
  // Cursors only matter while the window is visible — pause the rAF
  // loop on hide. Strokes still arrive and paint into the base canvas
  // in the background.
  stopCursorLoop();
}

// ── Board switching ─────────────────────────────────────────────────
async function switchTo(slug) {
  state.boardSlug = slug;
  setBoardName(slug);
  // Clear local canvas to start fresh; backfill will repopulate.
  state.baseCtx.fillStyle = '#ffffff';
  state.baseCtx.fillRect(0, 0, state.base.width, state.base.height);
  clearPreview();

  await loadIdentity(); // ensure pubkey exists for stroke-author tagging
  const board = await joinBoard(slug);
  wireBoardActions();

  // Announce presence so existing peers know we're here, and request
  // a backfill so we can catch up on history.
  await broadcastPresence();
  await requestBackfill();
  state.unsub = onBoardEvent(onBoardEvt);
}

function setBoardName(slug) {
  const el = win.querySelector('.whiteboard-board-name');
  if (el) el.textContent = '#' + slug;
}

function updateMembersDisplay() {
  const me = currentIdentity();
  const others = getMembers().filter(m => m.pubkey !== me.signingPubkey);
  const count = others.length + 1; // include self
  const el = win.querySelector('.whiteboard-members-count');
  if (el) el.textContent = String(count);
}

// ── Trystero action wiring ──────────────────────────────────────────
function wireBoardActions() {
  const board = getCurrent();
  const a = board.actions;

  a.recvStroke((stroke /*, peerId*/) => {
    if (!stroke || !stroke.tool) return;
    // Trystero doesn't echo our own sends back, but if the same pubkey
    // shows up (e.g. the user has two tabs open) we still want to apply
    // it — it's a "real" stroke from another instance. Dedupe by
    // strokeId so a backfill doesn't re-paint strokes we already have.
    if (board.strokes.some(s => s.strokeId === stroke.strokeId)) return;
    recordStroke(stroke);
    applyStroke(stroke, state.baseCtx);
  });

  a.recvPresence((p, peerId) => {
    if (!p || !p.pubkey) return;
    board.members.set(peerId, { pubkey: p.pubkey, screenName: p.screenName, ts: p.ts || Date.now() });
    emit('members');
  });

  a.recvCursor((c) => {
    if (!c || !c.pubkey) return;
    const me = currentIdentity();
    if (me && c.pubkey === me.signingPubkey) return; // ignore echo
    state.cursors.set(c.pubkey, {
      x: c.x | 0, y: c.y | 0,
      name: c.screenName || '',
      ts: Date.now(),
    });
  });

  a.recvBackfillReq(async (req, peerId) => {
    // Reply with the last STROKE_BUFFER_CAP strokes we've witnessed.
    if (!board.strokes.length) return;
    try {
      await a.sendBackfillResp({ strokes: board.strokes.slice(-STROKE_BUFFER_CAP) }, peerId);
    } catch (e) { console.warn('[Whiteboard] backfill reply failed', e); }
  });

  a.recvBackfillResp((resp) => {
    if (!resp || !Array.isArray(resp.strokes)) return;
    const seen = new Set(board.strokes.map(s => s.strokeId));
    for (const s of resp.strokes) {
      if (seen.has(s.strokeId)) continue;
      recordStroke(s);
      applyStroke(s, state.baseCtx);
    }
    emit('history-loaded');
  });
}

function onBoardEvt(event) {
  if (event === 'peer-join') {
    broadcastPresence();
  } else if (event === 'members') {
    updateMembersDisplay();
  }
}

async function broadcastPresence() {
  const board = getCurrent();
  if (!board) return;
  const id = currentIdentity();
  if (!id) return;
  try {
    await board.actions.sendPresence({
      pubkey: id.signingPubkey,
      screenName: id.screenName,
      ts: Date.now(),
    });
  } catch (e) { console.warn('[Whiteboard] presence send failed', e); }
}

async function requestBackfill() {
  const board = getCurrent();
  if (!board) return;
  const id = currentIdentity();
  try {
    await board.actions.sendBackfillReq({
      requesterPubkey: id.signingPubkey,
      ts: Date.now(),
    });
  } catch (e) { console.warn('[Whiteboard] backfill req failed', e); }
}

// Send our pointer position to the room — but no more often than every
// CURSOR_THROTTLE_MS so we don't flood Trystero with hundreds of
// pointermoves per second.
function maybeSendCursor(x, y) {
  const now = Date.now();
  if (now - state.lastCursorSentAt < CURSOR_THROTTLE_MS) return;
  const board = getCurrent();
  if (!board) return;
  const id = currentIdentity();
  if (!id) return;
  state.lastCursorSentAt = now;
  // Best-effort, unsigned — cursors are lossy by nature; a dropped
  // packet just shows a slightly stale dot for one tick.
  try {
    board.actions.sendCursor({
      pubkey: id.signingPubkey,
      screenName: id.screenName,
      x: x | 0, y: y | 0,
    });
  } catch (e) { /* ignore */ }
}

// rAF loop redrawing the cursor overlay layer. Owns ONLY the cursors —
// the base + preview canvases are untouched. Stale entries (no update
// in CURSOR_STALE_MS) drop out so a peer who disconnects doesn't leave
// a frozen marker on the canvas.
let cursorRafId = null;
function startCursorLoop() {
  if (cursorRafId) return;
  const tick = () => {
    cursorRafId = requestAnimationFrame(tick);
    renderCursors();
  };
  cursorRafId = requestAnimationFrame(tick);
}
function stopCursorLoop() {
  if (cursorRafId) cancelAnimationFrame(cursorRafId);
  cursorRafId = null;
}

function renderCursors() {
  const canvas = state.cursorLayer;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const now = Date.now();
  for (const [pubkey, c] of state.cursors) {
    if (now - c.ts > CURSOR_STALE_MS) {
      state.cursors.delete(pubkey);
      continue;
    }
    const color = cursorColorFor(pubkey);
    // Tiny arrow at (x,y) + name label tucked to the lower-right.
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + 10, c.y + 4);
    ctx.lineTo(c.x + 4, c.y + 10);
    ctx.closePath();
    ctx.fill();
    if (c.name) {
      ctx.font = '11px VT323, monospace';
      ctx.textBaseline = 'top';
      const w = ctx.measureText(c.name).width + 6;
      ctx.fillStyle = color;
      ctx.fillRect(c.x + 10, c.y + 10, w, 14);
      ctx.fillStyle = 'white';
      ctx.fillText(c.name, c.x + 13, c.y + 12);
    }
  }
}

// ── Drawing — local + broadcast on commit ───────────────────────────
function px(e) {
  const r = state.base.getBoundingClientRect();
  return {
    x: Math.floor((e.clientX - r.left) * state.base.width / r.width),
    y: Math.floor((e.clientY - r.top)  * state.base.height / r.height),
  };
}
function clearPreview() {
  state.previewCtx.clearRect(0, 0, state.preview.width, state.preview.height);
}

function onPointerDown(e) {
  if (e.button !== 0) return;
  state.base.setPointerCapture(e.pointerId);
  state.drawing = true;
  const { x, y } = px(e);
  state.startX = state.lastX = x;
  state.startY = state.lastY = y;

  const id = currentIdentity();
  const draft = {
    strokeId: newStrokeId(),
    fromPubkey: id?.signingPubkey,
    fromName: id?.screenName,
    ts: Date.now(),
    tool: state.tool,
    color: state.color,
    size: state.tool === 'pencil' ? 1 : state.size,
  };

  if (state.tool === 'picker') {
    state.color = pickColorAtCtx(state.baseCtx, x, y);
    syncFgSwatch();
    state.drawing = false;
    return;
  }
  if (state.tool === 'fill') {
    draft.point = { x, y };
    commitStroke(draft);
    state.drawing = false;
    return;
  }
  if (state.tool === 'pencil' || state.tool === 'brush' || state.tool === 'eraser') {
    draft.points = [{ x, y }];
    state.draft = draft;
    // Stamp the starting pixel locally so a quick tap leaves a dot.
    const color = state.tool === 'eraser' ? '#ffffff' : state.color;
    const size = state.tool === 'pencil' ? 1 : state.size;
    stampLine(state.baseCtx, x, y, x, y, color, size);
    return;
  }
  if (state.tool === 'line' || state.tool === 'rect' || state.tool === 'ellipse') {
    draft.start = { x, y };
    draft.end = { x, y };
    state.draft = draft;
    return;
  }
}

function onPointerMove(e) {
  const { x, y } = px(e);
  setStatus(`${toolLabel()} · ${x},${y}`);
  maybeSendCursor(x, y);
  if (!state.drawing || !state.draft) return;
  const draft = state.draft;

  if (draft.tool === 'pencil' || draft.tool === 'brush' || draft.tool === 'eraser') {
    draft.points.push({ x, y });
    const color = draft.tool === 'eraser' ? '#ffffff' : draft.color;
    stampLine(state.baseCtx, state.lastX, state.lastY, x, y, color, draft.size);
    state.lastX = x;
    state.lastY = y;
    return;
  }
  if (draft.tool === 'line' || draft.tool === 'rect' || draft.tool === 'ellipse') {
    draft.end = { x, y };
    previewShape(state.previewCtx, draft.tool, draft.start, draft.end, draft.color, draft.size);
  }
}

function onPointerUp(e) {
  if (!state.drawing) return;
  state.drawing = false;
  state.base.releasePointerCapture?.(e.pointerId);
  const draft = state.draft;
  state.draft = null;
  if (!draft) return;

  // For shape tools, commit the preview into the base canvas.
  if (draft.tool === 'line' || draft.tool === 'rect' || draft.tool === 'ellipse') {
    state.baseCtx.drawImage(state.preview, 0, 0);
    clearPreview();
  }
  commitStroke(draft);
}

// Broadcast + record. Local pixels are already painted by the time we
// get here for stroke tools; for shape tools we composited the preview
// onto the base in onPointerUp. Either way, peers will replay the
// stroke via applyStroke on their canvas.
async function commitStroke(stroke) {
  recordStroke(stroke);
  const board = getCurrent();
  if (!board) return;
  // For `fill` and `clear`, the local apply hasn't happened yet — do it
  // now so the local user sees the change immediately.
  if (stroke.tool === 'fill' || stroke.tool === 'clear') {
    applyStroke(stroke, state.baseCtx);
  }
  try { await board.actions.sendStroke(stroke); }
  catch (e) { console.warn('[Whiteboard] stroke send failed', e); }
}

async function clearBoard() {
  if (!confirm('Clear the board for everyone in this room?')) return;
  const id = currentIdentity();
  const stroke = {
    strokeId: newStrokeId(),
    fromPubkey: id?.signingPubkey,
    fromName: id?.screenName,
    ts: Date.now(),
    tool: 'clear',
    color: '#ffffff',
    size: 1,
  };
  commitStroke(stroke);
}

// ── UI plumbing ─────────────────────────────────────────────────────
function setStatus(text) {
  const el = win.querySelector('#whiteboard-status');
  if (el) el.textContent = text;
}

function toolLabel() {
  return {
    pencil: 'Pencil', brush: 'Brush', eraser: 'Eraser', fill: 'Fill',
    picker: 'Pick color', line: 'Line', rect: 'Rectangle', ellipse: 'Ellipse',
  }[state.tool] || 'Whiteboard';
}

function setTool(tool) {
  state.tool = tool;
  win.querySelectorAll('.whiteboard-tool').forEach(b => {
    b.classList.toggle('is-active', b.dataset.tool === tool);
  });
  setStatus(toolLabel());
}

function setSize(size) {
  state.size = size;
  win.querySelectorAll('.whiteboard-size').forEach(b => {
    b.classList.toggle('is-active', Number(b.dataset.size) === size);
  });
}

function setFg(hex) {
  state.color = hex;
  syncFgSwatch();
}

function syncFgSwatch() {
  const el = win.querySelector('#whiteboard-swatch-fg');
  if (el) el.style.background = state.color;
}

function onKey(e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  switch (e.key.toLowerCase()) {
    case 'p': setTool('pencil');  return true;
    case 'b': setTool('brush');   return true;
    case 'e': setTool('eraser');  return true;
    case 'f': setTool('fill');    return true;
    case 'l': setTool('line');    return true;
    case 'r': setTool('rect');    return true;
    case 'o': setTool('ellipse'); return true;
  }
  return false;
}

async function openSwitchDialog() {
  const frag = await loadTemplate('js/apps/whiteboard/template.html', 'tpl-whiteboard-switch');
  const root = frag.querySelector('.whiteboard-switch-dialog');
  document.body.appendChild(root);
  const input = root.querySelector('.whiteboard-switch-name');
  input.value = state.boardSlug || DEFAULT_BOARD;
  const cleanup = () => root.remove();
  root.querySelector('.whiteboard-switch-cancel').addEventListener('click', cleanup);
  root.querySelector('.whiteboard-switch-go').addEventListener('click', async () => {
    const v = input.value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    cleanup();
    if (v && v !== state.boardSlug) await switchTo(v);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') root.querySelector('.whiteboard-switch-go').click();
    else if (e.key === 'Escape') cleanup();
  });
  setTimeout(() => input.focus(), 50);
}

export async function init() {
  win = await mountApp({
    app: 'whiteboard',
    title: 'Whiteboard',
    minimized: true,
    body: () => loadTemplate('js/apps/whiteboard/template.html', 'tpl-whiteboard'),
  });
  win.style.width = '900px';
  win.style.height = '640px';

  state.base = win.querySelector('#whiteboard-base');
  state.baseCtx = state.base.getContext('2d');
  state.preview = win.querySelector('#whiteboard-preview');
  state.previewCtx = state.preview.getContext('2d');
  state.cursorLayer = win.querySelector('#whiteboard-cursors');
  state.baseCtx.imageSmoothingEnabled = false;
  state.previewCtx.imageSmoothingEnabled = false;
  state.cursorLayer.getContext('2d').imageSmoothingEnabled = false;
  state.baseCtx.fillStyle = '#ffffff';
  state.baseCtx.fillRect(0, 0, state.base.width, state.base.height);

  // Tools
  win.querySelector('.whiteboard-tools').addEventListener('click', (e) => {
    const b = e.target.closest('.whiteboard-tool');
    if (!b) return;
    activateWindow(win);
    setTool(b.dataset.tool);
  });
  // Sizes
  win.querySelector('#whiteboard-sizes').addEventListener('click', (e) => {
    const b = e.target.closest('.whiteboard-size');
    if (!b) return;
    activateWindow(win);
    setSize(Number(b.dataset.size));
  });
  // Palette
  const palette = win.querySelector('#whiteboard-palette');
  buildPalette(palette);
  palette.addEventListener('mousedown', (e) => {
    const b = e.target.closest('button[data-color]');
    if (!b) return;
    e.preventDefault();
    activateWindow(win);
    setFg(b.dataset.color);
  });
  palette.addEventListener('contextmenu', (e) => e.preventDefault());

  // Clear
  win.querySelector('.whiteboard-clear').addEventListener('click', clearBoard);
  // Switch dialog
  win.querySelector('.whiteboard-switch').addEventListener('click', openSwitchDialog);

  // Canvas drawing — listeners on preview canvas (stacked on top) so the
  // preview catches the events; we read coords against base which is the
  // same size.
  const target = state.preview;
  target.addEventListener('pointerdown', (e) => { activateWindow(win); onPointerDown(e); });
  target.addEventListener('pointermove', onPointerMove);
  target.addEventListener('pointerup',   onPointerUp);
  target.addEventListener('pointercancel', onPointerUp);
  target.addEventListener('contextmenu', (e) => e.preventDefault());

  win.setKeyHandler(onKey);
  setTool('pencil');
  setSize(1);
  syncFgSwatch();
  setStatus('Pencil · 800 × 500');
}

// If the network service drops out from under us (tray Disconnect, or a
// future feature), bail from the current board so we don't keep firing
// strokes into a dead Trystero room. Re-opening the whiteboard or
// switching boards will redial via ensureOnline() inside joinBoard().
networkState.on((next, prev) => {
  if (prev === undefined) return;
  if (prev === 'online' && next !== 'online' && getCurrent()) {
    leaveBoard();
    setStatus('Network disconnected');
  }
});

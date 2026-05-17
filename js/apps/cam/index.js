// Cam — webcam piped through a selectable retro filter (see filters.js).
// Single-instance window. The output canvas is the same regardless of
// filter; each filter is just a render function we call once per tick.
//
// The camera stream is acquired on first show() (user gesture, so the
// browser prompt fires) and released whenever the window goes
// minimized/closed — keeps the hardware indicator honest.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { write as vfsWrite, stat as vfsStat } from '../../vfs/index.js';
import { FILTERS, applyNoBg } from './filters.js';
import * as seg from './segmenter.js';
import { openMenu, closeAllMenus } from '../../menu.js';

const SNAP_DIR = '/Home/Desktop';
const FRAME_INTERVAL_MS = 1000 / 18;
const DEFAULT_FILTER_ID = 'ascii';

let cam = null;
let mountPromise = null;

function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

export function isVisible() {
  return !!(cam && cam.win && isWinVisible(cam.win));
}

export async function show() {
  await ensureWindow();
  showWindowGroup(cam.win);
  await startStream();
  startLoop();
}

export function hide() {
  if (cam?.win) hideWindowGroup(cam.win);
  stopLoop();
  stopStream();
}

async function ensureWindow() {
  if (cam) return mountPromise;
  cam = {
    win: null, view: null, canvas: null, ctx: null, video: null,
    status: null, filterLabel: null,
    sampler: null, samplerCtx: null,
    stream: null, detail: 96, fps: 0, lastFrameAt: 0,
    timerId: null,
    filterIdx: Math.max(0, FILTERS.findIndex((f) => f.id === DEFAULT_FILTER_ID)),
    noBg: false,
  };
  mountPromise = build();
  return mountPromise;
}

async function build() {
  cam.win = await mountApp({
    app: 'cam',
    title: 'Cam',
    label: 'CAM',
    minimized: true,
    noMaximize: true,
    body: () => loadTemplate('js/apps/cam/template.html', 'tpl-cam'),
  });

  const win = cam.win;
  cam.view        = win.querySelector('.cam-view');
  cam.canvas      = win.querySelector('.cam-canvas');
  cam.ctx         = cam.canvas.getContext('2d');
  cam.video       = win.querySelector('.cam-video');
  cam.status      = win.querySelector('.cam-status');
  cam.filterBtn   = win.querySelector('.cam-filter');
  cam.filterLabel = win.querySelector('.cam-filter-label');

  const samplerCanvas = document.createElement('canvas');
  cam.sampler = { canvas: samplerCanvas, ctx: samplerCanvas.getContext('2d', { willReadFrequently: true }) };

  win.querySelector('.cam-toolbar').addEventListener('click', (e) => {
    const b = e.target.closest('.cam-btn');
    if (!b) return;
    if (b.dataset.act === 'open-filter') openFilterMenu();
    if (b.dataset.act === 'snapshot') snapshot();
  });

  const range = win.querySelector('.cam-density input[type="range"]');
  range.addEventListener('input', () => {
    cam.detail = Number(range.value) || 96;
  });

  applyFilterChrome();
  setStatus('CAMERA OFF');
}

// ── Stream lifecycle ────────────────────────────────────────────────

async function startStream() {
  if (cam.stream) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    setNoSignal('NO CAMERA API');
    return;
  }
  try {
    cam.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 320 }, height: { ideal: 240 } },
      audio: false,
    });
    cam.video.srcObject = cam.stream;
    await new Promise((resolve) => {
      if (cam.video.readyState >= 2) return resolve();
      cam.video.addEventListener('loadeddata', resolve, { once: true });
    });
    try { await cam.video.play(); } catch { /* overlay handles surfacing */ }
    clearNoSignal();
    syncSegmenter();
  } catch (err) {
    console.warn('[cam] getUserMedia failed:', err);
    const reason = err?.name === 'NotAllowedError' ? 'PERMISSION DENIED'
                 : err?.name === 'NotFoundError'   ? 'NO CAMERA FOUND'
                 : 'NO SIGNAL';
    setNoSignal(reason);
  }
}

function stopStream() {
  if (!cam) return;
  if (cam.stream) {
    for (const t of cam.stream.getTracks()) t.stop();
    cam.stream = null;
  }
  if (cam.video) cam.video.srcObject = null;
  seg.stop();
  setStatus('CAMERA OFF');
}

function setNoSignal(msg) {
  cam.view.dataset.state = 'no-signal';
  const msgEl = cam.view.querySelector('.cam-overlay-msg');
  if (msgEl) msgEl.textContent = msg;
  setStatus(msg);
}

function clearNoSignal() {
  delete cam.view.dataset.state;
}

// ── Render loop ─────────────────────────────────────────────────────

function startLoop() {
  if (cam.timerId) return;
  cam.timerId = setInterval(tick, FRAME_INTERVAL_MS);
}

function stopLoop() {
  if (!cam) return;
  if (cam.timerId) { clearInterval(cam.timerId); cam.timerId = null; }
}

function currentFilter() {
  return FILTERS[cam.filterIdx];
}

function tick() {
  if (!cam || !cam.win || !isWinVisible(cam.win)) return;
  if (!cam.stream || !cam.video.videoWidth) return;
  const filter = currentFilter();
  const out = { canvas: cam.canvas, ctx: cam.ctx };
  try {
    filter.render(out, cam.sampler, cam.video, cam.detail);
  } catch (err) {
    console.warn('[cam] filter render failed:', filter.id, err);
  }
  if (cam.noBg) {
    const mask = seg.getMask();
    if (mask) {
      try { applyNoBg(out, mask); }
      catch (err) { console.warn('[cam] no-bg composite failed:', err); }
    }
  }
  updateFps();
  const tag = cam.noBg
    ? (seg.getMask() ? 'NO BG · ' : 'NO BG LOADING · ')
    : '';
  setStatus(`${tag}${cam.canvas.width}×${cam.canvas.height} · ${cam.fps}fps`);
}

function updateFps() {
  const now = performance.now();
  if (cam.lastFrameAt) {
    const dt = now - cam.lastFrameAt;
    if (dt > 0) {
      const inst = 1000 / dt;
      cam.fps = Math.round(cam.fps ? cam.fps * 0.8 + inst * 0.2 : inst);
    }
  }
  cam.lastFrameAt = now;
}

function setStatus(msg) {
  if (cam?.status) cam.status.textContent = msg;
}

// ── Controls ────────────────────────────────────────────────────────

function selectFilter(idx) {
  cam.filterIdx = idx;
  applyFilterChrome();
  // Force an immediate redraw so the user sees the change before the
  // next tick.
  if (cam.stream && cam.video.videoWidth) tick();
}

function openFilterMenu() {
  const btn = cam.filterBtn;
  if (!btn) return;
  // Toggle: a second click on the trigger closes the open menu.
  if (btn.getAttribute('aria-expanded') === 'true') { closeAllMenus(); return; }
  const r = btn.getBoundingClientRect();
  btn.setAttribute('aria-expanded', 'true');
  const items = FILTERS.map((f, i) => ({
    label: f.label,
    indicator: 'radio',
    current: i === cam.filterIdx,
    action: () => selectFilter(i),
  }));
  items.push({ separator: true });
  items.push({
    label: 'NO BG',
    indicator: 'check',
    current: cam.noBg,
    action: () => toggleNoBg(),
  });
  openMenu({
    x: r.left,
    y: r.bottom,
    items,
    onClose: () => btn.removeAttribute('aria-expanded'),
  });
}

function toggleNoBg() {
  cam.noBg = !cam.noBg;
  syncSegmenter();
  if (cam.stream && cam.video.videoWidth) tick();
}

function syncSegmenter() {
  if (cam.noBg && cam.stream) seg.start(cam.video);
  else if (seg.isActive()) seg.stop();
}

function applyFilterChrome() {
  const f = currentFilter();
  if (cam.filterLabel) cam.filterLabel.textContent = f.label;
  if (f.pixelated) cam.view.setAttribute('data-pixelated', '');
  else cam.view.removeAttribute('data-pixelated');
}

// ── Snapshot ────────────────────────────────────────────────────────

async function snapshot() {
  if (!cam.stream || !cam.video.videoWidth) {
    setStatus('NO SIGNAL — CAN’T SNAP');
    return;
  }
  // Make sure the canvas has the current frame before grabbing bytes —
  // tick() runs at 18fps, so we may be up to ~55ms stale otherwise.
  tick();
  const stamp = timestampName();
  const filePath = await uniquePath(`${SNAP_DIR}/Snap-${stamp}.jpg`);
  const body = cam.canvas.toDataURL('image/jpeg', 0.9);
  await vfsWrite(filePath, { type: 'image', creator: 'paint', body });
  setStatus(`SAVED ${pathBase(filePath)}`);
}

async function uniquePath(path) {
  const existing = await vfsStat(path).catch(() => null);
  if (!existing) return path;
  const dot = path.lastIndexOf('.');
  const base = dot > 0 ? path.slice(0, dot) : path;
  const ext  = dot > 0 ? path.slice(dot) : '';
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base}-${i}${ext}`;
    const hit = await vfsStat(candidate).catch(() => null);
    if (!hit) return candidate;
  }
  return path;
}

function pathBase(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}

function timestampName() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ── Lifecycle hooks ────────────────────────────────────────────────

busOn(TOPIC_BEFORE_CLOSE, (win) => {
  if (cam?.win === win) {
    stopLoop();
    stopStream();
  }
});

window.addEventListener('pagehide', () => {
  stopLoop();
  stopStream();
});

export function quit() {
  stopLoop();
  stopStream();
  cam = null;
  mountPromise = null;
}

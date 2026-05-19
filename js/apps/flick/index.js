// Flick — ASCII cinema. V1 plays Simon Jansen's "asciimation" frame
// format (Star Wars and friends) in a green-on-black CRT window. Other
// formats (.cast, .ttyrec, animated .ans) will slot in alongside as
// new parsers behind the same playback shell.
//
// Single-instance window. Opening another movie from Filer retargets
// the existing window rather than spawning a duplicate — same pattern
// as Player's main window.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { parseAsciimation, totalDurationMs, TICK_MS, FRAME_ROWS } from './asciimation.js';
import { createSeekBar } from '../../components/seek-bar.js';
import { storage } from '../../app-state.js';

// Canonical ASCIImation viewport. Jansen's original player ran at a
// fixed 67×13 grid; locking the on-screen <pre> to those dimensions
// keeps content perfectly centered across frames whose lines vary in
// width (the auto-sized pre would otherwise jitter left/right as
// shorter shots took the stage).
const FRAME_COLS = 67;
const PROGRESS_MODE_KEY = 'cb-flick-progress-mode'; // 'time' | 'frames'

let f = null;          // singleton state
let mountPromise = null;

const DEFAULT_TITLE = 'Star Wars';
const DEFAULT_FILE  = 'movies/starwars';
const DEFAULT_FORMAT = 'asciimation';

function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

export function isVisible() {
  return !!(f && f.win && isWinVisible(f.win));
}

export async function show() {
  await ensureWindow();
  showWindowGroup(f.win);
  if (!f.frames && !f.loading) loadMovie({
    file: DEFAULT_FILE, title: DEFAULT_TITLE, format: DEFAULT_FORMAT,
  });
}

export function hide() {
  if (f?.win) hideWindowGroup(f.win);
  stopPlayback();
}

export function openFile(entry) {
  if (!entry?.file) return;
  show().then(() => loadMovie({
    file: entry.file,
    title: entry.title || entry.name || 'Movie',
    format: entry.format || 'asciimation',
  }));
}

async function ensureWindow() {
  if (f) return mountPromise;
  f = {
    win: null, stage: null, screen: null, playBtn: null,
    progressEl: null, seek: null,
    frames: null, totalMs: 0,
    currentTitle: null, currentFile: null,
    idx: 0, playing: false, loading: false,
    wasPlayingBeforeScrub: false,
    timerId: null, lastFrameAt: 0,
    progressMode: storage.get(PROGRESS_MODE_KEY, 'time') === 'frames' ? 'frames' : 'time',
  };
  mountPromise = build();
  return mountPromise;
}

async function build() {
  f.win = await mountApp({
    app: 'flick',
    title: 'Flick',
    label: 'Flick',
    minimized: true,
    body: () => loadTemplate('js/apps/flick/template.html', 'tpl-flick'),
  });

  const win = f.win;
  f.stage      = win.querySelector('.flick-stage');
  f.screen     = win.querySelector('.flick-screen');
  f.playBtn    = win.querySelector('[data-act="play"]');
  f.progressEl = win.querySelector('.flick-progress');

  f.seek = createSeekBar({
    ariaLabel: 'Seek',
    onScrubStart() {
      f.wasPlayingBeforeScrub = f.playing;
      if (f.playing) pause();
    },
    onScrub(v) {
      if (!f.frames) return;
      f.idx = v;
      renderFrame(v);
      updateProgress();
    },
    onScrubEnd() {
      if (f.wasPlayingBeforeScrub) play();
    },
  });
  win.querySelector('.flick-seek-slot').appendChild(f.seek.el);

  win.querySelector('.flick-transport').addEventListener('click', (e) => {
    const b = e.target.closest('.flick-btn');
    if (!b) return;
    if (b.dataset.act === 'play')    togglePlay();
    if (b.dataset.act === 'restart') restart();
  });

  f.progressEl.title = 'Click to toggle time / frames';
  f.progressEl.addEventListener('click', toggleProgressMode);
  win.setKeyHandler((e) => {
    if (e.type !== 'keydown') return;
    if (e.key === ' ') { togglePlay(); e.preventDefault(); }
    if (e.key === 'Home') { restart(); e.preventDefault(); }
  });

  // Refit the font when the stage resizes (window drag, dock change).
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => fitFont()).observe(f.stage);
  }

  setMessage('NO MOVIE LOADED');
}

// ── Loading ─────────────────────────────────────────────────────────

async function loadMovie({ file, title, format }) {
  if (file === f.currentFile && f.frames) {
    restart();
    return;
  }
  stopPlayback();
  f.loading = true;
  f.currentFile = file;
  f.currentTitle = title;
  setWindowTitle(title);
  setMessage('LOADING…');
  try {
    const res = await fetch(file);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    if (format !== 'asciimation') {
      throw new Error(`unsupported movie format: ${format}`);
    }
    f.frames = parseAsciimation(text);
    if (!f.frames.length) throw new Error('no frames parsed');
    f.totalMs = totalDurationMs(f.frames);
    f.idx = 0;
    f.seek.setMax(f.frames.length - 1);
    f.seek.setValue(0);
    renderFrame(0);
    fitFont();
    updateProgress();
    play();
  } catch (err) {
    console.error('[flick] load failed:', err);
    f.frames = null;
    f.seek.setMax(0);
    setMessage('LOAD FAILED — ' + (err.message || 'unknown'));
  } finally {
    f.loading = false;
  }
}

function setWindowTitle(title) {
  if (!f.win) return;
  const label = title || 'Flick';
  f.win.setAttribute('label', label);
  const el = f.win.querySelector('.cb-title');
  if (el?.firstChild) el.firstChild.nodeValue = label;
}

// ── Playback ────────────────────────────────────────────────────────

function play() {
  if (!f.frames || f.frames.length === 0) return;
  f.playing = true;
  setPlayIcon(true);
  scheduleNext();
}

function pause() {
  f.playing = false;
  setPlayIcon(false);
  if (f.timerId) { clearTimeout(f.timerId); f.timerId = null; }
}

function togglePlay() {
  if (!f.frames) return;
  if (f.playing) pause();
  else play();
}

function restart() {
  if (!f.frames) return;
  pause();
  f.idx = 0;
  renderFrame(0);
  f.seek.setValue(0);
  updateProgress();
  play();
}

function stopPlayback() {
  if (!f) return;
  if (f.timerId) { clearTimeout(f.timerId); f.timerId = null; }
  f.playing = false;
  setPlayIcon(false);
}

function scheduleNext() {
  if (!f.playing || !f.frames) return;
  const frame = f.frames[f.idx];
  const dwell = frame.delay * TICK_MS;
  f.timerId = setTimeout(() => {
    f.idx = (f.idx + 1) % f.frames.length;
    renderFrame(f.idx);
    f.seek.setValue(f.idx);
    updateProgress();
    scheduleNext();
  }, dwell);
}

// ── Render ──────────────────────────────────────────────────────────

function renderFrame(i) {
  if (!f.screen || !f.frames) return;
  f.screen.textContent = f.frames[i].body;
}

function setMessage(msg) {
  if (f.screen) f.screen.textContent = msg;
}

function setPlayIcon(playing) {
  if (!f.playBtn) return;
  f.playBtn.classList.toggle('is-playing', playing);
  const icon = f.playBtn.querySelector('.flick-play-icon');
  if (icon) icon.className = 'flick-play-icon px-icon ' + (playing ? 'px-pause' : 'px-play');
}

function updateProgress() {
  if (!f.progressEl || !f.frames) return;
  if (f.progressMode === 'frames') {
    f.progressEl.textContent = `${f.idx + 1} / ${f.frames.length}`;
  } else {
    const cur = f.frames[f.idx].startMs;
    f.progressEl.textContent = `${formatTime(cur)} / ${formatTime(f.totalMs)}`;
  }
}

function toggleProgressMode() {
  f.progressMode = f.progressMode === 'time' ? 'frames' : 'time';
  storage.set(PROGRESS_MODE_KEY, f.progressMode);
  updateProgress();
}

function formatTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// Pick the largest font size that fits the canonical 67 × 13 frame box
// into the stage, and lock the <pre>'s width to that box. Without the
// explicit width, the pre would shrink to its widest per-frame line and
// "centered" content would jitter horizontally between shots.
function fitFont() {
  // The ResizeObserver keeps firing after the window's been torn down
  // (f reset to null by quit()), so guard the singleton too.
  if (!f || !f.stage || !f.screen) return;
  const box = f.stage.getBoundingClientRect();
  if (!box.width || !box.height) return;
  // Monospace cell is roughly 0.6em × 1.0em. Reserve a small margin.
  const sizeByW = (box.width  - 16) / (FRAME_COLS * 0.60);
  const sizeByH = (box.height - 16) / (FRAME_ROWS * 1.00);
  const px = Math.max(6, Math.min(28, Math.floor(Math.min(sizeByW, sizeByH))));
  f.screen.style.fontSize = px + 'px';
  f.screen.style.width = Math.round(FRAME_COLS * px * 0.60) + 'px';
}

// ── Lifecycle ──────────────────────────────────────────────────────

busOn(TOPIC_BEFORE_CLOSE, (win) => {
  if (f?.win === win) stopPlayback();
});

window.addEventListener('pagehide', () => {
  if (f) stopPlayback();
});

export function quit() {
  stopPlayback();
  f = null;
  mountPromise = null;
}

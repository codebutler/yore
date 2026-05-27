// Groove — drum-machine step sequencer. 8 voices × 16 sixteenth-notes,
// scheduled via the standard Chris-Wilson lookahead pattern so timing
// stays sample-accurate even when the main thread stutters: a setInterval
// runs every 25ms, looks 100ms ahead, and queues any step boundaries that
// fall inside that window at exact audioCtx.currentTime values.
//
// Synth keyboard and MIDI in/out are intentionally not in this MVP —
// shipping the drums first so the foundation (transport, scheduler, grid
// UI, voice library) is exercised before layering more on.

import { importCss } from '../../css-import.js';
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, './style.css');

import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { mountWindow } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { ensureAudio, getAudioCtx, getMasterGain } from '../../audio.js';
import { storage } from '../../app-state.js';
import { VOICES } from './drums.js';

const STEP_COUNT = 16;
const LOOKAHEAD_MS = 25;       // scheduler tick interval
const SCHEDULE_AHEAD_S = 0.1;  // how far ahead we queue (100ms)
const STORAGE_KEY = 'cb-groove-state';

let g = null;        // singleton state
let mountPromise = null;

function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

export function isVisible() {
  return !!(g && g.win && isWinVisible(g.win));
}

export async function show() {
  await ensureWindow();
  showWindowGroup(g.win);
}

export function hide() {
  if (g?.win) hideWindowGroup(g.win);
}

async function ensureWindow() {
  if (g) return mountPromise;
  const saved = loadState();
  g = {
    win: null, grid: null, playBtn: null, bpmInput: null, readout: null,
    cells: [],                 // [voiceIdx][stepIdx] → cell element
    pattern: saved.pattern,    // [voiceIdx][stepIdx] → bool
    bpm: saved.bpm,
    playing: false,
    currentStep: 0,
    nextNoteTime: 0,
    schedTimer: null,
    uiTimer: null,             // rAF id for playhead repaint
  };
  mountPromise = build();
  return mountPromise;
}

async function build() {
  g.win = await mountWindow({
    app: 'groove',
    title: 'Groove',
    label: 'Groove',
    minimized: true,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate('js/apps/groove/template.html', 'tpl-groove'),
  });

  const win = g.win;
  const root = /** @type {any} */ (win.$root);
  g.grid     = root.querySelector('.groove-grid');
  g.playBtn  = root.querySelector('cb-tool-button[act="play"]');
  g.bpmInput = root.querySelector('.groove-bpm input');
  g.readout  = root.querySelector('.groove-step-readout');

  g.bpmInput.value = g.bpm;

  buildGrid();

  root.querySelector('.groove-toolbar').addEventListener('toolbar-action', (e) => {
    if (e.detail.act === 'play')  togglePlay();
    if (e.detail.act === 'clear') clearPattern();
  });
  g.bpmInput.addEventListener('input', () => {
    const v = clampBpm(Number(g.bpmInput.value));
    g.bpm = v;
    saveState();
  });
  g.bpmInput.addEventListener('change', () => {
    g.bpmInput.value = g.bpm;
  });

  win.setKeyHandler((e) => onKey(e));
}

function onKey(e) {
  if (e.type !== 'keydown') return;
  if (e.key === ' ') { togglePlay(); e.preventDefault(); }
}

// ── Grid ────────────────────────────────────────────────────────────

function buildGrid() {
  g.grid.replaceChildren();
  g.cells = [];
  for (let v = 0; v < VOICES.length; v++) {
    const label = document.createElement('div');
    label.className = 'groove-row-label';
    label.textContent = VOICES[v].label;
    g.grid.appendChild(label);

    const row = [];
    for (let s = 0; s < STEP_COUNT; s++) {
      const cell = document.createElement('div');
      cell.className = 'groove-cell';
      cell.dataset.voice = String(v);
      cell.dataset.step = String(s);
      cell.dataset.beat = (s % 4 === 0) ? '1' : '0';
      if (g.pattern[v][s]) cell.classList.add('is-on');
      cell.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        toggleStep(v, s);
        e.preventDefault();
      });
      row.push(cell);
      g.grid.appendChild(cell);
    }
    g.cells.push(row);
  }
}

function toggleStep(v, s) {
  const on = !g.pattern[v][s];
  g.pattern[v][s] = on;
  g.cells[v][s].classList.toggle('is-on', on);
  saveState();
  // Audition the voice when turning it on — instant feedback while the
  // transport isn't running, otherwise rely on the next step trigger.
  if (on && !g.playing) {
    ensureAudio();
    VOICES[v].play(getAudioCtx(), getMasterGain(), getAudioCtx().currentTime, 1);
  }
}

function clearPattern() {
  for (let v = 0; v < VOICES.length; v++) {
    for (let s = 0; s < STEP_COUNT; s++) {
      g.pattern[v][s] = false;
      g.cells[v][s].classList.remove('is-on');
    }
  }
  saveState();
}

// ── Transport / scheduler ──────────────────────────────────────────

function secondsPerStep() {
  // 16th-notes: a quarter note is 60/BPM seconds; sixteenth = /4.
  return 60 / Math.max(1, g.bpm) / 4;
}

function togglePlay() {
  if (g.playing) stop();
  else start();
}

function start() {
  ensureAudio();
  const ctx = getAudioCtx();
  if (ctx.state === 'suspended') ctx.resume();
  g.playing = true;
  g.currentStep = 0;
  g.nextNoteTime = ctx.currentTime + 0.05;
  g.playBtn.classList.add('is-playing');
  g.playBtn.querySelector('.groove-play-icon').className = 'groove-play-icon px-icon px-stop';
  g.schedTimer = setInterval(scheduler, LOOKAHEAD_MS);
  startPlayheadLoop();
}

function stop() {
  g.playing = false;
  if (g.schedTimer) { clearInterval(g.schedTimer); g.schedTimer = null; }
  if (g.uiTimer) { cancelAnimationFrame(g.uiTimer); g.uiTimer = null; }
  g.playBtn.classList.remove('is-playing');
  g.playBtn.querySelector('.groove-play-icon').className = 'groove-play-icon px-icon px-play';
  // Clear playhead highlight.
  for (const row of g.cells) for (const c of row) c.classList.remove('is-current');
  if (g.readout) g.readout.textContent = '1/16';
}

function scheduler() {
  const ctx = getAudioCtx();
  if (!ctx) return;
  const horizon = ctx.currentTime + SCHEDULE_AHEAD_S;
  while (g.nextNoteTime < horizon) {
    scheduleStep(g.currentStep, g.nextNoteTime);
    g.nextNoteTime += secondsPerStep();
    g.currentStep = (g.currentStep + 1) % STEP_COUNT;
  }
}

function scheduleStep(step, when) {
  const dest = getMasterGain();
  const ctx = getAudioCtx();
  for (let v = 0; v < VOICES.length; v++) {
    if (g.pattern[v][step]) VOICES[v].play(ctx, dest, when, 1);
  }
}

// ── Playhead UI ────────────────────────────────────────────────────
// The scheduler runs ahead of audible time. To paint the playhead in
// sync with what the listener actually hears, derive the displayed step
// from audioCtx.currentTime each animation frame.

function startPlayheadLoop() {
  let lastDisplayed = -1;
  const startTime = g.nextNoteTime - secondsPerStep(); // step 0's audible moment
  const loop = () => {
    if (!g.playing) return;
    const ctx = getAudioCtx();
    const elapsed = ctx.currentTime - startTime;
    const stepIdx = Math.max(0, Math.floor(elapsed / secondsPerStep())) % STEP_COUNT;
    if (stepIdx !== lastDisplayed) {
      paintPlayhead(stepIdx);
      lastDisplayed = stepIdx;
    }
    g.uiTimer = requestAnimationFrame(loop);
  };
  g.uiTimer = requestAnimationFrame(loop);
}

function paintPlayhead(step) {
  for (let v = 0; v < VOICES.length; v++) {
    const row = g.cells[v];
    for (let s = 0; s < STEP_COUNT; s++) {
      row[s].classList.toggle('is-current', s === step);
    }
  }
  if (g.readout) g.readout.textContent = `${step + 1}/16`;
}

// ── Persistence ────────────────────────────────────────────────────

function blankPattern() {
  return VOICES.map(() => Array(STEP_COUNT).fill(false));
}

function loadState() {
  const parsed = storage.getJson(STORAGE_KEY);
  if (!parsed) return { pattern: blankPattern(), bpm: 120 };
  const pattern = blankPattern();
  if (Array.isArray(parsed.pattern)) {
    for (let v = 0; v < VOICES.length && v < parsed.pattern.length; v++) {
      const src = parsed.pattern[v];
      if (!Array.isArray(src)) continue;
      for (let s = 0; s < STEP_COUNT && s < src.length; s++) {
        pattern[v][s] = !!src[s];
      }
    }
  }
  return { pattern, bpm: clampBpm(parsed.bpm) || 120 };
}

function saveState() {
  storage.setJson(STORAGE_KEY, { pattern: g.pattern, bpm: g.bpm });
}

function clampBpm(v) {
  if (!Number.isFinite(v)) return 120;
  return Math.max(40, Math.min(240, Math.round(v)));
}

// ── Lifecycle ──────────────────────────────────────────────────────

busOn(TOPIC_BEFORE_CLOSE, (win) => {
  if (g?.win === win) stop();
});

window.addEventListener('pagehide', () => {
  if (g) stop();
});

export function onQuit() {
  if (g) stop();
  g = null;
  mountPromise = null;
}

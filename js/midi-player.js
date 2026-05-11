// MIDI player window: manifest, music file grid, scheduler that fans out
// notes to whichever backend was injected, transport (play/pause/stop),
// seek, and the FFT/waveform visualizer canvas.
//
// Backend-agnostic — the actual synthesis happens behind a Backend object
// (see js/backend.js and js/backend-*.js). Reads the global `Midi`
// injected by the @tonejs/midi CDN script.

import { ensureAudio, getAudioCtx, getMasterGain, getAnalyserFFT, getAnalyserWave } from './audio.js';
import { activateWindow } from './windows.js';
import { restoreWindow } from './dock.js';

const MIDI_FILES = [
  { file: 'bring-me-to-life.mid', title: 'Evanescence · Bring Me To Life' },
  { file: 'everytime-we-touch.mid', title: 'Cascada · Everytime We Touch' },
  { file: 'hanging-by-a-moment.mid', title: 'Lifehouse · Hanging By A Moment' },
  { file: 'in-the-end.mid', title: 'Linkin Park · In The End' },
  { file: 'numb.mid', title: 'Linkin Park · Numb' },
];

let backend = null;
let backendInitPromise = null;

const player = {
  midi: null,
  currentItem: null,
  playing: false,
  vizMode: 'bars',
  rafId: null,
  startTime: 0,
  pausePos: 0,
  vizSized: false,
  trackCursors: [],
};

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// Idempotent: triggers the backend's one-time CDN/SoundFont load on the
// first user interaction that needs audio. Returns the same Promise on
// repeat calls so callers can `await` safely.
function ensureBackendInit() {
  if (backendInitPromise) return backendInitPromise;
  ensureAudio();
  backendInitPromise = backend.init(getAudioCtx(), getMasterGain());
  return backendInitPromise;
}

export function populateMusicGrid() {
  const grid = document.getElementById('music-grid');
  const statusbar = document.getElementById('music-statusbar');
  if (!grid || !statusbar) return;
  while (grid.firstChild) grid.removeChild(grid.firstChild);
  MIDI_FILES.forEach(item => {
    const a = document.createElement('a');
    a.className = 'file-tile';
    a.href = '#';
    a.addEventListener('click', (e) => { e.preventDefault(); openPlayer(item); });

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'file-tile-img');
    svg.setAttribute('viewBox', '0 0 16 16');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1');
    path.setAttribute('stroke-linecap', 'square');
    path.setAttribute('d', 'M6 3v8M11 4v7M6 3l5 1M6 11a1.5 1.5 0 1 1-1.5-1.5 1.5 1.5 0 0 1 1.5 1.5zM11 11a1.5 1.5 0 1 1-1.5-1.5 1.5 1.5 0 0 1 1.5 1.5z');
    svg.appendChild(path);
    a.appendChild(svg);

    const label = document.createElement('span');
    label.className = 'file-tile-label';
    label.textContent = item.title;
    a.appendChild(label);

    grid.appendChild(a);
  });
  statusbar.textContent = MIDI_FILES.length + ' item' + (MIDI_FILES.length === 1 ? '' : 's');
}

export async function openPlayer(item) {
  const playerWin = document.querySelector('cb-window[title="Player"]');
  if (playerWin && playerWin.classList.contains('minimized')) {
    restoreWindow('dock-player');
  } else if (playerWin) {
    activateWindow(playerWin);
  }

  if (player.currentItem && player.currentItem.file === item.file) return;

  playerStop();
  player.currentItem = item;
  document.getElementById('player-now-playing').textContent = item.title;
  document.getElementById('player-time-cur').textContent = '0:00';
  document.getElementById('player-time-tot').textContent = '…';

  try {
    player.midi = await window.Midi.fromUrl('music/' + item.file);
    document.getElementById('player-time-tot').textContent = formatTime(player.midi.duration);
    // Kick the backend off in parallel — by the time the user clicks ▶,
    // initialisation and per-MIDI prep should be done (or close to it).
    ensureBackendInit().then(() => backend.prepare(player.midi)).catch(e => console.warn('backend prepare failed:', e));
  } catch (e) {
    document.getElementById('player-now-playing').textContent = 'Failed to load: ' + item.file;
    console.error(e);
  }
}

const SCHEDULE_AHEAD = 0.4;
const SCHEDULE_INTERVAL_MS = 80;
let schedulerTimerId = null;

function startScheduler(fromSec) {
  if (!player.midi) return;
  const audioCtx = getAudioCtx();
  player.startTime = audioCtx.currentTime + 0.1 - fromSec;
  player.trackCursors = player.midi.tracks.map(track => {
    let i = 0;
    while (i < track.notes.length && track.notes[i].time < fromSec) i++;
    return i;
  });
  schedulerTick();
  schedulerTimerId = setInterval(schedulerTick, SCHEDULE_INTERVAL_MS);
}

function schedulerTick() {
  if (!player.playing || !player.midi) return;
  const audioCtx = getAudioCtx();
  const songTime = audioCtx.currentTime - player.startTime;
  if (songTime >= player.midi.duration) { playerStop(); return; }
  const horizon = songTime + SCHEDULE_AHEAD;
  player.midi.tracks.forEach((track, i) => {
    if (track.notes.length === 0) return;
    let cursor = player.trackCursors[i];
    while (cursor < track.notes.length) {
      const note = track.notes[cursor];
      if (note.time > horizon) break;
      const when = player.startTime + note.time;
      backend.scheduleNote(track, note, when);
      cursor++;
    }
    player.trackCursors[i] = cursor;
  });
}

function stopScheduler() {
  if (schedulerTimerId) { clearInterval(schedulerTimerId); schedulerTimerId = null; }
}

export async function playerPlay() {
  if (!player.midi || player.playing) return;
  ensureAudio();
  const audioCtx = getAudioCtx();
  if (audioCtx.state === 'suspended') await audioCtx.resume();

  const nowPlayingEl = document.getElementById('player-now-playing');
  const originalTitle = nowPlayingEl.textContent;
  // Show "Loading…" if the backend hasn't finished its one-time setup yet
  // OR if per-MIDI preparation (e.g. instrument fetches) is still in flight.
  if (!backendInitPromise || !backend.isReady(player.midi)) {
    nowPlayingEl.textContent = 'Loading…';
  }
  try {
    await ensureBackendInit();
    await backend.prepare(player.midi);
  } catch (e) {
    nowPlayingEl.textContent = 'Backend init failed';
    console.error(e);
    return;
  }
  nowPlayingEl.textContent = player.currentItem ? player.currentItem.title : originalTitle;

  startScheduler(player.pausePos);
  player.playing = true;
  document.getElementById('player-play').style.display = 'none';
  document.getElementById('player-pause').style.display = '';
  startVizLoop();
  startProgressLoop();
}

export function playerPause() {
  if (!player.playing) return;
  const audioCtx = getAudioCtx();
  player.pausePos = Math.max(0, Math.min(player.midi ? player.midi.duration : 0, audioCtx.currentTime - player.startTime));
  stopScheduler();
  backend.silenceAll();
  player.playing = false;
  document.getElementById('player-play').style.display = '';
  document.getElementById('player-pause').style.display = 'none';
  stopProgressLoop();
  setTimeout(stopVizLoop, 200);
}

export function playerStop() {
  stopScheduler();
  if (backend) backend.silenceAll();
  player.playing = false;
  player.pausePos = 0;
  document.getElementById('player-play').style.display = '';
  document.getElementById('player-pause').style.display = 'none';
  document.getElementById('player-progress-fill').style.width = '0%';
  document.getElementById('player-time-cur').textContent = '0:00';
  stopProgressLoop();
  stopVizLoop();
}

export function playerToggleViz() {
  player.vizMode = player.vizMode === 'bars' ? 'wave' : 'bars';
  document.getElementById('player-viz-mode').textContent = player.vizMode === 'bars' ? 'BARS' : 'WAVE';
}

export function isPlayerPlaying() { return player.playing; }

let progressRafId = null;
function startProgressLoop() {
  if (progressRafId) return;
  const tick = () => {
    if (!player.playing || !player.midi) { progressRafId = null; return; }
    const audioCtx = getAudioCtx();
    const cur = audioCtx.currentTime - player.startTime;
    const dur = player.midi.duration;
    if (cur >= dur) { progressRafId = null; playerStop(); return; }
    const pct = Math.min(100, (cur / dur) * 100);
    document.getElementById('player-progress-fill').style.width = pct + '%';
    document.getElementById('player-time-cur').textContent = formatTime(cur);
    progressRafId = requestAnimationFrame(tick);
  };
  progressRafId = requestAnimationFrame(tick);
}
function stopProgressLoop() {
  if (progressRafId) cancelAnimationFrame(progressRafId);
  progressRafId = null;
}

function ensureVizCanvas() {
  const canvas = document.getElementById('player-viz');
  if (!canvas || canvas.clientWidth === 0) return;
  if (player.vizSized) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  canvas.getContext('2d').scale(dpr, dpr);
  player.vizSized = true;
}

function vizDraw() {
  const canvas = document.getElementById('player-viz');
  const analyserFFT = getAnalyserFFT();
  const analyserWave = getAnalyserWave();
  if (!canvas || !analyserFFT) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const fg = isDark ? 'rgba(140, 195, 255, 0.9)' : 'rgba(40, 70, 140, 0.85)';
  ctx.clearRect(0, 0, W, H);
  if (player.vizMode === 'bars') {
    const data = new Uint8Array(analyserFFT.frequencyBinCount);
    analyserFFT.getByteFrequencyData(data);
    const n = data.length;
    ctx.fillStyle = fg;
    for (let i = 0; i < n; i++) {
      const x0 = Math.round((i / n) * W);
      const x1 = Math.round(((i + 1) / n) * W);
      const v = data[i] / 255;
      const barH = v * H;
      ctx.fillRect(x0, H - barH, Math.max(1, x1 - x0 - 1), barH);
    }
  } else {
    const data = new Uint8Array(analyserWave.frequencyBinCount);
    analyserWave.getByteTimeDomainData(data);
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = (i / (data.length - 1)) * W;
      const y = (1 - data[i] / 255) * H;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function startVizLoop() {
  ensureVizCanvas();
  if (player.rafId) return;
  const tick = () => {
    vizDraw();
    player.rafId = requestAnimationFrame(tick);
  };
  player.rafId = requestAnimationFrame(tick);
}
export function stopVizLoop() {
  if (player.rafId) cancelAnimationFrame(player.rafId);
  player.rafId = null;
  const canvas = document.getElementById('player-viz');
  if (canvas) canvas.getContext('2d').clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
}

export function initMusicPlayer(backendInstance) {
  backend = backendInstance;
  populateMusicGrid();
  const progress = document.getElementById('player-progress');
  if (progress) {
    progress.addEventListener('click', (e) => {
      if (!player.midi) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const newSec = pct * player.midi.duration;
      const wasPlaying = player.playing;
      stopScheduler();
      if (backend) backend.silenceAll();
      player.pausePos = newSec;
      document.getElementById('player-time-cur').textContent = formatTime(newSec);
      document.getElementById('player-progress-fill').style.width = (pct * 100) + '%';
      if (wasPlaying) {
        startScheduler(newSec);
        player.playing = true;
        startProgressLoop();
        startVizLoop();
        document.getElementById('player-play').style.display = 'none';
        document.getElementById('player-pause').style.display = '';
      } else {
        player.playing = false;
      }
    });
  }
}

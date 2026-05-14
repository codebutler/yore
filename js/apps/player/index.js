// MIDI player window: file grid + transport UI + visualizer. All
// scheduling, instrument loading, and note dispatch lives inside the
// backend object that gets injected at init time.
//
// We hand the backend both the parsed MIDI (from @tonejs/midi, for tempo/
// duration metadata and progress display) and the raw .mid ArrayBuffer
// (which FluidSynth's internal SMF player consumes directly).

import {
  ensureAudio, getAudioCtx, getMasterGain, getAnalyserFFT, getAnalyserWave,
  getMasterVolume, setMasterVolume, isMuted, setMuted,
} from '../../audio.js';
import { activateWindow } from '../../windows.js';
import { showWindowGroup, hideWindowGroup, onBeforeMinimize } from '../../dock.js';
import { createBackend } from './backend.js';
import { isTextInput } from '../../keyboard.js';
import { mountApp } from '../../app-mount.js';

// Some MIDIs are wrapped in a RIFF/RMID container. FluidSynth's SMF
// player expects the raw 'MThd' header, so we extract the inner MIDI
// bytes before handing the buffer to either backend or the parser.
function unwrapRiffMidi(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 20) return buffer;
  if (view.getUint32(0, false) !== 0x52494646 /* 'RIFF' */) return buffer;
  let i = 12; // skip 'RIFF' + size + 'RMID'
  while (i + 8 < view.byteLength) {
    const tag = String.fromCharCode(view.getUint8(i), view.getUint8(i + 1), view.getUint8(i + 2), view.getUint8(i + 3));
    const size = view.getUint32(i + 4, true);
    if (tag === 'data') return buffer.slice(i + 8, i + 8 + size);
    i += 8 + size;
  }
  return buffer;
}

const MIDI_FILES = [
  { file: 'bring-me-to-life.mid', title: 'Evanescence · Bring Me To Life' },
  { file: 'everytime-we-touch.mid', title: 'Cascada · Everytime We Touch' },
  { file: 'hanging-by-a-moment.mid', title: 'Lifehouse · Hanging By A Moment' },
  { file: 'how-you-remind-me.mid', title: 'Nickelback · How You Remind Me' },
  { file: 'in-the-end.mid', title: 'Linkin Park · In The End' },
  { file: 'numb.mid', title: 'Linkin Park · Numb' },
];

let backend = null;
let backendInitPromise = null;

const player = {
  midi: null,
  currentItem: null,
  playing: false,
  vizMode: 'wave',
  rafId: null,
  vizSized: false,
  shuffle: localStorage.getItem('cb-shuffle') === '1',
  repeatMode: localStorage.getItem('cb-repeat') || 'off', // 'off' | 'all' | 'one'
  showRemaining: localStorage.getItem('cb-show-remaining') === '1',
  dragging: false,
  loadingFile: null,
};

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// The now-playing readout never wraps. If the text overflows, scroll it
// one char-width at a time and wrap around (the text is duplicated with a
// separator so the loop is seamless — when the first copy fully exits left,
// the second copy is exactly where the first one started).
const NOW_PLAYING_SEPARATOR = '   •   ';
const STEP_MS = 350;

function setNowPlaying(text) {
  const el = document.getElementById('player-now-playing');
  if (!el) return;
  while (el.firstChild) el.removeChild(el.firstChild);
  const span = document.createElement('span');
  span.className = 'player-now-playing-text';
  span.textContent = text;
  el.appendChild(span);
  // Defer measurement until fonts are ready — measuring with the fallback
  // font produces wrong char widths and the duplicated-text loop point
  // ends up off, which looks like edges getting clipped mid-character.
  const measure = () => {
    const singleW = span.scrollWidth;
    if (singleW <= el.clientWidth + 2) {
      el.classList.remove('is-overflowing');
      return;
    }
    span.textContent = text + NOW_PLAYING_SEPARATOR;
    const unitW = span.scrollWidth;
    span.textContent = text + NOW_PLAYING_SEPARATOR + text + NOW_PLAYING_SEPARATOR;
    el.classList.add('is-overflowing');
    const charCount = (text + NOW_PLAYING_SEPARATOR).length;
    el.style.setProperty('--scroll-distance', unitW + 'px');
    el.style.setProperty('--scroll-steps', charCount);
    el.style.setProperty('--scroll-duration', (charCount * STEP_MS / 1000) + 's');
  };
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => requestAnimationFrame(measure));
  } else {
    requestAnimationFrame(measure);
  }
}

// Lazy-create the backend instance + initialise it. The backend module
// itself (FluidSynth WASM ≈ 2 MB + soundfont ≈ 25 MB) only downloads when
// the user actually starts playback. Until then the player UI is fully
// usable — playlist navigation, volume, mode toggles, etc.
function ensureBackendInit() {
  if (backendInitPromise) return backendInitPromise;
  ensureAudio();
  backendInitPromise = (async () => {
    if (!backend) {
      const { createBackend } = await import('./backend.js');
      const name = (typeof localStorage !== 'undefined' && localStorage.getItem('cb-backend')) || 'fluidsynth';
      backend = await createBackend(name);
    }
    await backend.init(getAudioCtx(), getMasterGain());
  })();
  return backendInitPromise;
}

// Winamp-style playlist inside the Player window. Each row is the song
// title; the current track gets `.is-current`.
export function populatePlaylist() {
  const list = document.getElementById('player-playlist');
  if (!list) return;
  while (list.firstChild) list.removeChild(list.firstChild);
  MIDI_FILES.forEach((item, i) => {
    const li = document.createElement('li');
    li.className = 'player-playlist-item';
    li.dataset.file = item.file;
    li.addEventListener('click', () => openAndPlay(item));

    const num = document.createElement('span');
    num.className = 'player-playlist-num';
    num.textContent = String(i + 1).padStart(2, '0');
    li.appendChild(num);

    const title = document.createElement('span');
    title.className = 'player-playlist-title';
    title.textContent = item.title;
    li.appendChild(title);

    const status = document.createElement('span');
    status.className = 'player-playlist-status';
    li.appendChild(status);

    list.appendChild(li);
  });
}

function setPlaylistLoading(file, on) {
  player.loadingFile = on ? file : null;
  const list = document.getElementById('player-playlist');
  if (!list) return;
  list.querySelectorAll('.player-playlist-item').forEach(el => {
    el.classList.toggle('is-loading', on && el.dataset.file === file);
  });
}

// Click-to-play: load the track, then start playback once the MIDI is
// fetched. If the same track is already loaded we just toggle play.
async function openAndPlay(item) {
  const isSame = player.currentItem && player.currentItem.file === item.file;
  await openPlayer(item);
  if (isSame && player.playing) return; // already playing this track
  // openPlayer() returns once player.midi is set; loadPromise is the
  // backend-side prep that playerPlay also awaits internally.
  playerPlay();
}

function highlightPlaylistItem(file) {
  const list = document.getElementById('player-playlist');
  if (!list) return;
  list.querySelectorAll('.player-playlist-item').forEach(el => {
    el.classList.toggle('is-current', el.dataset.file === file);
  });
}

function playerLead() {
  return document.querySelector('cb-window[group="player"][group-lead]');
}

export function isPlayerVisible() {
  const lead = playerLead();
  return !!(lead && !lead.classList.contains('minimized'));
}

// First-time mount: build the three windows, wire UI listeners, register
// our minimize hook. Cheap and synchronous — the heavy backend bits load
// later, only when the user actually presses play (see ensureBackendInit).
let _mounted = false;
async function ensureMounted() {
  if (_mounted) return;
  _mounted = true;
  await mountPlayerWindows();
  initMusicPlayer();
  onBeforeMinimize((win) => {
    if (win.getAttribute('group') !== 'player') return;
    if (isPlayerPlaying()) playerPause();
    stopVizLoop();
  });
}

export async function showPlayer() {
  await ensureMounted();
  showWindowGroup(playerLead());
}

export function hidePlayer() {
  const lead = playerLead();
  if (lead) hideWindowGroup(lead);
}

export async function openPlayer(item) {
  const playerWin = playerLead();
  if (playerWin && playerWin.classList.contains('minimized')) {
    showWindowGroup(playerWin);
  } else if (playerWin) {
    activateWindow(playerWin);
  }

  if (player.currentItem && player.currentItem.file === item.file) return;

  playerStop();
  player.currentItem = item;
  highlightPlaylistItem(item.file);
  setPlaylistLoading(item.file, true);
  setNowPlaying(item.title);
  document.getElementById('player-time-cur').textContent = '0:00';
  document.getElementById('player-time-tot').textContent = '…';

  try {
    // Fetch the raw .mid once. @tonejs/midi can parse a buffer in-place, and
    // FluidSynth's SMF player needs the same bytes — one HTTP request suffices.
    const resp = await fetch('music/' + item.file);
    if (!resp.ok) throw new Error('MIDI fetch failed: ' + resp.status);
    const buf = unwrapRiffMidi(await resp.arrayBuffer());
    player.midi = new window.Midi(buf);
    player.midiBuffer = buf;
    document.getElementById('player-time-tot').textContent = formatTime(player.midi.duration);
    setPlaylistLoading(item.file, false);
    // Many MIDIs have several seconds of CC/program-change setup before any
    // audible note. Find the earliest note across tracks and auto-skip to a
    // quarter-second before it on first play.
    let firstNote = Infinity;
    for (const t of player.midi.tracks) {
      if (t.notes.length && t.notes[0].time < firstNote) firstNote = t.notes[0].time;
    }
    player.skipToSec = firstNote === Infinity ? 0 : Math.max(0, firstNote - 0.25);
    // Kick the backend off in parallel — by the time the user clicks ▶,
    // init and per-MIDI prep should be done (or close to it). Stash the
    // promise so playerPlay can await the same load instead of starting a
    // second concurrent one.
    player.loadPromise = ensureBackendInit().then(() => backend.loadMidi(player.midi, buf, item.file));
    player.loadPromise.catch(e => console.warn('backend loadMidi failed:', e));
  } catch (e) {
    setPlaylistLoading(item.file, false);
    setNowPlaying('Failed to load: ' + item.file);
    console.error(e);
  }
}

export async function playerPlay() {
  if (!player.midi || player.playing) return;
  ensureAudio();
  const audioCtx = getAudioCtx();
  if (audioCtx.state === 'suspended') await audioCtx.resume();

  const originalTitle = document.getElementById('player-now-playing').textContent;
  if (!backendInitPromise || !backend.isReady(player.midi)) {
    setNowPlaying('Loading…');
  }
  try {
    await ensureBackendInit();
    if (player.loadPromise) await player.loadPromise;
    else await backend.loadMidi(player.midi, player.midiBuffer, player.currentItem && player.currentItem.file);
  } catch (e) {
    setNowPlaying('Backend init failed');
    console.error(e);
    return;
  }
  setNowPlaying(player.currentItem ? player.currentItem.title : originalTitle);

  let startPos = backend.getPositionSec ? backend.getPositionSec() : 0;
  if (startPos < 0.01 && player.skipToSec > 0) startPos = player.skipToSec;
  await backend.play(startPos);
  player.playing = true;
  document.getElementById('player-play').style.display = 'none';
  document.getElementById('player-pause').style.display = '';
  setDisplayState('playing');
  startVizLoop();
  startProgressLoop();
}

export function playerPause() {
  if (!player.playing) return;
  if (backend) backend.pause();
  player.playing = false;
  document.getElementById('player-play').style.display = '';
  document.getElementById('player-pause').style.display = 'none';
  setDisplayState('paused');
  stopProgressLoop();
  pauseVizLoop();
}

export function playerStop() {
  if (backend) backend.stop();
  player.playing = false;
  document.getElementById('player-play').style.display = '';
  document.getElementById('player-pause').style.display = 'none';
  document.getElementById('player-progress-fill').style.width = '0%';
  document.getElementById('player-time-cur').textContent = '0:00';
  setDisplayState('stopped');
  stopProgressLoop();
  stopVizLoop();
}

function currentIndex() {
  if (!player.currentItem) return -1;
  return MIDI_FILES.findIndex(f => f.file === player.currentItem.file);
}

// Pick the index of the track to move to. In shuffle mode, returns a random
// index that isn't the current one. Otherwise steps by `direction`; wraps
// only if `wrap` is true (used for repeat-all and explicit prev/next).
function pickAdjacent(direction, { wrap }) {
  const total = MIDI_FILES.length;
  if (total === 0) return -1;
  const cur = currentIndex();
  if (player.shuffle && total > 1) {
    let n; do { n = Math.floor(Math.random() * total); } while (n === cur);
    return n;
  }
  if (cur < 0) return 0;
  const next = cur + direction;
  if (next >= 0 && next < total) return next;
  return wrap ? (next + total) % total : -1;
}

export function playerNext() {
  const i = pickAdjacent(1, { wrap: true });
  if (i >= 0) openAndPlay(MIDI_FILES[i]);
}
export function playerPrev() {
  const i = pickAdjacent(-1, { wrap: true });
  if (i >= 0) openAndPlay(MIDI_FILES[i]);
}

export function setShuffle(on) {
  player.shuffle = !!on;
  localStorage.setItem('cb-shuffle', player.shuffle ? '1' : '0');
  updateModeButtons();
}
export function toggleShuffle() { setShuffle(!player.shuffle); }

export function cycleRepeat() {
  const order = ['off', 'all', 'one'];
  const idx = order.indexOf(player.repeatMode);
  player.repeatMode = order[(idx + 1) % order.length];
  localStorage.setItem('cb-repeat', player.repeatMode);
  updateModeButtons();
}

function updateModeButtons() {
  const sh = document.getElementById('player-shuffle');
  if (sh) {
    sh.classList.toggle('is-active', player.shuffle);
    sh.title = 'Shuffle: ' + (player.shuffle ? 'on' : 'off');
  }
  const rp = document.getElementById('player-repeat');
  if (rp) {
    rp.classList.toggle('is-active', player.repeatMode !== 'off');
    rp.textContent = player.repeatMode === 'one' ? '↻¹' : '↻';
    rp.title = 'Repeat: ' + player.repeatMode;
  }
}

// Called when the progress loop detects the current track is complete.
// Branches on repeat mode:
//   one — restart the same track from 0
//   all — advance, wrapping at the end of the playlist
//   off — advance only if there's a next track; otherwise stop
function handleTrackEnd() {
  if (player.repeatMode === 'one') {
    playerStop();
    playerPlay();
    return;
  }
  const next = pickAdjacent(1, { wrap: player.repeatMode === 'all' });
  if (next >= 0) openAndPlay(MIDI_FILES[next]);
  else playerStop();
}

// Drag-aware seek used by the progress bar (drag) and keyboard arrows.
// Updates UI immediately and tells the backend to reposition.
function seekTo(sec) {
  if (!player.midi || !backend) return;
  const dur = player.midi.duration;
  const clamped = Math.max(0, Math.min(dur, sec));
  backend.seek(clamped);
  document.getElementById('player-progress-fill').style.width = (dur > 0 ? (clamped / dur) * 100 : 0) + '%';
  updateTimeReadout(clamped);
}

function updateTimeReadout(curSec) {
  const dur = player.midi ? player.midi.duration : 0;
  const cur = document.getElementById('player-time-cur');
  const tot = document.getElementById('player-time-tot');
  if (!cur || !tot) return;
  if (player.showRemaining && dur > 0) {
    cur.textContent = '-' + formatTime(Math.max(0, dur - curSec));
  } else {
    cur.textContent = formatTime(curSec);
  }
  tot.textContent = dur > 0 ? '/ ' + formatTime(dur) : '─';
}

function setDisplayState(state) {
  const el = document.getElementById('player-display-state');
  if (!el) return;
  el.classList.remove('is-playing', 'is-paused', 'is-stopped');
  el.classList.add('is-' + state);
}

export function toggleTimeMode() {
  player.showRemaining = !player.showRemaining;
  localStorage.setItem('cb-show-remaining', player.showRemaining ? '1' : '0');
  const cur = backend && player.midi ? backend.getPositionSec() : 0;
  updateTimeReadout(cur);
}

// Volume slider state. Slider value lives in audio.js (so the gain can be
// applied even before any backend has loaded); the UI just reflects it.
function syncVolumeUI() {
  const slider = document.getElementById('player-vol');
  const mute = document.getElementById('player-mute');
  if (slider) slider.value = String(Math.round(getMasterVolume() * 100));
  if (mute) {
    const m = isMuted();
    mute.textContent = m ? 'MUTE' : 'VOL';
    mute.classList.toggle('is-active', m);
    mute.title = m ? 'Unmute' : 'Mute';
  }
}

export function adjustVolume(delta) {
  setMasterVolume(getMasterVolume() + delta);
  if (isMuted() && getMasterVolume() > 0) setMuted(false);
  syncVolumeUI();
}
export function toggleMute() {
  setMuted(!isMuted());
  syncVolumeUI();
}

// Cycle: wave (line) → circle (radial, corkscrew tunnel) → bars → wave …
const VIZ_CYCLE = ['wave', 'circle', 'bars'];
export function playerToggleViz() {
  const idx = VIZ_CYCLE.indexOf(player.vizMode);
  player.vizMode = VIZ_CYCLE[(idx + 1) % VIZ_CYCLE.length];
  // Wipe both canvas and feedback buffer so the mode swap doesn't carry
  // over ghost frames from the prior mode.
  const canvas = document.getElementById('player-viz');
  if (canvas) canvas.getContext('2d').clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (player.vizBuffer) {
    player.vizBuffer.getContext('2d').clearRect(0, 0, player.vizBuffer.width, player.vizBuffer.height);
  }
  if (player.barPeaks) {
    player.barPeaks.fill(0);
    player.barPeakVel.fill(0);
    if (player.barPeakHold) player.barPeakHold.fill(0);
  }
}

export function isPlayerPlaying() { return player.playing; }

// Hot-swap to a different MIDI backend without a page reload. Tears the
// current backend down, picks a new one up, re-loads the active MIDI,
// and resumes playback if we were playing. Persists the choice in
// localStorage so a future page load uses it by default.
export async function swapBackend(name, soundfontUrl) {
  const wasPlaying = player.playing;
  const pos = backend && backend.getPositionSec ? backend.getPositionSec() : 0;
  if (backend) {
    try { backend.stop(); } catch (e) {}
    try { backend.dispose && backend.dispose(); } catch (e) {}
  }
  localStorage.setItem('cb-backend', name);
  if (soundfontUrl) localStorage.setItem('cb-soundfont', soundfontUrl);
  else localStorage.removeItem('cb-soundfont');

  const next = await createBackend(name);
  await next.init(getAudioCtx(), getMasterGain());
  backend = next;
  backendInitPromise = Promise.resolve();

  if (player.midi && player.midiBuffer) {
    player.loadPromise = backend.loadMidi(player.midi, player.midiBuffer, player.currentItem && player.currentItem.file);
    await player.loadPromise;
  }
  if (wasPlaying) {
    await backend.play(pos);
    player.playing = true;
    document.getElementById('player-play').style.display = 'none';
    document.getElementById('player-pause').style.display = '';
    setDisplayState('playing');
    startVizLoop();
    startProgressLoop();
  } else if (pos > 0) {
    // Seed the new backend with the old position so the next Play resumes
    // there instead of from the start. backend.seek puts the position into
    // the new backend's own `pausedAt`, which is what getPositionSec reads.
    try { backend.seek(pos); } catch (e) {}
    player.pausePos = pos;
  }
}

let progressRafId = null;
function startProgressLoop() {
  if (progressRafId) return;
  const tick = () => {
    if (!player.playing || !player.midi) { progressRafId = null; return; }
    const cur = backend.getPositionSec();
    const dur = player.midi.duration;
    if (cur >= dur) { progressRafId = null; handleTrackEnd(); return; }
    // Don't fight the user's drag — they own the bar and time readout while
    // their pointer is down. The seek commits on pointerup and we resume.
    if (!player.dragging) {
      const pct = Math.min(100, (cur / dur) * 100);
      document.getElementById('player-progress-fill').style.width = pct + '%';
      updateTimeReadout(cur);
    }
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
  const dpr = window.devicePixelRatio || 1;
  const wantW = canvas.clientWidth * dpr;
  const wantH = canvas.clientHeight * dpr;
  // Re-init whenever the CSS size changes (e.g. window resize). Without
  // this the backing-store stays at the original dimensions and the
  // browser stretches/skews the rendered viz to fit the new CSS box.
  if (canvas.width === wantW && canvas.height === wantH && player.vizBuffer) return;
  canvas.width = wantW;
  canvas.height = wantH;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.scale(dpr, dpr);
  // Feedback buffer for wave/circle modes. Re-allocate at the new size; any
  // previously-accumulated trails are discarded with the size change.
  if (!player.vizBuffer) player.vizBuffer = document.createElement('canvas');
  player.vizBuffer.width = canvas.width;
  player.vizBuffer.height = canvas.height;
  player.vizSized = true;
}

// Wave-mode feedback effect: each frame copies the previous frame back
// onto the canvas scaled outward from center and slightly dimmed. New
// waveform draws on top. The result is old traces rippling outward like
// a wormhole.
const VIZ_ZOOM = 1.04;     // per-frame outward scale (1.0 = no movement)
const VIZ_FADE = 0.95;     // per-frame alpha (closer to 1.0 = longer trails)
const VIZ_ROTATE = 0.012;  // per-frame radians; corkscrews the trails

function vizDraw() {
  const canvas = document.getElementById('player-viz');
  const analyserFFT = getAnalyserFFT();
  const analyserWave = getAnalyserWave();
  if (!canvas || !analyserFFT) return;
  // Re-check canvas size every frame so a mid-play window resize doesn't
  // leave us drawing into a stale backing-store (which the browser would
  // stretch and visibly offset the viz).
  ensureVizCanvas();
  const ctx = canvas.getContext('2d');
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const fg = isDark ? 'rgba(140, 195, 255, 0.9)' : 'rgba(40, 70, 140, 0.85)';

  if (player.vizMode === 'bars') {
    ctx.clearRect(0, 0, W, H);
    const raw = new Uint8Array(analyserFFT.frequencyBinCount);
    analyserFFT.getByteFrequencyData(raw);
    // Map FFT bins → visual bars on a log scale. The FFT distributes bins
    // linearly across 0..Nyquist (~22kHz), so a plain mapping pushes all
    // musical energy into the leftmost few bars and leaves the right half
    // empty. Log mapping gives each octave roughly equal screen real estate.
    const N_BARS = 48;
    const MIN_BIN = 2;                  // skip DC + the lowest sub-bass bin
    const MAX_BIN = raw.length - 1;
    const logRatio = Math.log(MAX_BIN / MIN_BIN);
    if (!player.barPeaks || player.barPeaks.length !== N_BARS) {
      player.barPeaks = new Float32Array(N_BARS);
      player.barPeakVel = new Float32Array(N_BARS);
      player.barPeakHold = new Uint8Array(N_BARS);
    }
    const HOLD_FRAMES = 18;             // briefly freeze the cap at a new peak
    const GRAVITY = 0.00045;            // per-frame acceleration once falling
    ctx.fillStyle = fg;
    for (let i = 0; i < N_BARS; i++) {
      const x0 = Math.round((i / N_BARS) * W);
      const x1 = Math.round(((i + 1) / N_BARS) * W);
      const w = Math.max(1, x1 - x0 - 1);
      // FFT-bin range this visual bar covers (log-spaced).
      const lo = Math.floor(MIN_BIN * Math.exp(logRatio * (i / N_BARS)));
      const hi = Math.max(lo, Math.floor(MIN_BIN * Math.exp(logRatio * ((i + 1) / N_BARS))) - 1);
      let peak = 0;
      for (let b = lo; b <= hi && b < raw.length; b++) {
        if (raw[b] > peak) peak = raw[b];
      }
      const v = peak / 255;
      const barH = v * H;
      ctx.fillRect(x0, H - barH, w, barH);

      // Cap behaviour: snap up on a new peak and hold briefly, then fall
      // with gravity. Reset the velocity each time we hit a fresh max.
      if (v >= player.barPeaks[i]) {
        player.barPeaks[i] = v;
        player.barPeakVel[i] = 0;
        player.barPeakHold[i] = HOLD_FRAMES;
      } else if (player.barPeakHold[i] > 0) {
        player.barPeakHold[i]--;
      } else {
        player.barPeakVel[i] += GRAVITY;
        player.barPeaks[i] = Math.max(0, player.barPeaks[i] - player.barPeakVel[i]);
      }
      if (player.barPeaks[i] > v + 0.02) {
        const peakY = Math.round(H - player.barPeaks[i] * H);
        ctx.fillRect(x0, peakY, w, 2);
      }
    }
    // Bars don't use the feedback buffer; clear it so a mode-flip doesn't
    // resurrect ghost bars on the first wave frame.
    if (player.vizBuffer) {
      player.vizBuffer.getContext('2d').clearRect(0, 0, player.vizBuffer.width, player.vizBuffer.height);
    }
  } else if (player.vizMode === 'circle') {
    // Tunnel mode: radial waveform around center, with rotated outward
    // feedback. Each frame stamps a new wobbly ring; old rings expand and
    // corkscrew toward the edges. Reads as flying forward through rings.
    ctx.clearRect(0, 0, W, H);
    if (player.vizBuffer) {
      ctx.save();
      ctx.globalAlpha = VIZ_FADE;
      ctx.translate(W / 2, H / 2);
      ctx.rotate(VIZ_ROTATE);
      ctx.scale(VIZ_ZOOM, VIZ_ZOOM);
      ctx.drawImage(player.vizBuffer,
        0, 0, player.vizBuffer.width, player.vizBuffer.height,
        -W / 2, -H / 2, W, H);
      ctx.restore();
    }

    const data = new Uint8Array(analyserWave.frequencyBinCount);
    analyserWave.getByteTimeDomainData(data);
    const cx = W / 2;
    const cy = H / 2;
    const baseR = Math.min(W, H) * 0.10;
    const ampR = Math.min(W, H) * 0.18;
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const theta = (i / data.length) * Math.PI * 2;
      const amp = (data[i] - 128) / 128;
      const r = baseR + amp * ampR;
      const x = cx + Math.cos(theta) * r;
      const y = cy + Math.sin(theta) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  } else {
    // Wave mode: horizontal oscilloscope line with the original outward
    // feedback ripple — old waveforms expand symmetrically from center.
    const dx = W * (VIZ_ZOOM - 1) / 2;
    const dy = H * (VIZ_ZOOM - 1) / 2;
    ctx.clearRect(0, 0, W, H);
    if (player.vizBuffer) {
      ctx.save();
      ctx.globalAlpha = VIZ_FADE;
      ctx.drawImage(player.vizBuffer,
        0, 0, player.vizBuffer.width, player.vizBuffer.height,
        -dx, -dy, W + 2 * dx, H + 2 * dy);
      ctx.restore();
    }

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

  // Snapshot the final canvas back into the buffer for the next frame's
  // feedback step. Only wave + circle modes use it; bars clears it above.
  if ((player.vizMode === 'wave' || player.vizMode === 'circle') && player.vizBuffer) {
    const bctx = player.vizBuffer.getContext('2d');
    bctx.clearRect(0, 0, player.vizBuffer.width, player.vizBuffer.height);
    bctx.drawImage(canvas, 0, 0);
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
// Cancel the rAF loop only — leaves the last-drawn frame on screen so
// pausing freezes the visualization instead of blanking it.
function pauseVizLoop() {
  if (player.rafId) cancelAnimationFrame(player.rafId);
  player.rafId = null;
}

// Full reset: cancel rAF AND clear both the visible canvas and the
// feedback buffer. Used on stop / track change.
export function stopVizLoop() {
  pauseVizLoop();
  const canvas = document.getElementById('player-viz');
  if (canvas) canvas.getContext('2d').clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (player.vizBuffer) {
    player.vizBuffer.getContext('2d').clearRect(0, 0, player.vizBuffer.width, player.vizBuffer.height);
  }
}

// Body builders for the three player windows. The bodies are pure DOM
// constructed via createElement so the player's markup lives in one place
// (this module) instead of index.html.

function buildControlsBody() {
  const body = document.createElement('div');
  body.className = 'player-body player-body--controls';

  const display = document.createElement('div');
  display.className = 'player-display';
  display.id = 'player-display';

  const state = document.createElement('div');
  state.className = 'player-display-state';
  state.id = 'player-display-state';
  state.textContent = '▶';
  display.appendChild(state);

  const time = document.createElement('div');
  time.className = 'player-display-time';
  time.id = 'player-time-cur';
  time.textContent = '0:00';
  display.appendChild(time);

  const text = document.createElement('div');
  text.className = 'player-display-text';
  const nowPlaying = document.createElement('div');
  nowPlaying.className = 'player-now-playing';
  nowPlaying.id = 'player-now-playing';
  nowPlaying.textContent = '— No file —';
  text.appendChild(nowPlaying);
  const meta = document.createElement('div');
  meta.className = 'player-display-meta';
  const tot = document.createElement('span');
  tot.className = 'player-display-tot';
  tot.id = 'player-time-tot';
  tot.textContent = '─';
  meta.appendChild(tot);
  text.appendChild(meta);
  display.appendChild(text);
  body.appendChild(display);

  const volRow = document.createElement('div');
  volRow.className = 'player-volume-row';
  const mute = document.createElement('button');
  mute.className = 'player-mini-btn';
  mute.id = 'player-mute';
  mute.title = 'Mute';
  mute.textContent = 'VOL';
  volRow.appendChild(mute);
  const vol = document.createElement('input');
  vol.className = 'player-slider';
  vol.id = 'player-vol';
  vol.type = 'range';
  vol.min = '0'; vol.max = '100'; vol.value = '80';
  vol.title = 'Volume';
  volRow.appendChild(vol);
  body.appendChild(volRow);

  const progress = document.createElement('div');
  progress.className = 'player-progress';
  progress.id = 'player-progress';
  const fill = document.createElement('div');
  fill.className = 'player-progress-fill';
  fill.id = 'player-progress-fill';
  progress.appendChild(fill);
  body.appendChild(progress);

  const controls = document.createElement('div');
  controls.className = 'player-controls';
  const btn = (id, title, label, opts = {}) => {
    const b = document.createElement('button');
    b.className = 'player-btn' + (opts.extraClass ? ' ' + opts.extraClass : '');
    b.id = id;
    b.title = title;
    b.textContent = label;
    if (opts.hidden) b.style.display = 'none';
    return b;
  };
  controls.appendChild(btn('player-prev', 'Previous', '|◀'));
  controls.appendChild(btn('player-play', 'Play', '▶'));
  controls.appendChild(btn('player-pause', 'Pause', '❚❚', { hidden: true }));
  controls.appendChild(btn('player-stop', 'Stop', '■'));
  controls.appendChild(btn('player-next', 'Next', '▶|'));
  const spacer = document.createElement('span');
  spacer.className = 'player-spacer';
  controls.appendChild(spacer);
  const mini = (id, title, label, extra = '') => {
    const b = document.createElement('button');
    b.className = 'player-mini-btn' + (extra ? ' ' + extra : '');
    b.id = id;
    b.title = title;
    b.textContent = label;
    return b;
  };
  controls.appendChild(mini('player-shuffle', 'Shuffle', 'SHUF', 'player-mini-btn--toggle'));
  controls.appendChild(mini('player-repeat', 'Repeat', 'REP', 'player-mini-btn--toggle'));
  controls.appendChild(mini('player-settings', 'MIDI backend', '⚙'));
  body.appendChild(controls);

  return body;
}

function buildVizBody() {
  const body = document.createElement('div');
  body.className = 'player-body player-body--viz';
  const canvas = document.createElement('canvas');
  canvas.id = 'player-viz';
  canvas.className = 'player-viz';
  canvas.width = 320;
  canvas.height = 120;
  body.appendChild(canvas);
  return body;
}

function buildPlaylistBody() {
  const body = document.createElement('div');
  body.className = 'player-body player-body--playlist';
  const ol = document.createElement('ol');
  ol.className = 'player-playlist';
  ol.id = 'player-playlist';
  body.appendChild(ol);
  return body;
}

// Mounts the three Player windows (controls / viz / playlist) as a single
// group, then re-runs the desktop layout so the trio gets its hardcoded
// position+size (windows.js skips them on boot — they don't exist yet
// because the player is lazy).
export async function mountPlayerWindows() {
  mountApp({
    title: 'Player',
    minId: 'dock-player',
    minimized: true,
    noResize: true,
    group: 'player',
    groupLead: true,
    body: buildControlsBody,
  });
  mountApp({
    title: 'Viz',
    minId: 'dock-viz',
    minimized: true,
    resizeY: true,
    group: 'player',
    body: buildVizBody,
  });
  mountApp({
    title: 'Playlist',
    minId: 'dock-playlist',
    minimized: true,
    resizeY: true,
    group: 'player',
    body: buildPlaylistBody,
  });
  const { layoutWindows } = await import('../../windows.js');
  layoutWindows();
}

// Wire up the player's UI listeners. Called exactly once on first mount.
// Backend doesn't need to exist yet — playerPlay lazily creates it on
// first press.
export function initMusicPlayer() {
  populatePlaylist();
  const viz = document.getElementById('player-viz');
  if (viz) {
    viz.style.cursor = 'pointer';
    viz.title = 'Toggle visualization';
    viz.addEventListener('click', playerToggleViz);
  }
  const progress = document.getElementById('player-progress');
  if (progress) {
    // Pointer-based scrub: pointerdown seeks immediately, pointermove
    // scrubs while the button is held, pointerup commits and releases the
    // capture. The dragging flag suppresses progress-loop overwrites mid-scrub.
    const posSec = (clientX) => {
      if (!player.midi) return 0;
      const r = progress.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      return pct * player.midi.duration;
    };
    progress.addEventListener('pointerdown', (e) => {
      if (!player.midi || !backend) return;
      e.preventDefault();
      progress.setPointerCapture(e.pointerId);
      player.dragging = true;
      seekTo(posSec(e.clientX));
    });
    progress.addEventListener('pointermove', (e) => {
      if (!player.dragging) return;
      seekTo(posSec(e.clientX));
    });
    const release = (e) => {
      if (!player.dragging) return;
      player.dragging = false;
      try { progress.releasePointerCapture(e.pointerId); } catch (err) {}
    };
    progress.addEventListener('pointerup', release);
    progress.addEventListener('pointercancel', release);
  }

  const timeEl = document.getElementById('player-time-cur');
  if (timeEl) {
    timeEl.title = 'Toggle remaining / elapsed';
    timeEl.addEventListener('click', toggleTimeMode);
  }

  // The transport buttons used to use inline onclick="…" because the body
  // markup lived in index.html. Now that buildControlsBody owns the markup,
  // wire play/pause/stop here too.
  const play = document.getElementById('player-play');
  if (play) play.addEventListener('click', playerPlay);
  const pause = document.getElementById('player-pause');
  if (pause) pause.addEventListener('click', playerPause);
  const stop = document.getElementById('player-stop');
  if (stop) stop.addEventListener('click', playerStop);
  const prev = document.getElementById('player-prev');
  if (prev) prev.addEventListener('click', playerPrev);
  const next = document.getElementById('player-next');
  if (next) next.addEventListener('click', playerNext);
  const shuffle = document.getElementById('player-shuffle');
  if (shuffle) shuffle.addEventListener('click', toggleShuffle);
  const repeat = document.getElementById('player-repeat');
  if (repeat) repeat.addEventListener('click', cycleRepeat);
  const mute = document.getElementById('player-mute');
  if (mute) mute.addEventListener('click', toggleMute);
  const vol = document.getElementById('player-vol');
  if (vol) {
    vol.addEventListener('input', (e) => {
      setMasterVolume(parseInt(e.target.value, 10) / 100);
      if (isMuted() && getMasterVolume() > 0) setMuted(false);
      syncVolumeUI();
    });
  }

  updateModeButtons();
  syncVolumeUI();
  setDisplayState('stopped');
  // Player shortcuts are scoped to the player window via setKeyHandler:
  // they only fire while a window in the player group is the active one,
  // which is what every other app already does. No global hijacking.
  const lead = playerLead();
  if (lead) lead.setKeyHandler(onPlayerKey);
}

function onPlayerKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (isTextInput(e)) return false;

  switch (e.key) {
    case ' ':
      if (player.playing) playerPause(); else playerPlay();
      return true;
    case 'ArrowLeft':
      if (e.shiftKey) playerPrev();
      else if (backend && player.midi) seekTo(backend.getPositionSec() - 5);
      return true;
    case 'ArrowRight':
      if (e.shiftKey) playerNext();
      else if (backend && player.midi) seekTo(backend.getPositionSec() + 5);
      return true;
    case 'ArrowUp':
      adjustVolume(0.05);
      return true;
    case 'ArrowDown':
      adjustVolume(-0.05);
      return true;
    case 'm':
    case 'M':
      toggleMute();
      return true;
  }
  return false;
}

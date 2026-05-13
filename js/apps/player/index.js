// MIDI player window: file grid + transport UI + visualizer. All
// scheduling, instrument loading, and note dispatch lives inside the
// backend object that gets injected at init time.
//
// We hand the backend both the parsed MIDI (from @tonejs/midi, for tempo/
// duration metadata and progress display) and the raw .mid ArrayBuffer
// (which FluidSynth's internal SMF player consumes directly).

import { ensureAudio, getAudioCtx, getMasterGain, getAnalyserFFT, getAnalyserWave } from '../../audio.js';
import { activateWindow } from '../../windows.js';
import { showWindowGroup, hideWindowGroup } from '../../dock.js';
import { createBackend } from './backend.js';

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

function ensureBackendInit() {
  if (backendInitPromise) return backendInitPromise;
  ensureAudio();
  backendInitPromise = backend.init(getAudioCtx(), getMasterGain());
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

    list.appendChild(li);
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

export function showPlayer() {
  const lead = playerLead();
  if (lead) showWindowGroup(lead);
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
    player.loadPromise = ensureBackendInit().then(() => backend.loadMidi(player.midi, buf));
    player.loadPromise.catch(e => console.warn('backend loadMidi failed:', e));
  } catch (e) {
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
    else await backend.loadMidi(player.midi, player.midiBuffer);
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
  startVizLoop();
  startProgressLoop();
}

export function playerPause() {
  if (!player.playing) return;
  if (backend) backend.pause();
  player.playing = false;
  document.getElementById('player-play').style.display = '';
  document.getElementById('player-pause').style.display = 'none';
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
  stopProgressLoop();
  stopVizLoop();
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
    player.loadPromise = backend.loadMidi(player.midi, player.midiBuffer);
    await player.loadPromise;
  }
  if (wasPlaying) {
    await backend.play(pos);
    player.playing = true;
    document.getElementById('player-play').style.display = 'none';
    document.getElementById('player-pause').style.display = '';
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

// Right-click anywhere in the Player trio brings up a small context menu
// for picking the MIDI backend. Selection is persisted in localStorage and
// applied via a reload (backend init pulls in CDN scripts + the SoundFont,
// so hot-swapping mid-session isn't worth the complexity).
export function initMusicPlayer(backendInstance) {
  backend = backendInstance;
  populatePlaylist();
  const viz = document.getElementById('player-viz');
  if (viz) {
    viz.style.cursor = 'pointer';
    viz.title = 'Toggle visualization';
    viz.addEventListener('click', playerToggleViz);
  }
  const progress = document.getElementById('player-progress');
  if (progress) {
    progress.addEventListener('click', (e) => {
      if (!player.midi || !backend) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const newSec = pct * player.midi.duration;
      backend.seek(newSec);
      document.getElementById('player-time-cur').textContent = formatTime(newSec);
      document.getElementById('player-progress-fill').style.width = (pct * 100) + '%';
    });
  }
}

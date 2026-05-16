// Web Audio plumbing: a single AudioContext, a master gain that backends
// route into, and two analyser nodes the visualizer reads from.
//
// All backend-specific logic (instrument loading, drum synthesis, GM patch
// mapping, FluidSynth/SoundFont init) lives in js/backend-*.js — this
// module is intentionally tiny.

import { storage } from './app-state.js';

let audioCtx = null;
let masterGain = null;
let analyserFFT = null;
let analyserWave = null;

// Volume state lives here so the slider can adjust it before the AudioContext
// has been created (no audio plays until the user actually clicks ▶, but the
// slider is interactive immediately on page load).
function clampVol(v) { return Math.max(0, Math.min(1, v)); }
let desiredVolume = clampVol(storage.getNumber('cb-volume', 0.8));
let muted = storage.getBool('cb-muted', false);

function effectiveGain() { return muted ? 0 : desiredVolume; }

export function getAudioCtx() { return audioCtx; }
export function getMasterGain() { return masterGain; }
export function getAnalyserFFT() { return analyserFFT; }
export function getAnalyserWave() { return analyserWave; }
export function getMasterVolume() { return desiredVolume; }
export function isMuted() { return muted; }
export function setMasterVolume(v) {
  desiredVolume = clampVol(v);
  storage.setNumber('cb-volume', desiredVolume);
  if (masterGain) masterGain.gain.value = effectiveGain();
  emitAudioChange();
}
export function setMuted(m) {
  muted = !!m;
  storage.setBool('cb-muted', muted);
  if (masterGain) masterGain.gain.value = effectiveGain();
  emitAudioChange();
}

// Subscribe to volume / mute changes so UI surfaces (the taskbar
// volume tray, etc.) can re-render without polling.
const audioListeners = new Set();
export function onAudioChange(fn) {
  audioListeners.add(fn);
  return () => audioListeners.delete(fn);
}
function emitAudioChange() {
  for (const fn of audioListeners) {
    try { fn(); } catch (e) { console.error('[audio] listener threw:', e); }
  }
}

export function ensureAudio() {
  if (audioCtx) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  masterGain = audioCtx.createGain();
  masterGain.gain.value = effectiveGain();
  masterGain.connect(audioCtx.destination);
  analyserFFT = audioCtx.createAnalyser();
  analyserFFT.fftSize = 128;
  analyserFFT.smoothingTimeConstant = 0.75;
  analyserWave = audioCtx.createAnalyser();
  // Larger fftSize = longer audio window per frame = slower-feeling motion
  // (consecutive frames overlap heavily, so the shape evolves gradually).
  analyserWave.fftSize = 4096;
  masterGain.connect(analyserFFT);
  masterGain.connect(analyserWave);
}

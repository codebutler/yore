// Web Audio plumbing: a single AudioContext, a master gain that backends
// route into, and two analyser nodes the visualizer reads from.
//
// All backend-specific logic (instrument loading, drum synthesis, GM patch
// mapping, FluidSynth/SoundFont init) lives in js/backend-*.js — this
// module is intentionally tiny.

let audioCtx = null;
let masterGain = null;
let analyserFFT = null;
let analyserWave = null;

// Volume state lives here so the slider can adjust it before the AudioContext
// has been created (no audio plays until the user actually clicks ▶, but the
// slider is interactive immediately on page load).
let desiredVolume = clampVol(parseFloat(localStorage.getItem('cb-volume')));
if (!Number.isFinite(desiredVolume)) desiredVolume = 0.8;
let muted = localStorage.getItem('cb-muted') === '1';

function clampVol(v) { return Math.max(0, Math.min(1, v)); }
function effectiveGain() { return muted ? 0 : desiredVolume; }

export function getAudioCtx() { return audioCtx; }
export function getMasterGain() { return masterGain; }
export function getAnalyserFFT() { return analyserFFT; }
export function getAnalyserWave() { return analyserWave; }
export function getMasterVolume() { return desiredVolume; }
export function isMuted() { return muted; }
export function setMasterVolume(v) {
  desiredVolume = clampVol(v);
  localStorage.setItem('cb-volume', String(desiredVolume));
  if (masterGain) masterGain.gain.value = effectiveGain();
}
export function setMuted(m) {
  muted = !!m;
  localStorage.setItem('cb-muted', muted ? '1' : '0');
  if (masterGain) masterGain.gain.value = effectiveGain();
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

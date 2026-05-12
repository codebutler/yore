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

export function getAudioCtx() { return audioCtx; }
export function getMasterGain() { return masterGain; }
export function getAnalyserFFT() { return analyserFFT; }
export function getAnalyserWave() { return analyserWave; }

export function ensureAudio() {
  if (audioCtx) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  masterGain = audioCtx.createGain();
  masterGain.gain.value = 0.8;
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

// Web Audio plumbing: a single AudioContext, a master gain that backends
// route into, and two analyser nodes the visualizer reads from.
//
// All backend-specific synthesis logic (instrument loading, drum synthesis,
// GM patch mapping, FluidSynth/SoundFont init) lives in the MIDI backend
// modules (js/midi-fluidsynth.js + js/apps/amp/backend-*.js) — this module is
// intentionally tiny. It does host the shared script/worklet loaders those
// backends bootstrap from (see loadScript / loadWorkletModule below).

import { storage } from "./app-state.js";
import { property as busProperty } from "./bus.js";

export const TOPIC_AUDIO = "cb.audio";

let audioCtx = null;
let masterGain = null;
let analyserFFT = null;
let analyserWave = null;

// Volume state lives here so the slider can adjust it before the AudioContext
// has been created (no audio plays until the user actually clicks ▶, but the
// slider is interactive immediately on page load).
function clampVol(v) {
  return Math.max(0, Math.min(1, v));
}
let desiredVolume = clampVol(storage.getNumber("cb-volume", 0.8));
let muted = storage.getBool("cb-muted", false);

// Bus property mirroring volume + mute state. Subscribers receive the
// full snapshot { volume, muted } on each change.
export const audioProp = busProperty(TOPIC_AUDIO, { volume: desiredVolume, muted });

function effectiveGain() {
  return muted ? 0 : desiredVolume;
}

export function getAudioCtx() {
  return audioCtx;
}
export function getMasterGain() {
  return masterGain;
}
export function getAnalyserFFT() {
  return analyserFFT;
}
export function getAnalyserWave() {
  return analyserWave;
}
export function getMasterVolume() {
  return desiredVolume;
}
export function isMuted() {
  return muted;
}
export function setMasterVolume(v) {
  desiredVolume = clampVol(v);
  storage.setNumber("cb-volume", desiredVolume);
  if (masterGain) masterGain.gain.value = effectiveGain();
  audioProp.set({ volume: desiredVolume, muted });
}
export function setMuted(m) {
  muted = !!m;
  storage.setBool("cb-muted", muted);
  if (masterGain) masterGain.gain.value = effectiveGain();
  audioProp.set({ volume: desiredVolume, muted });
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

// Lazy <script> loader for the synth UMD bundles. Cached per URL so a backend
// can call it freely during init without re-injecting the tag.
const _loadedScripts = new Map(); // url -> Promise

export function loadScript(url) {
  if (_loadedScripts.has(url)) return _loadedScripts.get(url);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load: " + url));
    document.head.appendChild(s);
  });
  _loadedScripts.set(url, p);
  return p;
}

// audioWorklet.addModule throws if called twice for the same URL on the same
// context. Cache per (ctx, url) so backends can call it freely during init.
const _loadedWorkletModules = new WeakMap();
export function loadWorkletModule(audioCtx, url) {
  let perCtx = _loadedWorkletModules.get(audioCtx);
  if (!perCtx) {
    perCtx = new Map();
    _loadedWorkletModules.set(audioCtx, perCtx);
  }
  if (perCtx.has(url)) return perCtx.get(url);
  const p = audioCtx.audioWorklet.addModule(url);
  perCtx.set(url, p);
  return p;
}

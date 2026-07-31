// Web Audio plumbing: a single AudioContext, a master gain that backends
// route into, and two analyser nodes the visualizer reads from.
//
// All backend-specific synthesis logic (instrument loading, drum synthesis,
// GM patch mapping, FluidSynth/SoundFont init) lives in the MIDI backend
// modules (js/midi-fluidsynth.js + js/apps/amp/backend-*.js) — this module is
// intentionally tiny. It does host the shared script/worklet loaders those
// backends bootstrap from (see loadScript / loadWorkletModule below).

import { storage } from "./app-state.ts";
import { property as busProperty } from "./bus.ts";

export const TOPIC_AUDIO = "yore.audio";

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let analyserFFT: AnalyserNode | null = null;
let analyserWave: AnalyserNode | null = null;

// Volume state lives here so the slider can adjust it before the AudioContext
// has been created (no audio plays until the user actually clicks ▶, but the
// slider is interactive immediately on page load).
function clampVol(v: number) {
  return Math.max(0, Math.min(1, v));
}
let desiredVolume = clampVol(storage.getNumber("yore-volume", 0.8));
let muted = storage.getBool("yore-muted", false);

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
export function setMasterVolume(v: number) {
  desiredVolume = clampVol(v);
  storage.setNumber("yore-volume", desiredVolume);
  if (masterGain) masterGain.gain.value = effectiveGain();
  audioProp.set({ volume: desiredVolume, muted });
}
export function setMuted(m: boolean) {
  muted = !!m;
  storage.setBool("yore-muted", muted);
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

// Short one-shot tone — a "system beep" for scripts, alerts, etc. Routes
// through the master gain so the user's volume / mute settings apply. Safe to
// call before any user-gesture audio unlock — browsers that block autoplay just
// suspend until the next interaction.
//
// Defaults reproduce the classic flat square beep (Buzz, Slide). Pass `type`
// for a softer waveform and `decay` (seconds) for a smooth ding: a brief attack
// ramp (no onset click) into an exponential decay, instead of a flat tone with
// a hard stop. With `decay` set, `duration` is ignored — the envelope defines
// the length.
export function beep({
  freq = 880,
  duration = 0.12,
  volume = 0.05,
  type = "square" as OscillatorType,
  decay = 0,
} = {}) {
  try {
    ensureAudio();
    const ctx = audioCtx;
    const master = masterGain;
    if (!ctx || !master) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    osc.connect(gain).connect(master);
    if (decay > 0) {
      const t0 = ctx.currentTime;
      const attack = 0.004;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(volume, t0 + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
      osc.start(t0);
      osc.stop(t0 + attack + decay + 0.02);
    } else {
      gain.gain.value = volume;
      osc.start();
      osc.stop(ctx.currentTime + duration);
    }
  } catch {
    /* ignore — no audio, autoplay blocked, etc. */
  }
}

// Lazy <script> loader for the synth UMD bundles. Cached per URL so a backend
// can call it freely during init without re-injecting the tag.
const _loadedScripts = new Map<string, Promise<void>>(); // url -> Promise

export function loadScript(url: string): Promise<void> {
  const cached = _loadedScripts.get(url);
  if (cached) return cached;
  const p = new Promise<void>((resolve, reject) => {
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
const _loadedWorkletModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
export function loadWorkletModule(audioCtx: BaseAudioContext, url: string): Promise<void> {
  let perCtx = _loadedWorkletModules.get(audioCtx);
  if (!perCtx) {
    perCtx = new Map();
    _loadedWorkletModules.set(audioCtx, perCtx);
  }
  const cached = perCtx.get(url);
  if (cached) return cached;
  const p = audioCtx.audioWorklet.addModule(url);
  perCtx.set(url, p);
  return p;
}

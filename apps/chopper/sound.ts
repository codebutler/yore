// Web Audio synthesis for Chopper. The AudioContext is the SYSTEM one
// (sdk/platform/audio.ts's ensureAudio/getAudioCtx) — created lazily on the
// first ensure() so we don't run afoul of the browser autoplay policy or fail
// to load in headless/SSR environments. Chopper keeps its OWN master
// gain wired straight to ctx.destination (deliberately NOT the system
// getMasterGain(), so the desktop volume/mute controls don't move the
// game's mix); that gain is what mute toggles. Mute state persists via
// the app-state storage seam under 'yore.chopper.mute'.
//
// All public sound functions call ensure() themselves — callers can
// invoke them unconditionally without checking module state.
//
// This file is no-DOM app code (tsconfig.nodom.json): it never names a
// Web Audio or localStorage type. The node types below are DERIVED from
// the sdk/platform/audio.ts seam's own return types, so the shape is declared
// in exactly zero places here.

import { ensureAudio, getAudioCtx } from "../../../sdk/platform/audio.ts";
import { storage } from "../../../sdk/system/prefs/app-state.ts";

const STORAGE_KEY = "yore.chopper.mute";

type AudioCtx = NonNullable<ReturnType<typeof getAudioCtx>>;
type Gain = ReturnType<AudioCtx["createGain"]>;
type Biquad = ReturnType<AudioCtx["createBiquadFilter"]>;
type BufferSource = ReturnType<AudioCtx["createBufferSource"]>;

let ctx: AudioCtx | null = null;
let master: Gain | null = null;
let rotor: { src: BufferSource; gain: Gain; lp: Biquad } | null = null;

// Persisted mute preference (storage.getBool already swallows the
// private-mode / quota throws, and encodes '1'/'0' — byte-identical to
// what this key held before).
let muted = storage.getBool(STORAGE_KEY);

// Lazy AudioContext acquisition. Returns null in environments without
// Web Audio (test/SSR) so callers no-op rather than throw.
function ensure(): AudioCtx | null {
  if (ctx) return ctx;
  try {
    ensureAudio();
  } catch {
    return null;
  }
  const ac = getAudioCtx();
  if (!ac) return null;
  ctx = ac;
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.5;
  master.connect(ctx.destination);
  return ctx;
}

export function setMuted(v: boolean) {
  muted = !!v;
  storage.setBool(STORAGE_KEY, muted);
  if (master && ctx) {
    const t = ctx.currentTime + 0.05;
    master.gain.linearRampToValueAtTime(muted ? 0 : 0.5, t);
  }
}

export function isMuted() {
  return muted;
}

// ── Continuous rotor sound (chopper alive) ──────────────────────────
// Pink-ish noise (white noise through a lowpass) loops; gain + cutoff
// scale with chopper speed so a hovering chopper sounds different
// from a strafing one.

export function startRotor() {
  const ac = ensure();
  if (!ac || !master) return;
  if (rotor) return;
  const buf = ac.createBuffer(1, ac.sampleRate * 1, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.4;
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const lp = ac.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 600;
  const gain = ac.createGain();
  gain.gain.value = 0.15;
  src.connect(lp);
  lp.connect(gain);
  gain.connect(master);
  src.start();
  rotor = { src, gain, lp };
}

export function stopRotor() {
  if (!rotor) return;
  try {
    rotor.src.stop();
  } catch {}
  rotor = null;
}

export function setRotorIntensity(v: number) {
  if (!rotor) return;
  const c = Math.min(1, Math.max(0, v));
  rotor.gain.gain.value = 0.1 + 0.15 * c;
  rotor.lp.frequency.value = 400 + 800 * c;
}

// ── One-shot helpers ────────────────────────────────────────────────

function blip(
  freq: number,
  ms: number,
  type: "sine" | "square" | "sawtooth" | "triangle" = "sine",
  gain = 0.3,
) {
  const ac = ensure();
  if (!ac || !master) return;
  const o = ac.createOscillator();
  const gn = ac.createGain();
  o.type = type;
  o.frequency.value = freq;
  gn.gain.value = gain;
  o.connect(gn);
  gn.connect(master);
  o.start();
  o.stop(ac.currentTime + ms / 1000);
  gn.gain.linearRampToValueAtTime(0, ac.currentTime + ms / 1000);
}

function noiseBurst(ms: number, freq: number, bw: number, gain = 0.4) {
  const ac = ensure();
  if (!ac || !master) return;
  const buf = ac.createBuffer(1, (ac.sampleRate * ms) / 1000, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = ac.createBufferSource();
  src.buffer = buf;
  const bp = ac.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = freq / Math.max(1, bw);
  const gn = ac.createGain();
  gn.gain.value = gain;
  src.connect(bp);
  bp.connect(gn);
  gn.connect(master);
  src.start();
  gn.gain.linearRampToValueAtTime(0, ac.currentTime + ms / 1000);
}

// ── Public one-shots ────────────────────────────────────────────────

export function gun() {
  noiseBurst(40, 1500, 800, 0.4);
}

export function bomb() {
  // Descending whistle from 1000 Hz down to 200 Hz over 0.6 s.
  const ac = ensure();
  if (!ac || !master) return;
  const o = ac.createOscillator();
  const gn = ac.createGain();
  o.type = "sine";
  o.frequency.value = 1000;
  gn.gain.value = 0.18;
  o.frequency.linearRampToValueAtTime(200, ac.currentTime + 0.6);
  o.connect(gn);
  gn.connect(master);
  o.start();
  o.stop(ac.currentTime + 0.6);
  gn.gain.linearRampToValueAtTime(0, ac.currentTime + 0.6);
}

export function explosion() {
  noiseBurst(200, 200, 200, 0.5);
  blip(60, 200, "sine", 0.25);
}

export function missileLock() {
  blip(1800, 60, "sine", 0.25);
}
export function missileFire() {
  noiseBurst(220, 600, 400, 0.4);
}
export function engineerClaim() {
  blip(880, 80);
  setTimeout(() => blip(1320, 100), 90);
}
export function baseHit() {
  noiseBurst(600, 120, 80, 0.55);
}
export function pip() {
  blip(880, 60, "sine", 0.18);
}

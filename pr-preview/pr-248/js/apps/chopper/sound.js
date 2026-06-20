// Web Audio synthesis for Chopper. Lazy AudioContext (created on the
// first ensure() so we don't run afoul of the browser autoplay policy
// or fail to load in headless/SSR environments). Master gain is
// toggled by mute; mute state persists in localStorage under
// 'cb.chopper.mute' (try/catch-wrapped for Safari private mode).
//
// All public sound functions call ensure() themselves — callers can
// invoke them unconditionally without checking module state.

const STORAGE_KEY = "cb.chopper.mute";

let ctx = null;
let master = null;
let rotor = null;

// Read persisted mute preference. Wrapped in try/catch because
// localStorage throws in Safari private mode and a few embedded
// browser contexts.
let muted = (() => {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
})();

// Lazy AudioContext factory. Returns null in environments without
// Web Audio (test/SSR) so callers no-op rather than throw.
function ensure() {
  if (ctx) return ctx;
  const Ctor = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
  if (!Ctor) return null;
  ctx = new Ctor();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.5;
  master.connect(ctx.destination);
  return ctx;
}

export function setMuted(v) {
  muted = !!v;
  try {
    localStorage.setItem(STORAGE_KEY, muted ? "1" : "0");
  } catch {}
  if (master) {
    const t = (ctx?.currentTime || 0) + 0.05;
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
  if (!ensure()) return;
  if (rotor) return;
  const buf = ctx.createBuffer(1, ctx.sampleRate * 1, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.4;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 600;
  const gain = ctx.createGain();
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

export function setRotorIntensity(v) {
  if (!rotor) return;
  const c = Math.min(1, Math.max(0, v));
  rotor.gain.gain.value = 0.1 + 0.15 * c;
  rotor.lp.frequency.value = 400 + 800 * c;
}

// ── One-shot helpers ────────────────────────────────────────────────

function blip(freq, ms, type = "sine", gain = 0.3) {
  if (!ensure()) return;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.value = gain;
  o.connect(g);
  g.connect(master);
  o.start();
  o.stop(ctx.currentTime + ms / 1000);
  g.gain.linearRampToValueAtTime(0, ctx.currentTime + ms / 1000);
}

function noiseBurst(ms, freq, bw, gain = 0.4) {
  if (!ensure()) return;
  const buf = ctx.createBuffer(1, (ctx.sampleRate * ms) / 1000, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = freq / Math.max(1, bw);
  const g = ctx.createGain();
  g.gain.value = gain;
  src.connect(bp);
  bp.connect(g);
  g.connect(master);
  src.start();
  g.gain.linearRampToValueAtTime(0, ctx.currentTime + ms / 1000);
}

// ── Public one-shots ────────────────────────────────────────────────

export function gun() {
  noiseBurst(40, 1500, 800, 0.4);
}

export function bomb() {
  // Descending whistle from 1000 Hz down to 200 Hz over 0.6 s.
  if (!ensure()) return;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = "sine";
  o.frequency.value = 1000;
  g.gain.value = 0.18;
  o.frequency.linearRampToValueAtTime(200, ctx.currentTime + 0.6);
  o.connect(g);
  g.connect(master);
  o.start();
  o.stop(ctx.currentTime + 0.6);
  g.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.6);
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

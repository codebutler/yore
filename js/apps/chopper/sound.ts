// Web Audio synthesis for Chopper. Lazy AudioContext (created on the
// first ensure() so we don't run afoul of the browser autoplay policy
// or fail to load in headless/SSR environments). Master gain is
// toggled by mute; mute state persists in localStorage under
// 'chopper.mute' (try/catch-wrapped for Safari private mode).
//
// All public sound functions call ensure() themselves — callers can
// invoke them unconditionally without checking module state.
//
// Audio context and nodes are typed as unknown at module scope to avoid
// holding DOM/Audio API references in nodom code; actual types are only
// used within function implementations where the Audio API is available.
//
// eslint-disable typescript/no-explicit-any — Audio API casts are necessary

const STORAGE_KEY = "chopper.mute";

let ctx: unknown = null;
let master: unknown = null;
let rotor: { src: unknown; gain: unknown; lp: unknown } | null = null;

// Read persisted mute preference. Wrapped in try/catch because
// localStorage throws in Safari private mode and a few embedded
// browser contexts.
let muted = (() => {
  try {
    const g = globalThis as unknown as Record<string, unknown>;
    const localStorage = g.localStorage as unknown;
    return (localStorage as any)?.getItem?.(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
})();

// Lazy AudioContext factory. Returns null in environments without
// Web Audio (test/SSR) so callers no-op rather than throw.
function ensure(): unknown {
  if (ctx) return ctx;
  // Access AudioContext from window via unknown cast to avoid importing DOM types
  const g = globalThis as unknown as Record<string, unknown>;
  const w = g.window as unknown as Record<string, unknown>;
  const Ctor = typeof w !== "undefined" && (w.AudioContext || w.webkitAudioContext);
  if (!Ctor) return null;
  // Create AudioContext and wiring, casting to any at call sites only
  ctx = new (Ctor as any)();
  const ctxAny = ctx as any;
  master = ctxAny.createGain();
  (master as any).gain.value = muted ? 0 : 0.5;
  (master as any).connect(ctxAny.destination);
  return ctx;
}

export function setMuted(v: boolean) {
  muted = !!v;
  try {
    const g = globalThis as unknown as Record<string, unknown>;
    const localStorage = g.localStorage as unknown;
    (localStorage as any)?.setItem?.(STORAGE_KEY, muted ? "1" : "0");
  } catch {}
  if (master) {
    const t = ((ctx as any)?.currentTime || 0) + 0.05;
    (master as any).gain.linearRampToValueAtTime(muted ? 0 : 0.5, t);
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
  const acAny = ac as any;
  const buf = acAny.createBuffer(1, acAny.sampleRate * 1, acAny.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.4;
  const src = acAny.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const lp = acAny.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 600;
  const gain = acAny.createGain();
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
    (rotor.src as any).stop();
  } catch {}
  rotor = null;
}

export function setRotorIntensity(v: number) {
  if (!rotor) return;
  const c = Math.min(1, Math.max(0, v));
  (rotor.gain as any).gain.value = 0.1 + 0.15 * c;
  (rotor.lp as any).frequency.value = 400 + 800 * c;
}

// ── One-shot helpers ────────────────────────────────────────────────

function blip(freq: number, ms: number, type: string = "sine", gain = 0.3) {
  const ac = ensure();
  if (!ac || !master) return;
  const acAny = ac as any;
  const o = acAny.createOscillator();
  const g = acAny.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.value = gain;
  o.connect(g);
  g.connect(master);
  o.start();
  o.stop(acAny.currentTime + ms / 1000);
  g.gain.linearRampToValueAtTime(0, acAny.currentTime + ms / 1000);
}

function noiseBurst(ms: number, freq: number, bw: number, gain = 0.4) {
  const ac = ensure();
  if (!ac || !master) return;
  const acAny = ac as any;
  const buf = acAny.createBuffer(1, (acAny.sampleRate * ms) / 1000, acAny.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = acAny.createBufferSource();
  src.buffer = buf;
  const bp = acAny.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = freq / Math.max(1, bw);
  const g = acAny.createGain();
  g.gain.value = gain;
  src.connect(bp);
  bp.connect(g);
  g.connect(master);
  src.start();
  g.gain.linearRampToValueAtTime(0, acAny.currentTime + ms / 1000);
}

// ── Public one-shots ────────────────────────────────────────────────

export function gun() {
  noiseBurst(40, 1500, 800, 0.4);
}

export function bomb() {
  // Descending whistle from 1000 Hz down to 200 Hz over 0.6 s.
  const ac = ensure();
  if (!ac || !master) return;
  const acAny = ac as any;
  const o = acAny.createOscillator();
  const g = acAny.createGain();
  o.type = "sine";
  o.frequency.value = 1000;
  g.gain.value = 0.18;
  o.frequency.linearRampToValueAtTime(200, acAny.currentTime + 0.6);
  o.connect(g);
  g.connect(master);
  o.start();
  o.stop(acAny.currentTime + 0.6);
  g.gain.linearRampToValueAtTime(0, acAny.currentTime + 0.6);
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

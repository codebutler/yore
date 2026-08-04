// Web Audio synthesis for Chopper. Routes audio through the system
// audio context (js/audio.ts seams) to avoid direct DOM access.
// Mute state is managed by the driver (chopper-window.ts).

import { getAudioCtx, getMasterGain } from "../../audio.ts";

let rotor: { src: unknown; gain: unknown; lp: unknown } | null = null;
let muted = false;

export function setMuted(v: boolean) {
  muted = !!v;
  const master = getMasterGain();
  if (master) {
    const ac = getAudioCtx();
    const t = (ac?.currentTime || 0) + 0.05;
    const mgain = master as unknown as Record<string, unknown>;
    (mgain.gain as unknown as Record<string, Function>).linearRampToValueAtTime(muted ? 0 : 0.5, t);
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
  const ac = getAudioCtx();
  const master = getMasterGain();
  if (!ac || !master) return;
  if (rotor) return;

  const buf = ac.createBuffer(1, ac.sampleRate * 1, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.4;

  const src = ac.createBufferSource();
  src.buffer = buf;
  src.loop = true;

  const lp = ac.createBiquadFilter();
  (lp as unknown as Record<string, unknown>).type = "lowpass";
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
    const src = rotor.src as unknown as Record<string, Function>;
    src.stop();
  } catch {}
  rotor = null;
}

export function setRotorIntensity(v: number) {
  if (!rotor) return;
  const c = Math.min(1, Math.max(0, v));
  const gain = rotor.gain as unknown as Record<string, unknown>;
  (gain.gain as unknown as Record<string, unknown>).value = 0.1 + 0.15 * c;
  const lp = rotor.lp as unknown as Record<string, unknown>;
  (lp.frequency as unknown as Record<string, unknown>).value = 400 + 800 * c;
}

// ── One-shot helpers ────────────────────────────────────────────────

function blip(freq: number, ms: number, type: string = "sine", gain = 0.3) {
  const ac = getAudioCtx();
  const master = getMasterGain();
  if (!ac || !master) return;

  const o = ac.createOscillator();
  const g = ac.createGain();
  (o as unknown as Record<string, unknown>).type = type;
  o.frequency.value = freq;
  g.gain.value = gain;
  o.connect(g);
  g.connect(master);
  o.start();
  o.stop(ac.currentTime + ms / 1000);
  g.gain.linearRampToValueAtTime(0, ac.currentTime + ms / 1000);
}

function noiseBurst(ms: number, freq: number, bw: number, gain = 0.4) {
  const ac = getAudioCtx();
  const master = getMasterGain();
  if (!ac || !master) return;

  const buf = ac.createBuffer(1, (ac.sampleRate * ms) / 1000, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

  const src = ac.createBufferSource();
  src.buffer = buf;

  const bp = ac.createBiquadFilter();
  (bp as unknown as Record<string, unknown>).type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = freq / Math.max(1, bw);

  const g = ac.createGain();
  g.gain.value = gain;

  src.connect(bp);
  bp.connect(g);
  g.connect(master);
  src.start();
  g.gain.linearRampToValueAtTime(0, ac.currentTime + ms / 1000);
}

// ── Public one-shots ────────────────────────────────────────────────

export function gun() {
  noiseBurst(40, 1500, 800, 0.4);
}

export function bomb() {
  // Descending whistle from 1000 Hz down to 200 Hz over 0.6 s.
  const ac = getAudioCtx();
  const master = getMasterGain();
  if (!ac || !master) return;

  const o = ac.createOscillator();
  const g = ac.createGain();
  (o as unknown as Record<string, unknown>).type = "sine";
  o.frequency.value = 1000;
  g.gain.value = 0.18;
  o.frequency.linearRampToValueAtTime(200, ac.currentTime + 0.6);
  o.connect(g);
  g.connect(master);
  o.start();
  o.stop(ac.currentTime + 0.6);
  g.gain.linearRampToValueAtTime(0, ac.currentTime + 0.6);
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

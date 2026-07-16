// Synthesized sound effects shared by Solitaire + Hearts. Web Audio
// synthesis, no samples.
// Lazy-creates its own AudioContext on first play (must happen inside a
// user gesture, which clicking/dragging a card always is).
//
// Cues:
//   deal    — soft pop, dealing a card
//   flip    — paper flutter (filtered noise)
//   place   — clean tap, dropping into a slot
//   invalid — short downward chirp
//   win     — small ascending arpeggio
//
// Master mute lives in localStorage as cb-cards-muted. App's "mute"
// toggle just calls setMuted(); state survives reloads.

import { storage } from "../app-state.js";

let ctx: {
  createGain: () => any;
  destination: any;
  currentTime: number;
  sampleRate: any;
  createBuffer: (arg0: number, arg1: number, arg2: any) => any;
  createOscillator: () => any;
  createBufferSource: () => any;
  createBiquadFilter: () => any;
  state: string;
  resume: () => void;
} | null = null;
let master: { gain: { value: number }; connect: (arg0: any) => void } | null = null;
let muted = storage.getBool("cb-cards-muted", false);

function ensureCtx() {
  if (ctx) return ctx;
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master!.gain.value = muted ? 0 : 0.5;
    master!.connect(ctx.destination);
  } catch {
    ctx = null;
  }
  return ctx;
}

export function isMuted() {
  return muted;
}
export function setMuted(m: boolean) {
  muted = !!m;
  storage.setBool("cb-cards-muted", muted);
  if (master) master.gain.value = muted ? 0 : 0.5;
}

function envGain(start: number, attack: number, peak: number, decay: number, end: number) {
  const g = ctx!.createGain();
  const t = ctx!.currentTime;
  g.gain.setValueAtTime(start, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(Math.max(end, 0.0001), t + attack + decay);
  return g;
}

function noiseBuffer(durationSec: number, type = "white") {
  const sr = ctx!.sampleRate;
  const len = Math.max(1, Math.floor(durationSec * sr));
  const buf = ctx!.createBuffer(1, len, sr);
  const data = buf.getChannelData(0);
  if (type === "white") {
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  } else if (type === "pink") {
    let b0 = 0,
      b1 = 0,
      b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99 * b0 + 0.0555 * w;
      b1 = 0.96 * b1 + 0.2965 * w;
      b2 = 0.57 * b2 + 1.0526 * w;
      data[i] = (b0 + b1 + b2 + w * 0.18) * 0.18;
    }
  }
  return buf;
}

function playTone(freq: number, dur: number, type = "sine", vol = 0.2) {
  if (!ensureCtx() || muted) return;
  const o = ctx!.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  const g = envGain(0, 0.005, vol, dur, 0.0001);
  o.connect(g).connect(master);
  o.start();
  o.stop(ctx!.currentTime + 0.005 + dur + 0.02);
}

function playNoise(durationSec: number, filterFreq: number, vol = 0.2, type = "white") {
  if (!ensureCtx() || muted) return;
  const src = ctx!.createBufferSource();
  src.buffer = noiseBuffer(durationSec, type);
  const filt = ctx!.createBiquadFilter();
  filt.type = "bandpass";
  filt.frequency.value = filterFreq;
  filt.Q.value = 1.2;
  const g = envGain(0, 0.003, vol, durationSec, 0.0001);
  src.connect(filt).connect(g).connect(master);
  src.start();
  src.stop(ctx!.currentTime + durationSec + 0.02);
}

export function play(cue: string) {
  if (!ensureCtx() || muted) return;
  if (ctx!.state === "suspended") ctx!.resume();
  switch (cue) {
    case "deal":
      playTone(440, 0.06, "triangle", 0.12);
      playNoise(0.05, 2400, 0.08);
      break;
    case "flip":
      playNoise(0.06, 3500, 0.14, "pink");
      break;
    case "place":
      playTone(700, 0.04, "square", 0.06);
      playTone(280, 0.08, "sine", 0.1);
      break;
    case "invalid":
      // descending chirp
      {
        const o = ctx!.createOscillator();
        o.type = "sawtooth";
        o.frequency.setValueAtTime(360, ctx!.currentTime);
        o.frequency.exponentialRampToValueAtTime(120, ctx!.currentTime + 0.15);
        const g = envGain(0, 0.005, 0.1, 0.15, 0.0001);
        o.connect(g).connect(master);
        o.start();
        o.stop(ctx!.currentTime + 0.18);
      }
      break;
    case "win":
      // Major arpeggio C-E-G-C
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        setTimeout(() => playTone(f, 0.18, "triangle", 0.16), i * 90);
      });
      break;
  }
}

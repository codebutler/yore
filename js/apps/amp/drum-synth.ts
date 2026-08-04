// js/apps/amp/drum-synth.ts — synthesized drum kit for the soundfont-player
// backend (backend-soundfont.ts's GM soundfont set has no drum samples).
// Extracted verbatim from backend-soundfont.ts's old `_play*` methods during
// the #807 DOM-free port: each function takes the shared AudioContext +
// destination node + the WebAudio time at which the hit should sound, and
// schedules whatever oscillators/noise + envelopes the voice needs.
//
// Stays DOM-typed / not ported to the strict no-DOM .ts gate (mirrors
// js/apps/groove/drums.ts's posture, #438 F3 audit precedent): every function
// takes a live AudioContext/AudioNode — lib-dom types the no-DOM tsconfig
// (tsconfig.nodom.json, lib es2022+webworker) deliberately excludes — so this
// module registers in tsconfig.drivers.json instead (real `dom` lib, zero
// `any`), which also exempts it from the no-DOM gate.
//
// The EXPORTED seam is opaque (`.claude/rules/gui-apps.md`: "keep the driver's
// exported seam opaque — `unknown` params / structural interfaces"): the lone
// export, `playDrumHit(dest, noteNum, when, velocity)`, takes `dest: unknown`
// and casts it to `AudioNode` ONCE at its entry, then hands the real node to
// the private voice functions below. backend-soundfont.ts (ported, DOM-free)
// imports it directly — no cast at the call site — and gets back opaque
// `Stoppable` handles to push onto its own scheduledNodes cleanup list.

import { getAudioCtx } from "../../audio.ts";

/** Anything schedulable-then-stoppable — mirrors backend-soundfont.ts's own
 *  `Stoppable` type (soundfont handles + raw source nodes share this shape). */
export interface Stoppable {
  stop(when?: number): void;
}

function playKick(dest: AudioNode, when: number, v: number): Stoppable[] {
  const audioCtx = getAudioCtx()!;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.frequency.setValueAtTime(150, when);
  osc.frequency.exponentialRampToValueAtTime(45, when + 0.14);
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(0.95 * v, when + 0.005);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.2);
  osc.connect(g);
  g.connect(dest);
  osc.start(when);
  osc.stop(when + 0.25);
  return [osc];
}

function playSnare(dest: AudioNode, when: number, v: number): Stoppable[] {
  const audioCtx = getAudioCtx()!;
  const osc = audioCtx.createOscillator();
  osc.type = "triangle";
  osc.frequency.value = 210;
  const oscG = audioCtx.createGain();
  oscG.gain.setValueAtTime(0.4 * v, when);
  oscG.gain.exponentialRampToValueAtTime(0.001, when + 0.09);
  osc.connect(oscG);
  oscG.connect(dest);
  osc.start(when);
  osc.stop(when + 0.1);

  const bufLen = Math.floor(audioCtx.sampleRate * 0.15);
  const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) d[i] = Math.random() * 2 - 1;
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const hp = audioCtx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 1500;
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.55 * v, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.12);
  src.connect(hp);
  hp.connect(g);
  g.connect(dest);
  src.start(when);
  src.stop(when + 0.15);

  return [osc, src];
}

function playHat(dest: AudioNode, when: number, v: number, decay: number): Stoppable[] {
  const audioCtx = getAudioCtx()!;
  const bufLen = Math.floor(audioCtx.sampleRate * decay);
  const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) d[i] = Math.random() * 2 - 1;
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const hp = audioCtx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 7000;
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.22 * v, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + decay);
  src.connect(hp);
  hp.connect(g);
  g.connect(dest);
  src.start(when);
  src.stop(when + decay + 0.02);
  return [src];
}

function playCymbal(dest: AudioNode, when: number, v: number): Stoppable[] {
  const audioCtx = getAudioCtx()!;
  const bufLen = Math.floor(audioCtx.sampleRate * 0.6);
  const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufLen, 1.2);
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const hp = audioCtx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 4500;
  const g = audioCtx.createGain();
  g.gain.value = 0.28 * v;
  src.connect(hp);
  hp.connect(g);
  g.connect(dest);
  src.start(when);
  src.stop(when + 0.65);
  return [src];
}

function playTom(dest: AudioNode, when: number, v: number, noteNum: number): Stoppable[] {
  const audioCtx = getAudioCtx()!;
  const baseFreq = 90 + (noteNum - 41) * 18;
  const osc = audioCtx.createOscillator();
  osc.frequency.setValueAtTime(baseFreq, when);
  osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.5, when + 0.22);
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.5 * v, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.28);
  osc.connect(g);
  g.connect(dest);
  osc.start(when);
  osc.stop(when + 0.3);
  return [osc];
}

/** Dispatch + synthesize one drum hit by GM percussion note number. Mirrors
 *  the old `SoundfontBackend._playDrumHit` dispatch exactly. `dest` is the
 *  destination node, kept OPAQUE in the signature so the DOM-free caller never
 *  names `AudioNode` — the single cast into the real type lives here. */
export function playDrumHit(
  dest: unknown,
  noteNum: number,
  when: number,
  velocity: number,
): Stoppable[] {
  const out = dest as AudioNode;
  const v = velocity || 0.7;
  if (noteNum === 35 || noteNum === 36) return playKick(out, when, v);
  if (noteNum === 38 || noteNum === 40 || noteNum === 37 || noteNum === 39) {
    return playSnare(out, when, v);
  }
  if (noteNum === 42 || noteNum === 44) return playHat(out, when, v, 0.05);
  if (noteNum === 46) return playHat(out, when, v, 0.3);
  if (noteNum >= 49 && noteNum <= 59) return playCymbal(out, when, v);
  if (noteNum >= 41 && noteNum <= 50) return playTom(out, when, v, noteNum);
  return playSnare(out, when, v * 0.5);
}

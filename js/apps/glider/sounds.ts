// Tiny Web Audio sound effects for Glider. Each effect is a short
// oscillator/noise burst routed through the project's master gain so
// the global mute toggle silences everything cleanly.
//
// We intentionally keep this passive — the file exports `play(name)`
// and ensures the audio context lazily on first call. ensureAudio()
// is idempotent so it's safe to call repeatedly. No buffers to preload
// (every sound is procedural), no module-level side effects at import.

import { ensureAudio, getAudioCtx, getMasterGain } from "../../../sdk/platform/audio.ts";

// `OscillatorType` itself names a lib-dom identifier absent from this file's
// webworker lib, so it's redeclared locally (same four values plus "custom")
// — this keeps `tone`'s `type` param compile-checked (a typo in a call site
// is a compile error) without an unchecked `as` assertion at the assignment.
type GliderOscType = "custom" | "sawtooth" | "sine" | "square" | "triangle";

// One pulse-frequency note via oscillator. `decay` is in seconds; the
// envelope is a tiny attack followed by exponential decay so the click
// doesn't pop.
function tone(freq: number, decay = 0.12, type: GliderOscType = "square", gain = 0.06) {
  ensureAudio();
  const ctx = getAudioCtx();
  const master = getMasterGain();
  if (!ctx || !master) return;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.value = 0;
  g.gain.linearRampToValueAtTime(gain, ctx.currentTime + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + decay);
  osc.connect(g);
  g.connect(master);
  osc.start();
  osc.stop(ctx.currentTime + decay + 0.02);
}

// White-noise burst — cheap "whoosh" / "pop". `duration` in seconds.
function noise(duration = 0.18, gain = 0.05, filterFreq = 1200) {
  ensureAudio();
  const ctx = getAudioCtx();
  const master = getMasterGain();
  if (!ctx || !master) return;
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const g = ctx.createGain();
  g.gain.value = 0;
  g.gain.linearRampToValueAtTime(gain, ctx.currentTime + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = filterFreq;
  src.connect(filter);
  filter.connect(g);
  g.connect(master);
  src.start();
  src.stop(ctx.currentTime + duration + 0.02);
}

export function play(name: string) {
  switch (name) {
    case "vent":
      return noise(0.18, 0.04, 900);
    case "pickup":
      return tone(880, 0.1, "triangle", 0.06);
    case "balloon":
      return tone(660, 0.18, "sine", 0.08);
    case "hit":
      return noise(0.22, 0.1, 600);
    case "transition":
      return tone(440, 0.08, "sine", 0.04);
    case "win":
      return tone(523, 0.3, "triangle", 0.1);
    case "lose":
      return tone(110, 0.4, "sawtooth", 0.1);
    default:
      return;
  }
}

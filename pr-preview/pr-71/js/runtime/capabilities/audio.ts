// pc-os/audio — host-side WebAudio synth driven by INERT voice descriptors.
//
// SES: AudioContext / AudioNode are host objects that must NEVER cross into a
// compartment (cf. [[pc-os-facade-host-object-leak]]). So the host owns the one
// AudioContext + master gain, and a compartment describes a sound as a plain-data
// `VoiceSpec` (oscillator/noise layers + gain envelopes + filters — all numbers /
// string enums) and schedules it by audio-clock time. The cap synthesizes the
// graph host-side; nothing it returns/accepts carries a host reference. `now()`
// returns a number (the audio clock for a Chris-Wilson lookahead scheduler),
// `play()` returns void. The browser CAN'T be heard headless — structural safety +
// "schedules without throwing" are verified in CI (escape-e2e #17); the audible
// check is the PR preview.

export type Wave = "sine" | "square" | "triangle" | "sawtooth";
export type FilterKind = "highpass" | "lowpass" | "bandpass";

/** One sound layer: a source (oscillator with an optional exponential pitch ramp,
 *  or white noise) → optional biquad filter → a gain envelope (0 → peak over
 *  `attack`, then exponential decay to silence by `decay`), stopped at `stop`. */
export interface VoiceLayer {
  osc?: { type: Wave; freq: number; rampTo?: number; rampTime?: number };
  noise?: boolean;
  filter?: { type: FilterKind; freq: number; q?: number };
  peak: number;
  attack: number;
  decay: number;
  stop: number;
  /** Start this layer `delay` seconds after the voice's `when` (e.g. a clap's
   *  retriggered noise bursts at 0 / 12ms / 24ms). Defaults to 0. */
  delay?: number;
}

/** An inert synthesized voice — one or more layers mixed (e.g. a snare = filtered
 *  noise layer + a triangle "body" layer). Velocity scales every layer's peak. */
export interface VoiceSpec {
  layers: VoiceLayer[];
}

interface AudioState {
  ctx: AudioContext;
  master: GainNode;
}

let state: AudioState | null = null;
let muted = false;
let volume = 0.7;
let noiseBuffer: AudioBuffer | null = null;

function ensure(): AudioState {
  if (!state) {
    const ctx = new globalThis.AudioContext();
    const master = ctx.createGain();
    master.gain.value = muted ? 0 : volume;
    master.connect(ctx.destination);
    state = { ctx, master };
  }
  return state;
}

// 1s of white noise, reused for every noise hit (regenerated if the rate changes).
function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const len = Math.floor(ctx.sampleRate * 1);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
  noiseBuffer = buf;
  return buf;
}

/** The audio clock (seconds). 0 until the context is running — `resume()` on a
 *  user gesture to satisfy the autoplay policy. A number, never a host object. */
export function now(): number {
  return ensure().ctx.currentTime;
}

/** Resume a suspended context (call from a user-gesture handler, e.g. a play click). */
export function resume(): Promise<void> {
  return ensure().ctx.resume();
}

/** Schedule an inert VoiceSpec at audio-clock time `when` (seconds), velocity 0..1. */
export function play(voice: VoiceSpec, when: number, velocity = 1): void {
  const { ctx, master } = ensure();
  const base = Math.max(when, ctx.currentTime);
  for (const layer of voice.layers) {
    const t = base + (layer.delay ?? 0);
    const gain = ctx.createGain();
    const peak = Math.max(0.0001, layer.peak * velocity);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(peak, t + Math.max(0.0005, layer.attack));
    gain.gain.exponentialRampToValueAtTime(0.0001, t + layer.decay);

    let tail: AudioNode = gain;
    if (layer.filter) {
      const f = ctx.createBiquadFilter();
      f.type = layer.filter.type;
      f.frequency.value = layer.filter.freq;
      if (typeof layer.filter.q === "number") f.Q.value = layer.filter.q;
      f.connect(gain);
      tail = f;
    }
    gain.connect(master);

    if (layer.osc) {
      const osc = ctx.createOscillator();
      osc.type = layer.osc.type;
      osc.frequency.setValueAtTime(layer.osc.freq, t);
      if (typeof layer.osc.rampTo === "number") {
        osc.frequency.exponentialRampToValueAtTime(Math.max(0.0001, layer.osc.rampTo), t + (layer.osc.rampTime ?? 0.1));
      }
      osc.connect(tail);
      osc.start(t);
      osc.stop(t + layer.stop);
    } else if (layer.noise) {
      const src = ctx.createBufferSource();
      src.buffer = getNoiseBuffer(ctx);
      src.loop = true;
      src.connect(tail);
      src.start(t);
      src.stop(t + layer.stop);
    }
  }
}

/** Master volume 0..1 (applied live to the master gain). */
export function setMasterVolume(v: number): void {
  volume = Math.max(0, Math.min(1, v));
  if (state && !muted) state.master.gain.value = volume;
}
export function getMasterVolume(): number {
  return volume;
}
export function setMuted(m: boolean): void {
  muted = m;
  if (state) state.master.gain.value = m ? 0 : volume;
}
export function isMuted(): boolean {
  return muted;
}

import { AUDIO_ANALYSIS } from "./audio-analysis.ts";
import { audioHost } from "./audio-host.ts";
import type { LegacyAudioWindow } from "./types/browser.ts";

// sdk/platform/audio.ts — the Web Audio MECHANISM: the desktop's single
// AudioContext, the master gain every voice routes into, the two analysers the
// visualizer reads, and the scheduling primitives built on top of them.
//
// ── Why this file exists, and where the line is ────────────────────────────
// #627's architecture is that `sdk/platform/` is the ONLY layer that names
// lib-dom types, and that layers below `js/` never import upward out of it.
// `sdk/platform/drum-synth.ts` broke the second half of that rule the moment it
// landed: every drum voice needs a live `AudioContext`, the only `AudioContext`
// in the system lived in `sdk/system/audio.ts`, so the relocated file had to reach back
// up (`import { getAudioCtx } from "../../js/audio.ts"`). The fix is not to move
// drum-synth back — it is to move the audio seam DOWN so the import points
// downward, which is what this module is.
//
// The split with `sdk/system/audio.ts` is **mechanism vs. policy**:
//
//   HERE (mechanism)  Web Audio plumbing with no product decision in it — the
//                     context/graph lifecycle, the DOM-free readers over it
//                     (`audioNow`/`audioSampleRate`/…), worklet-module loading,
//                     and the four scheduling buses (`createPcmPlayer`,
//                     `createMixBus`, `createDacToneBus`, `createPcmStream`).
//                     Nothing here reads a user preference, the bus, or storage.
//
//   sdk/system/audio.ts       The product decisions on top: the persisted master
//   (policy)          volume/mute state and its `yore.audio` bus property, the
//                     system `beep`'s tone/envelope defaults.
//
// The one wire between them is `setMasterGainValue`: this module owns the gain
// NODE, `sdk/system/audio.ts` owns the gain VALUE. It pushes the current
// volume/mute-derived value in at module load and on every change; we hold the
// last value pushed and apply it whenever the graph is (re)built, so a
// `ensureAudio()` reached from a platform-only caller still comes up at the
// user's volume. Default 1 — a desktop where the policy layer was never loaded
// is simply unattenuated, never silent.

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let analyserFFT: AnalyserNode | null = null;
let analyserWave: AnalyserNode | null = null;

// The master-gain VALUE is policy (sdk/system/audio.ts's volume × mute); we only hold
// the last value it pushed so a lazily-created graph starts at the right level.
let masterGainValue = 1;

/** Worker host installs its actual Web Audio implementation before loading DSP clients. */
export function bindWebAudioGraph(context: AudioContext, gain: GainNode): () => void {
  if (audioCtx) throw new Error("Audio graph already bound");
  audioCtx = context;
  masterGain = gain;
  return () => {
    if (audioCtx === context) {
      audioCtx = null;
      masterGain = null;
    }
  };
}

export interface SystemToneOptions {
  readonly frequency: number;
  readonly duration: number;
  readonly volume: number;
  /** An oscillator shape, or "noise": white noise high-passed at `frequency`. */
  readonly waveform: "sine" | "square" | "sawtooth" | "triangle" | "noise";
  readonly decay: number;
  /** Seconds from now before the tone starts. */
  readonly delay?: number;
  /** When to start, on the audio clock (`audioNow()`); wins over `delay`. A
   *  time already past starts it now. */
  readonly at?: number;
  /** Glide exponentially to this frequency over the tone's length. */
  readonly endFrequency?: number;
  /** A noise tone's colour: white (flat) or pink (softer highs). */
  readonly noise?: NoiseColor;
  /** A filter the tone plays through; for noise it replaces the high-pass
   *  at `frequency`. */
  readonly filter?: SystemToneFilter;
}

/** White noise is flat; pink noise loses power toward the highs (rain, paper). */
export type NoiseColor = "white" | "pink";

/** A biquad filter a tone plays through, gliding when given an end. */
export interface SystemToneFilter {
  readonly type: "lowpass" | "highpass" | "bandpass";
  readonly frequency: number;
  readonly endFrequency?: number;
  /** Its resonance (1 when none): narrower and peakier as it grows. */
  readonly q?: number;
}

/** Realize a short tone on the shared desktop audio graph. */
export function playSystemTone(options: SystemToneOptions): void {
  const host = audioHost();
  if (host) {
    host.setGain(masterGainValue);
    host.tone(options);
    return;
  }
  try {
    ensureAudio();
    const ctx = audioCtx;
    const master = masterGain;
    if (!ctx || !master) return;
    const gain = ctx.createGain();
    const t0 = Math.max(
      ctx.currentTime,
      options.at ?? ctx.currentTime + Math.max(0, options.delay ?? 0),
    );
    let oscillator: OscillatorNode | AudioBufferSourceNode;
    let pitch: AudioParam | null;
    // An explicit filter between the source and the envelope.
    const filter = options.filter ? ctx.createBiquadFilter() : null;
    if (filter && options.filter) {
      filter.type = options.filter.type;
      filter.Q.value = options.filter.q ?? 1;
    }
    const into = (node: AudioNode) =>
      (filter ? node.connect(filter) : node).connect(gain).connect(master);
    if (options.waveform === "noise") {
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer(ctx, options.noise ?? "white");
      noise.loop = true;
      if (filter) {
        into(noise);
        pitch = null;
      } else {
        // No filter given: high-passed at the tone's frequency (a hi-hat).
        const highpass = ctx.createBiquadFilter();
        highpass.type = "highpass";
        noise.connect(highpass).connect(gain).connect(master);
        pitch = highpass.frequency;
      }
      oscillator = noise;
    } else {
      const osc = ctx.createOscillator();
      osc.type = options.waveform;
      into(osc);
      oscillator = osc;
      pitch = osc.frequency;
    }
    pitch?.setValueAtTime(options.frequency, t0);
    if (filter && options.filter) filter.frequency.setValueAtTime(options.filter.frequency, t0);
    const glide = (length: number) => {
      const end = options.endFrequency ?? 0;
      if (end > 0) pitch?.exponentialRampToValueAtTime(end, t0 + length);
      const filterEnd = options.filter?.endFrequency ?? 0;
      if (filter && filterEnd > 0)
        filter.frequency.exponentialRampToValueAtTime(filterEnd, t0 + length);
    };
    if (options.decay > 0) {
      const attack = 0.004;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(options.volume, t0 + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + options.decay);
      glide(attack + options.decay);
      oscillator.start(t0);
      oscillator.stop(t0 + attack + options.decay + 0.02);
      return;
    }
    gain.gain.setValueAtTime(options.volume, t0);
    glide(options.duration);
    oscillator.start(t0);
    oscillator.stop(t0 + options.duration);
  } catch {
    // Audio may be unavailable or blocked until a future user gesture.
  }
}

// One second of each colour of noise per context, looped by every noise tone.
const noiseBuffers = new WeakMap<BaseAudioContext, Map<NoiseColor, AudioBuffer>>();
function noiseBuffer(ctx: BaseAudioContext, color: NoiseColor): AudioBuffer {
  let byColor = noiseBuffers.get(ctx);
  if (!byColor) noiseBuffers.set(ctx, (byColor = new Map()));
  let buf = byColor.get(color);
  if (buf) return buf;
  buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  fillNoise(buf.getChannelData(0), color, Math.random);
  byColor.set(color, buf);
  return buf;
}

/** Fills `data` with noise of `color`, from -1 to 1. Pink is Paul Kellet's
 *  economy filter over white: three one-pole stages, -3 dB an octave. */
export function fillNoise(data: Float32Array, color: NoiseColor, random: () => number): void {
  if (color === "white") {
    for (let i = 0; i < data.length; i++) data[i] = random() * 2 - 1;
    return;
  }
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < data.length; i++) {
    const white = random() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.1848) * 0.25));
  }
}

/** An encoded sound (a WAV, MP3, OGG file's bytes) playing on the master gain. */
export interface SoundPlayback {
  /** Its length in seconds (one pass, at the rate it plays). */
  readonly duration: number;
  /** Stops it now; `ended` still fires. */
  stop(): void;
  /** Resolves once, when it finishes or is stopped. */
  readonly ended: Promise<void>;
}

/** Decode `bytes` and play them on the shared graph at `volume` (0..1),
 *  looping when asked, from `at` on the audio clock (now when absent). Rejects
 *  when the bytes are not a sound the browser decodes. */
export async function playEncodedSound(
  bytes: Uint8Array,
  options: { volume?: number; loop?: boolean; at?: number; rate?: number } = {},
): Promise<SoundPlayback> {
  ensureAudio();
  const ctx = audioCtx;
  const master = masterGain;
  if (!ctx || !master) throw new Error("audio is not available");
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
  const buffer = await ctx.decodeAudioData(new Uint8Array(bytes).buffer);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = !!options.loop;
  src.playbackRate.value = options.rate ?? 1;
  const gain = ctx.createGain();
  gain.gain.value = Math.max(0, Math.min(1, options.volume ?? 1));
  src.connect(gain).connect(master);
  let done!: () => void;
  const ended = new Promise<void>((resolve) => (done = resolve));
  src.addEventListener("ended", () => {
    gain.disconnect();
    done();
  });
  src.start(Math.max(ctx.currentTime, options.at ?? ctx.currentTime));
  return {
    duration: buffer.duration / (options.rate ?? 1),
    stop() {
      try {
        src.stop();
      } catch {
        /* never started, or already stopped */
      }
    },
    ended,
  };
}

/** Set the master gain (0..1). The policy layer (sdk/system/audio.ts) calls this — it
 *  applies immediately if the graph exists, and is remembered for whenever
 *  `ensureAudio()` next builds it. */
export function setMasterGainValue(v: number) {
  if (!Number.isFinite(v) || v < 0 || v > 1) throw new RangeError("Invalid master gain");
  audioHost()?.setGain(v);
  masterGainValue = v;
  if (masterGain) masterGain.gain.value = v;
}

export function getAudioCtx() {
  return audioCtx;
}
export function getMasterGain() {
  return masterGain;
}

/** The shared context's lifecycle state without exposing the native context. */
export function audioState(): "suspended" | "running" | "closed" | "interrupted" | null {
  const host = audioHost();
  return host ? host.state : (audioCtx?.state ?? null);
}

/**
 * Whether a sound started now will be heard promptly, never queued: true when
 * the shared context is running, or when the page holds transient user
 * activation — then the context is created/resumed on the spot. Outside a
 * gesture a suspended context would hold scheduled sounds until some later
 * click and release them all at once, so callers drop the sound instead.
 */
export function primeAudioForGesture(): boolean {
  if (audioHost()) {
    ensureAudio();
    return true;
  }
  if (audioCtx?.state === "running") return true;
  if (!navigator.userActivation?.isActive) return false;
  try {
    ensureAudio();
  } catch {
    return false;
  }
  void audioCtx?.resume().catch(() => {});
  return true;
}

/** Resume the shared context through the platform audio capability. */
export async function resumeAudio(): Promise<void> {
  if (audioHost()) ensureAudio();
  else await audioCtx?.resume();
}
export function getAnalyserFFT() {
  return analyserFFT;
}
export function getAnalyserWave() {
  return analyserWave;
}

// ── DOM-free analyser/context readers (#807 — Amp port) ────────────────────
// The no-DOM gate's es2022+webworker lib has no Web Audio types, so a ported
// app file (amp-window.ts, backend-hybrid.ts, backend-soundfont.ts) can't
// hold an AnalyserNode/AudioContext itself. These return plain data/numbers
// instead, so callers never name AudioContext/AnalyserNode/AudioNode.

/** Whether both analysers exist yet (ensureAudio() has run) — a cheap gate a
 *  visualizer checks before bothering to read frame data. */
export function hasAnalysers() {
  const host = audioHost();
  if (host) return host.state !== "closed" && !!host.analysis;
  return !!(analyserFFT && analyserWave);
}
/** A fresh frequency-domain snapshot (0-255 per bin), or null before
 *  ensureAudio(). */
export function readFrequencyData(): Uint8Array | null {
  const host = audioHost();
  if (host) return host.state !== "closed" ? (host.analysis?.frequency() ?? null) : null;
  if (!analyserFFT) return null;
  const out = new Uint8Array(analyserFFT.frequencyBinCount);
  analyserFFT.getByteFrequencyData(out);
  return out;
}
/** A fresh time-domain snapshot (0-255 per sample), or null before
 *  ensureAudio(). */
export function readWaveData(): Uint8Array | null {
  const host = audioHost();
  if (host) return host.state !== "closed" ? (host.analysis?.wave() ?? null) : null;
  if (!analyserWave) return null;
  const out = new Uint8Array(analyserWave.frequencyBinCount);
  analyserWave.getByteTimeDomainData(out);
  return out;
}
/** `audioCtx.currentTime`, or 0 before ensureAudio() — the DOM-free clock a
 *  MIDI backend schedules playback against. */
export function audioNow(): number {
  return audioHost()?.time ?? (audioCtx ? audioCtx.currentTime : 0);
}
/** `audioCtx.sampleRate`, or 0 before ensureAudio(). */
export function audioSampleRate(): number {
  return audioHost()?.sampleRate ?? (audioCtx ? audioCtx.sampleRate : 0);
}
/** `outputLatency || baseLatency`, or 0 before ensureAudio() — the render
 *  delay a plain (non-worklet) backend adds to its scheduling clock. */
export function audioOutputLatencySec(): number {
  if (!audioCtx) return 0;
  return audioCtx.outputLatency || audioCtx.baseLatency || 0;
}
/** `audioOutputLatencySec()` plus one 128-frame AudioWorklet render quantum
 *  — the latency model an AudioWorklet-based synth (FluidSynth, the Hybrid
 *  backend) schedules its playhead against. 0 before ensureAudio(). */
export function workletLatencySec(): number {
  if (!audioCtx) return 0;
  return (audioCtx.outputLatency || audioCtx.baseLatency || 0) + 128 / audioCtx.sampleRate;
}

/** Build (once) the shared context + master gain + the two analysers. Safe to
 *  call from anywhere, as often as you like — every consumer primes the graph
 *  through it rather than constructing an AudioContext of its own. */
export function ensureAudio() {
  const host = audioHost();
  if (host) {
    host.setGain(masterGainValue);
    host.ensure();
    return;
  }
  if (audioCtx) return;
  const AudioContextCtor = window.AudioContext || (window as LegacyAudioWindow).webkitAudioContext;
  if (!AudioContextCtor) throw new Error("Web Audio is not supported by this browser");
  audioCtx = new AudioContextCtor();
  masterGain = audioCtx.createGain();
  masterGain.gain.value = masterGainValue;
  masterGain.connect(audioCtx.destination);
  analyserFFT = audioCtx.createAnalyser();
  analyserFFT.fftSize = AUDIO_ANALYSIS.frequencySize;
  analyserFFT.smoothingTimeConstant = AUDIO_ANALYSIS.smoothing;
  analyserFFT.minDecibels = AUDIO_ANALYSIS.minDecibels;
  analyserFFT.maxDecibels = AUDIO_ANALYSIS.maxDecibels;
  analyserWave = audioCtx.createAnalyser();
  // Larger fftSize = longer audio window per frame = slower-feeling motion
  // (consecutive frames overlap heavily, so the shape evolves gradually).
  analyserWave.fftSize = AUDIO_ANALYSIS.waveSize;
  masterGain.connect(analyserFFT);
  masterGain.connect(analyserWave);
}

// A per-caller gapless PCM scheduler on the shared master gain — for a
// worker-hosted engine (Executor's SDL2 audio bridge) that delivers
// fixed-size Float32 buffers from a Worker and needs them queued
// back-to-back on the real AudioContext without gaps or overlaps. Each
// caller gets its OWN lookahead clock (`nextTime`), so concurrent engine
// instances (two Mac apps running side by side) schedule independently even
// though they share the one AudioContext/master gain. Routes through
// ensureAudio()/audioCtx/masterGain like every other consumer here — no
// AudioContext/GainNode type ever needs to be named OUTSIDE this module.
export function createPcmPlayer() {
  const host = audioHost();
  if (host) return host.createPlayer();
  let nextTime = 0;
  let closed = false;
  const sources = new Set<AudioBufferSourceNode>();
  return {
    play(sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void {
      if (closed) throw new Error("PCM player closed");
      ensureAudio();
      const ctx = audioCtx;
      if (!ctx) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      const frames = channels[0]?.length || 0;
      if (!frames) return;
      const buf = ctx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c], c);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(masterGain ?? ctx.destination);
      const now = ctx.currentTime;
      if (nextTime < now + 0.02) nextTime = now + 0.06; // prime lookahead
      if (nextTime > now + 0.5) return; // dropped if we ran far ahead
      sources.add(src);
      src.onended = () => {
        sources.delete(src);
        src.disconnect();
      };
      src.start(nextTime);
      nextTime += frames / sampleRate;
    },
    close() {
      if (closed) return;
      closed = true;
      for (const src of sources) {
        src.stop();
        src.disconnect();
      }
      sources.clear();
    },
  };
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

/** The no-context variant of `loadWorkletModule`, for DOM-free callers that
 *  hold the shared AudioContext only as an opaque value (backend-hybrid.ts
 *  under the no-DOM gate) — it loads onto this module's own singleton
 *  context, which is the one every such caller was handed by `getAudioCtx()`
 *  after `ensureAudio()`. */
export function loadSharedWorkletModule(url: string): Promise<void> {
  if (!audioCtx) throw new Error("call ensureAudio() first");
  return loadWorkletModule(audioCtx, url);
}

// ── Opaque node-graph seams for DOM-free callers (#627 Phase 3) ────────────
// AudioContext/GainNode/AudioBufferSourceNode/OscillatorNode only exist under
// lib.dom.d.ts, not the no-DOM gate's webworker lib — so apps/** code
// (Machines' qemu/v86 audio bridges) can't name them directly. These two
// factories hold the real Web Audio node graph in here and hand back a
// narrow, plain-data surface instead.

/** A guest PCM mixer bus: schedule one-shot interleaved-channel blocks onto a
 *  shared gain feeding the master (qemu-audio-bridge's simple fire-and-forget
 *  DAC model — no pull/ended bookkeeping, no tone generator). */
export interface AudioMixBus {
  /** live AudioContext.currentTime, or null before the context exists yet */
  now(): number | null;
  /** Schedule one block (one Float32Array per channel, equal length) to start
   *  at `atSeconds`. Returns the block's duration in seconds, or 0 if the
   *  AudioContext isn't ready yet (nothing was scheduled). */
  scheduleMultiChannel(
    channels: Float32Array<ArrayBuffer>[],
    sampleRate: number,
    atSeconds: number,
  ): number;
  /** Disconnect the bus (in-flight blocks stop reaching the speakers). */
  destroy(): void;
}

export function createMixBus(): AudioMixBus {
  let out: GainNode | null = null;
  function graph(): { ctx: AudioContext; out: GainNode } | null {
    ensureAudio();
    const ctx = audioCtx;
    const master = masterGain;
    if (!ctx || !master) return null;
    if (!out) {
      out = ctx.createGain();
      out.connect(master);
    }
    return { ctx, out };
  }
  return {
    now: () => {
      ensureAudio(); // matches graph()'s always-prime-the-context behavior
      return audioCtx?.currentTime ?? null;
    },
    scheduleMultiChannel(channels, sampleRate, atSeconds) {
      const g = graph();
      if (!g || !channels.length || !channels[0]!.length) return 0;
      const buf = g.ctx.createBuffer(channels.length, channels[0]!.length, sampleRate);
      for (let ch = 0; ch < channels.length; ch++) buf.copyToChannel(channels[ch]!, ch);
      const src = g.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(g.out);
      src.start(atSeconds);
      return buf.duration;
    },
    destroy() {
      out?.disconnect();
      out = null;
    },
  };
}

/** A pull-model DAC bus + a persistent square-wave tone generator — the
 *  vocabulary Machines' v86-audio-bridge needs (a gapless running-cursor DAC
 *  with "drop not-yet-started blocks" + a PC-speaker oscillator toggled on
 *  gate/frequency changes). Distinct from `AudioMixBus`: stereo-only, tracks
 *  in-flight blocks so a caller can rewind its own pacing cursor after a
 *  guest DMA disable. */
export interface DacToneBus {
  now(): number | null;
  /** Like `now()`, but also ensures the AudioContext exists first (creating
   *  it on first call). Callers that gate their only route into `graph()`/
   *  `ensureAudio()` behind a `now()` check (v86's schedule()) must call this
   *  instead, or the context is never primed on a guest with no other audio
   *  entry point. */
  prime(): number | null;
  /** Schedule one stereo block at `atSeconds`; `onEnded` fires once playback
   *  completes (drives the pull-model's next DMA request). Returns the
   *  block's duration in seconds, or 0 if not yet schedulable. */
  scheduleStereo(
    left: Float32Array<ArrayBuffer>,
    right: Float32Array<ArrayBuffer>,
    sampleRate: number,
    atSeconds: number,
    onEnded: () => void,
  ): number;
  /** Stop+disconnect every block not yet started (queued strictly after
   *  `now()`); the currently-playing block is left alone. Returns how many
   *  were dropped, how many were live in total, and the end time of what's
   *  left playing (a cursor-rewind target). */
  dropFuture(): { dropped: number; total: number; keepEndSeconds: number };
  /** Lazily create (once) the square-wave tone generator and set its
   *  frequency (only applied while `gain > 0`, matching the original
   *  gate/frequency-can-arrive-in-either-order behavior) + gain. A no-op
   *  while the tone has never been audible (never touches the AudioContext
   *  for a silent guest). */
  setTone(freqHz: number, gain: number): void;
  /** Tear down every live DAC block + the tone generator + the bus gain. */
  destroy(): void;
}

export function createDacToneBus(): DacToneBus {
  let out: GainNode | null = null;
  const live = new Map<AudioBufferSourceNode, number>(); // src -> scheduled start time
  let osc: OscillatorNode | null = null;
  let oscGain: GainNode | null = null;

  function graph(): { ctx: AudioContext; out: GainNode } | null {
    ensureAudio();
    const ctx = audioCtx;
    const master = masterGain;
    if (!ctx || !master) return null;
    if (!out) {
      out = ctx.createGain();
      out.connect(master);
    }
    return { ctx, out };
  }

  return {
    now: () => audioCtx?.currentTime ?? null,
    prime: () => {
      ensureAudio();
      return audioCtx?.currentTime ?? null;
    },
    scheduleStereo(left, right, sampleRate, atSeconds, onEnded) {
      const g = graph();
      if (!g || !left.length) return 0;
      const buf = g.ctx.createBuffer(2, left.length, sampleRate);
      buf.copyToChannel(left, 0);
      buf.copyToChannel(right.length === left.length ? right : left, 1);
      const src = g.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(g.out);
      src.addEventListener("ended", () => {
        live.delete(src);
        onEnded();
      });
      live.set(src, atSeconds);
      src.start(atSeconds);
      return buf.duration;
    },
    dropFuture() {
      const ctx = audioCtx;
      const now = ctx?.currentTime ?? 0;
      let keepEnd = now;
      let dropped = 0;
      const total = live.size;
      for (const [src, at] of live) {
        if (at > now + 0.0005) {
          try {
            src.stop();
          } catch {
            /* already stopped */
          }
          try {
            src.disconnect();
          } catch {
            /* already disconnected */
          }
          live.delete(src);
          dropped++;
        } else {
          keepEnd = Math.max(keepEnd, at + (src.buffer?.duration ?? 0));
        }
      }
      return { dropped, total, keepEndSeconds: keepEnd };
    },
    setTone(freqHz, gain) {
      if (gain <= 0 && !osc) return; // never touch the AudioContext for a silent guest
      const g = graph();
      if (!g) return;
      if (!osc) {
        osc = g.ctx.createOscillator();
        osc.type = "square";
        oscGain = g.ctx.createGain();
        oscGain.gain.value = 0;
        osc.connect(oscGain);
        oscGain.connect(g.out);
        osc.start();
      }
      if (gain > 0) osc.frequency.value = freqHz;
      oscGain!.gain.value = gain;
    },
    destroy() {
      for (const [src] of live) {
        try {
          src.stop();
        } catch {
          /* already stopped */
        }
        try {
          src.disconnect();
        } catch {
          /* already disconnected */
        }
      }
      live.clear();
      try {
        osc?.stop();
      } catch {
        /* already stopped */
      }
      osc?.disconnect();
      oscGain?.disconnect();
      out?.disconnect();
      osc = oscGain = out = null;
    },
  };
}

/** A dedicated, independent AudioContext-backed gapless PCM scheduler — for
 *  an off-thread engine that ships decoded PCM buffers to the main thread to
 *  play (ScummVM's worker: SDL's audio backend runs off-thread and has no
 *  AudioContext of its own), rather than routing through the shared master
 *  graph above (each stream needs its own scheduling clock, independent of
 *  the desktop-wide master gain/mute). A nodom caller imports only
 *  `createPcmStream`/`PcmStream` and never names `AudioContext` itself. */
export interface PcmStream {
  /** Schedule one buffer of decoded PCM, gaplessly appended after whatever
   *  is already queued (drops silently if scheduling has fallen too far
   *  behind — see the inline comment). Lazily creates the AudioContext on
   *  first call. */
  play(sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void;
  /** Close the AudioContext (idempotent — safe to call on an already-closed
   *  or never-created stream). */
  close(): void;
}

export function createPcmStream(): PcmStream {
  const host = audioHost();
  if (host) return host.createPlayer();
  let ctx: AudioContext | null = null;
  let nextTime = 0;
  return {
    play(sampleRate, channels) {
      if (!ctx) {
        const AudioContextCtor =
          window.AudioContext || (window as LegacyAudioWindow).webkitAudioContext;
        if (!AudioContextCtor) throw new Error("Web Audio is not supported by this browser");
        ctx = new AudioContextCtor();
      }
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const frames = channels[0]?.length || 0;
      if (!frames) return;
      const buf = ctx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c], c);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      const now = ctx.currentTime;
      if (nextTime < now + 0.02) nextTime = now + 0.06; // prime lookahead
      if (nextTime > now + 0.5) return; // drop if we somehow ran far ahead
      src.start(nextTime);
      nextTime += frames / sampleRate;
    },
    close() {
      try {
        ctx?.close();
      } catch {
        /* already closed */
      }
      ctx = null;
    },
  };
}

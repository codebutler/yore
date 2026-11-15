// Web Audio realization. Browser bootstrap and native graph workers bind this
// explicitly; the portable audio API never imports this module.
import { AUDIO_ANALYSIS } from "./audio-analysis.ts";
import type {
  AudioGraphHost,
  AudioMixBus,
  DacToneBus,
  PcmStream,
  SoundPlayback,
} from "./audio-graph-host.ts";

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let analyserFFT: AnalyserNode | null = null;
let analyserWave: AnalyserNode | null = null;

/** The few browser capabilities needed to start the shared Web Audio graph.
 * Native graph workers bind a graph directly and never construct one here. */
export interface AudioEnvironmentHost {
  createContext(): AudioContext;
  hasUserActivation(): boolean;
}

let environmentHost: AudioEnvironmentHost | null = null;
export function bindAudioEnvironmentHost(host: AudioEnvironmentHost): () => void {
  if (environmentHost) throw new Error("Audio environment host is already bound");
  environmentHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (environmentHost === host) environmentHost = null;
  };
}

function createAudioContext(): AudioContext {
  if (!environmentHost) throw new Error("Audio environment host is not bound");
  return environmentHost.createContext();
}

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
  return audioCtx?.state ?? null;
}

/**
 * Whether a sound started now will be heard promptly, never queued: true when
 * the shared context is running, or when the page holds transient user
 * activation — then the context is created/resumed on the spot. Outside a
 * gesture a suspended context would hold scheduled sounds until some later
 * click and release them all at once, so callers drop the sound instead.
 */
export function primeAudioForGesture(): boolean {
  if (audioCtx?.state === "running") return true;
  if (!environmentHost?.hasUserActivation()) return false;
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
  await audioCtx?.resume();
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
  return !!(analyserFFT && analyserWave);
}
/** A fresh frequency-domain snapshot (0-255 per bin), or null before
 *  ensureAudio(). */
export function readFrequencyData(): Uint8Array | null {
  if (!analyserFFT) return null;
  const out = new Uint8Array(analyserFFT.frequencyBinCount);
  analyserFFT.getByteFrequencyData(out);
  return out;
}
/** A fresh time-domain snapshot (0-255 per sample), or null before
 *  ensureAudio(). */
export function readWaveData(): Uint8Array | null {
  if (!analyserWave) return null;
  const out = new Uint8Array(analyserWave.frequencyBinCount);
  analyserWave.getByteTimeDomainData(out);
  return out;
}
/** `audioCtx.currentTime`, or 0 before ensureAudio() — the DOM-free clock a
 *  MIDI backend schedules playback against. */
export function audioNow(): number {
  return audioCtx ? audioCtx.currentTime : 0;
}
/** `audioCtx.sampleRate`, or 0 before ensureAudio(). */
export function audioSampleRate(): number {
  return audioCtx ? audioCtx.sampleRate : 0;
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
  if (audioCtx) return;
  audioCtx = createAudioContext();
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
  return createBrowserPcmPlayer();
}

function createBrowserPcmPlayer(at?: number) {
  let nextTime = at ?? 0;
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
      for (let c = 0; c < channels.length; c++) {
        const channel = channels[c];
        if (!channel) throw new RangeError(`PCM channel ${String(c)} is missing`);
        buf.copyToChannel(channel, c);
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(masterGain ?? ctx.destination);
      const now = ctx.currentTime;
      if (at === undefined && nextTime < now + 0.02) nextTime = now + 0.06; // prime lookahead
      if (at === undefined && nextTime > now + 0.5) return; // dropped if we ran far ahead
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
      const firstChannel = channels[0];
      if (!g || !firstChannel?.length) return 0;
      const buf = g.ctx.createBuffer(channels.length, firstChannel.length, sampleRate);
      for (let ch = 0; ch < channels.length; ch++) {
        const channel = channels[ch];
        if (!channel) throw new Error(`Audio stream is missing channel ${String(ch)}`);
        buf.copyToChannel(channel, ch);
      }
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
      if (!oscGain) throw new Error("Guest oscillator has no gain node");
      oscGain.gain.value = gain;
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

export function createPcmStream(): PcmStream {
  let ctx: AudioContext | null = null;
  let nextTime = 0;
  return {
    play(sampleRate, channels) {
      if (!ctx) {
        ctx = createAudioContext();
      }
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const frames = channels[0]?.length || 0;
      if (!frames) return;
      const buf = ctx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++) {
        const channel = channels[c];
        if (!channel) throw new RangeError(`PCM channel ${String(c)} is missing`);
        buf.copyToChannel(channel, c);
      }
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
        // Already-closed failures may also arrive asynchronously.
        ctx?.close().catch(() => {});
      } catch {
        /* already closed */
      }
      ctx = null;
    },
  };
}

/** The same graph operations serve a browser context and a native graph worker. */
export const webAudioHost: AudioGraphHost = {
  ensure: ensureAudio,
  setGain: setMasterGainValue,
  state: audioState,
  prime: primeAudioForGesture,
  resume: resumeAudio,
  hasAnalysers,
  frequency: readFrequencyData,
  wave: readWaveData,
  now: audioNow,
  sampleRate: audioSampleRate,
  outputLatency: audioOutputLatencySec,
  workletLatency: workletLatencySec,
  playPcm: (clip) => {
    createBrowserPcmPlayer(clip.at).play(clip.sampleRate, [clip.data]);
  },
  createPlayer: createPcmPlayer,
  playEncoded: playEncodedSound,
  createMixBus,
  createDacToneBus,
  createStream: createPcmStream,
  loadSharedWorkletModule,
};

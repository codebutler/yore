// Web Audio plumbing: a single AudioContext, a master gain that backends
// route into, and two analyser nodes the visualizer reads from.
//
// All backend-specific synthesis logic (instrument loading, drum synthesis,
// GM patch mapping, FluidSynth/SoundFont init) lives in the MIDI backend
// modules (js/midi-fluidsynth.js + js/apps/amp/backend-*.js) — this module is
// intentionally tiny. It does host the shared script/worklet loaders those
// backends bootstrap from (see loadScript / loadWorkletModule below).

import { storage } from "./app-state.ts";
import { property as busProperty } from "./bus.ts";

export const TOPIC_AUDIO = "yore.audio";

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let analyserFFT: AnalyserNode | null = null;
let analyserWave: AnalyserNode | null = null;

// Volume state lives here so the slider can adjust it before the AudioContext
// has been created (no audio plays until the user actually clicks ▶, but the
// slider is interactive immediately on page load).
function clampVol(v: number) {
  return Math.max(0, Math.min(1, v));
}
let desiredVolume = clampVol(storage.getNumber("yore-volume", 0.8));
let muted = storage.getBool("yore-muted", false);

// Bus property mirroring volume + mute state. Subscribers receive the
// full snapshot { volume, muted } on each change.
export const audioProp = busProperty(TOPIC_AUDIO, { volume: desiredVolume, muted });

function effectiveGain() {
  return muted ? 0 : desiredVolume;
}

export function getAudioCtx() {
  return audioCtx;
}
export function getMasterGain() {
  return masterGain;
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
// instead — rule 7's "restructure onto the loose audio seam" — so callers
// never name AudioContext/AnalyserNode/AudioNode.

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
export function getMasterVolume() {
  return desiredVolume;
}
export function isMuted() {
  return muted;
}
export function setMasterVolume(v: number) {
  desiredVolume = clampVol(v);
  storage.setNumber("yore-volume", desiredVolume);
  if (masterGain) masterGain.gain.value = effectiveGain();
  audioProp.set({ volume: desiredVolume, muted });
}
export function setMuted(m: boolean) {
  muted = !!m;
  storage.setBool("yore-muted", muted);
  if (masterGain) masterGain.gain.value = effectiveGain();
  audioProp.set({ volume: desiredVolume, muted });
}

export function ensureAudio() {
  if (audioCtx) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  masterGain = audioCtx.createGain();
  masterGain.gain.value = effectiveGain();
  masterGain.connect(audioCtx.destination);
  analyserFFT = audioCtx.createAnalyser();
  analyserFFT.fftSize = 128;
  analyserFFT.smoothingTimeConstant = 0.75;
  analyserWave = audioCtx.createAnalyser();
  // Larger fftSize = longer audio window per frame = slower-feeling motion
  // (consecutive frames overlap heavily, so the shape evolves gradually).
  analyserWave.fftSize = 4096;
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
// AudioContext/GainNode type ever needs to be named OUTSIDE this module
// (CLAUDE.md's audio-types-stay-behind-the-js/audio-seam rule).
export function createPcmPlayer() {
  let nextTime = 0;
  return {
    play(sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void {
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
      src.start(nextTime);
      nextTime += frames / sampleRate;
    },
  };
}

// Short one-shot tone — a "system beep" for scripts, alerts, etc. Routes
// through the master gain so the user's volume / mute settings apply. Safe to
// call before any user-gesture audio unlock — browsers that block autoplay just
// suspend until the next interaction.
//
// Defaults reproduce the classic flat square beep (Buzz, Slide). Pass `type`
// for a softer waveform and `decay` (seconds) for a smooth ding: a brief attack
// ramp (no onset click) into an exponential decay, instead of a flat tone with
// a hard stop. With `decay` set, `duration` is ignored — the envelope defines
// the length.
export function beep({
  freq = 880,
  duration = 0.12,
  volume = 0.05,
  type = "square" as OscillatorType,
  decay = 0,
} = {}) {
  try {
    ensureAudio();
    const ctx = audioCtx;
    const master = masterGain;
    if (!ctx || !master) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    osc.connect(gain).connect(master);
    if (decay > 0) {
      const t0 = ctx.currentTime;
      const attack = 0.004;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(volume, t0 + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
      osc.start(t0);
      osc.stop(t0 + attack + decay + 0.02);
    } else {
      gain.gain.value = volume;
      osc.start();
      osc.stop(ctx.currentTime + duration);
    }
  } catch {
    /* ignore — no audio, autoplay blocked, etc. */
  }
}

// Lazy <script> loader for the synth UMD bundles. Cached per URL so a backend
// can call it freely during init without re-injecting the tag.
const _loadedScripts = new Map<string, Promise<void>>(); // url -> Promise

export function loadScript(url: string): Promise<void> {
  const cached = _loadedScripts.get(url);
  if (cached) return cached;
  const p = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load: " + url));
    document.head.appendChild(s);
  });
  _loadedScripts.set(url, p);
  return p;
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

// ── Opaque node-graph seams for DOM-free callers (#627 Phase 3) ────────────
// AudioContext/GainNode/AudioBufferSourceNode/OscillatorNode only exist under
// lib.dom.d.ts, not the no-DOM gate's webworker lib — so js/apps/** code
// (Machines' qemu/v86 audio bridges) can't name them directly. These two
// factories hold the real Web Audio node graph in here (a loose js/ seam,
// outside the gate) and hand back a narrow, plain-data surface instead.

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
 *  the desktop-wide master gain/mute). This is the "loose js/ audio seam"
 *  DOM-free `sdk/platform`/`js/apps/**` nodom code holds `AudioContext`
 *  behind — see `.claude/rules/gui-apps.md` §"Apps are DOM-free": a nodom
 *  caller imports only `createPcmStream`/`PcmStream`, never names
 *  `AudioContext` itself. */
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
  let ctx: AudioContext | null = null;
  let nextTime = 0;
  return {
    play(sampleRate, channels) {
      if (!ctx) {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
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
  };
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

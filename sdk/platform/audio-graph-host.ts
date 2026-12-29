import type { PcmClip, PcmOutput } from "./audio-host.ts";

/** An encoded sound (a WAV, MP3, OGG file's bytes) playing on the master gain. */
export interface SoundPlayback {
  /** Its length in seconds (one pass, at the rate it plays). */
  readonly duration: number;
  /** Stops it now; `ended` still fires. */
  stop(): void;
  /** Resolves once, when it finishes or is stopped. */
  readonly ended: Promise<void>;
}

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
  /** How much of it is still to be heard; not every output can tell. */
  queuedFrames?(): number;
  /** Close the AudioContext (idempotent — safe to call on an already-closed
   *  or never-created stream). */
  close(): void;
}

/** Value-only operations supplied by the host that owns a Web Audio graph. */
export interface AudioGraphHost {
  ensure(): void;
  setGain(value: number): void;
  state(): "suspended" | "running" | "closed" | "interrupted" | null;
  prime(): boolean;
  resume(): Promise<void>;
  hasAnalysers(): boolean;
  frequency(): Uint8Array | null;
  wave(): Uint8Array | null;
  now(): number;
  sampleRate(): number;
  outputLatency(): number;
  workletLatency(): number;
  playPcm(clip: PcmClip): void;
  createPlayer(): PcmOutput;
  playEncoded(bytes: Uint8Array, options: EncodedSoundOptions): Promise<SoundPlayback>;
  createMixBus(): AudioMixBus;
  createDacToneBus(): DacToneBus;
  createStream(): PcmStream;
  loadSharedWorkletModule(url: string): Promise<void>;
}

export interface EncodedSoundOptions {
  volume?: number;
  loop?: boolean;
  at?: number;
  rate?: number;
}

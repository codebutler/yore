import type { AudioAnalysisReader } from "./audio-analysis.ts";

/** Plain audio operations implemented by an output host; no Web Audio graph emulation. */
export interface PcmOutput {
  play(sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void;
  /** How much of it is still to be heard; not every output can tell. */
  queuedFrames?(): number;
  close(): void;
}
/** A complete finite mono clip, scheduled on the host's audio clock. */
export interface PcmClip {
  readonly sampleRate: number;
  readonly data: Float32Array<ArrayBuffer>;
  readonly at: number;
}
/** This computer has nothing to play sound on now. It may have later, so who
 *  gets this tries again at the next sound and keeps no failure. */
export class NoSoundOutputError extends Error {
  readonly code = "NO_SOUND_OUTPUT";
  constructor(cause?: unknown) {
    super("No sound output. Connect speakers or headphones.", { cause });
    this.name = "NoSoundOutputError";
  }
}
/** More was given to an output than it holds before it is heard. */
export class SoundQueueFullError extends Error {
  readonly code = "SOUND_QUEUE_FULL";
  constructor() {
    super("Native PCM queue exceeds two seconds");
    this.name = "SoundQueueFullError";
  }
}
export interface AudioHost {
  readonly analysis?: AudioAnalysisReader;
  ensure(): void;
  setGain(value: number): void;
  playPcm(clip: PcmClip): void;
  createPlayer(): PcmOutput;
  /** Hears, once, that there is something to play on, after a sound found
   *  nothing (`NoSoundOutputError`). The answer stops waiting for it. */
  whenOutput(listener: () => void): () => void;
  readonly state: "running" | "closed" | null;
  readonly time: number;
  readonly sampleRate: number;
}
let selected: AudioHost | null = null;
export function audioHost(): AudioHost | null {
  return selected;
}
export function bindAudioHost(host: AudioHost): () => void {
  if (selected) throw new Error("Audio host already bound");
  selected = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (selected === host) selected = null;
  };
}

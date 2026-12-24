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
export interface AudioHost {
  readonly analysis?: AudioAnalysisReader;
  ensure(): void;
  setGain(value: number): void;
  playPcm(clip: PcmClip): void;
  createPlayer(): PcmOutput;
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

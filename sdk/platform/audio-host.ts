import type { AudioAnalysisReader } from "./audio-analysis.ts";

/** Plain audio operations implemented by an output host; no Web Audio graph emulation. */
export interface PcmOutput {
  play(sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void;
  close(): void;
}
/** A finite, bounded PCM producer. Hosts only schedule and drain it. */
export interface PcmSource {
  readonly sampleRate: number;
  readonly done: boolean;
  read(frames: number): Float32Array<ArrayBuffer>;
}
export interface AudioHost {
  readonly analysis?: AudioAnalysisReader;
  ensure(): void;
  setGain(value: number): void;
  playPcm(source: PcmSource): void;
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

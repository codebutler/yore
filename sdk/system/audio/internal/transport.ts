// Optional worker-side transport for sdk/system/audio.ts (#2703).
// Forwards fire-and-forget system beep/tone playback to main's audio host.

import type { BeepOptions, ToneOptions } from "../../audio.ts";

export interface AudioWorkerTransport {
  beep(options?: BeepOptions): void;
  tone(options?: ToneOptions): void;
  now?(): number;
  spectrum?(): number[];
  waveform?(): number[];
}

let transport: AudioWorkerTransport | null = null;

export function setAudioWorkerTransport(next: AudioWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function audioWorkerTransport(): AudioWorkerTransport | null {
  return transport;
}

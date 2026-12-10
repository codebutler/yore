// Speech audio is selected at the platform boundary. TTS engines hand each
// host the same portable PCM values and consume this timing/playback contract.

export interface SpeechPlayback {
  readonly duration: number;
  readonly startedAt: number;
  stop(): void;
  disconnect(): void;
}

export interface SpeechAudio {
  state(): "suspended" | "running" | "interrupted" | "closed" | null;
  currentTime(): number;
  waveform(): Uint8Array | null;
  resume(): Promise<void>;
  play(
    pcm: Float32Array | number[],
    sampleRate: number,
    rate: number,
    lowpass: number | undefined,
    onStart: (duration: number) => void,
    onEnded: () => void,
    onError: (error: unknown) => void,
  ): SpeechPlayback;
  unlock(): void;
  dispose(): void;
}

let factory: (() => SpeechAudio) | null = null;
export function bindSpeechAudio(create: () => SpeechAudio) {
  if (factory) throw new Error("Speech audio already bound");
  factory = create;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (factory === create) factory = null;
  };
}
export function speechAudioBound(): boolean {
  return factory !== null;
}
export function createSpeechAudio(): SpeechAudio {
  if (!factory) throw new Error("Speech audio host is not bound");
  return factory();
}

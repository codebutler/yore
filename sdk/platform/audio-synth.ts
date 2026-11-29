// Semantic one-shot synthesis for program-owned sound effects.
//
// Callers author envelopes; the shared PCM renderer owns synthesis on every host.

import { ensureAudio, playSynthTone } from "./audio.ts";
import type { ToneRenderOptions } from "./tone-renderer.ts";

export type SynthWaveform = "sine" | "square" | "sawtooth" | "triangle";
export type SynthNoiseColor = "white" | "pink";

export interface AudioSynthBus {
  prime(): void;
  setGain(value: number): void;
  playTone(frequency: number, duration: number, waveform: SynthWaveform, volume: number): void;
  playNoise(
    duration: number,
    filterFrequency: number,
    volume: number,
    color: SynthNoiseColor,
  ): void;
  playSweep(
    startFrequency: number,
    endFrequency: number,
    duration: number,
    waveform: SynthWaveform,
    volume: number,
  ): void;
}

export function createAudioSynthBus(): AudioSynthBus {
  let desiredGain = 0.5;
  const play = (options: ToneRenderOptions) => {
    playSynthTone(
      {
        ...options,
        attack: 0.005,
        linearAttack: true,
      },
      () => desiredGain,
    );
  };
  return {
    prime() {
      try {
        ensureAudio();
      } catch {
        /* Device may be unavailable. */
      }
    },
    setGain(value) {
      desiredGain = value;
    },
    playTone(frequency, duration, waveform, volume) {
      play({ frequency, duration, waveform, volume, decay: duration });
    },
    playNoise(duration, frequency, volume, noise) {
      play({
        frequency,
        duration,
        volume,
        noise,
        waveform: "noise",
        decay: duration,
        sourceDuration: duration,
        filter: { type: "bandpass", frequency, q: 1.2 },
      });
    },
    playSweep(frequency, endFrequency, duration, waveform, volume) {
      play({
        frequency,
        endFrequency,
        duration,
        waveform,
        volume,
        decay: duration,
        glideDuration: duration,
        tail: 0.025,
      });
    },
  };
}

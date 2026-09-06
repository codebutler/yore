// Semantic one-shot synthesis for program-owned sound effects.
//
// The browser audio graph stays in this platform module. Callers describe
// tones/noise/sweeps and a gain value; they never receive native audio nodes.

import { ensureAudio, getAudioCtx, getMasterGain } from "./audio.ts";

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
  let output: GainNode | null = null;
  let desiredGain = 0.5;

  function graph(): { context: AudioContext; output: GainNode } | null {
    try {
      ensureAudio();
      const context = getAudioCtx();
      const master = getMasterGain();
      if (!context || !master) return null;
      if (!output) {
        output = context.createGain();
        output.gain.value = desiredGain;
        output.connect(master);
      }
      return { context, output };
    } catch {
      return null;
    }
  }

  function envelope(context: AudioContext, outputNode: GainNode, volume: number, duration: number) {
    const gain = context.createGain();
    const now = context.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.005 + duration);
    gain.connect(outputNode);
    return gain;
  }

  function resume(context: AudioContext): void {
    if (context.state === "suspended") void context.resume().catch(() => {});
  }

  return {
    prime() {
      graph();
    },
    setGain(value) {
      desiredGain = value;
      if (output) output.gain.value = value;
    },
    playTone(frequency, duration, waveform, volume) {
      const graphValue = graph();
      if (!graphValue) return;
      try {
        const { context, output: destination } = graphValue;
        const oscillator = context.createOscillator();
        oscillator.type = waveform;
        oscillator.frequency.value = frequency;
        oscillator.connect(envelope(context, destination, volume, duration));
        oscillator.start();
        oscillator.stop(context.currentTime + 0.005 + duration + 0.02);
        resume(context);
      } catch {
        // Audio can be unavailable or blocked until a later user gesture.
      }
    },
    playNoise(duration, filterFrequency, volume, color) {
      const graphValue = graph();
      if (!graphValue) return;
      try {
        const { context, output: destination } = graphValue;
        const length = Math.max(1, Math.floor(duration * context.sampleRate));
        const buffer = context.createBuffer(1, length, context.sampleRate);
        const data = buffer.getChannelData(0);
        if (color === "white") {
          for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
        } else {
          let b0 = 0;
          let b1 = 0;
          let b2 = 0;
          for (let i = 0; i < length; i++) {
            const white = Math.random() * 2 - 1;
            b0 = 0.99 * b0 + 0.0555 * white;
            b1 = 0.96 * b1 + 0.2965 * white;
            b2 = 0.57 * b2 + 1.0526 * white;
            data[i] = (b0 + b1 + b2 + white * 0.18) * 0.18;
          }
        }
        const source = context.createBufferSource();
        source.buffer = buffer;
        const filter = context.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = filterFrequency;
        filter.Q.value = 1.2;
        source.connect(filter).connect(envelope(context, destination, volume, duration));
        source.start();
        source.stop(context.currentTime + duration + 0.02);
        resume(context);
      } catch {
        // Audio can be unavailable or blocked until a later user gesture.
      }
    },
    playSweep(startFrequency, endFrequency, duration, waveform, volume) {
      const graphValue = graph();
      if (!graphValue) return;
      try {
        const { context, output: destination } = graphValue;
        const oscillator = context.createOscillator();
        const now = context.currentTime;
        oscillator.type = waveform;
        oscillator.frequency.setValueAtTime(startFrequency, now);
        oscillator.frequency.exponentialRampToValueAtTime(endFrequency, now + duration);
        oscillator.connect(envelope(context, destination, volume, duration));
        oscillator.start();
        oscillator.stop(now + duration + 0.03);
        resume(context);
      } catch {
        // Audio can be unavailable or blocked until a later user gesture.
      }
    },
  };
}

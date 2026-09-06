// Platform speech-audio capability.
//
// TTS engines produce portable PCM values. This module owns the browser's
// AudioContext and node graph, exposing only playback timing and waveform data
// to the DOM-free speech service.

import type { LegacyAudioWindow } from "./types/browser.ts";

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
  ): SpeechPlayback;
  unlock(): void;
  dispose(): void;
}

export function createSpeechAudio(): SpeechAudio {
  let context: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let filter: BiquadFilterNode | null = null;
  let gain: GainNode | null = null;
  let active: SpeechPlayback | null = null;
  let waveBuffer: Uint8Array<ArrayBuffer> | null = null;

  const ensure = (): AudioContext => {
    if (context) return context;
    const AudioContextCtor =
      window.AudioContext || (window as LegacyAudioWindow).webkitAudioContext;
    if (!AudioContextCtor) throw new Error("Web Audio is not supported by this browser");
    context = new AudioContextCtor();
    analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.6;
    filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = context.sampleRate / 2;
    gain = context.createGain();
    gain.gain.value = 1;
    filter.connect(analyser);
    analyser.connect(gain);
    gain.connect(context.destination);
    return context;
  };

  const stopActive = (): void => {
    const playback = active;
    if (!playback) return;
    active = null;
    playback.stop();
    playback.disconnect();
  };

  return {
    state: () => context?.state ?? null,
    currentTime: () => context?.currentTime ?? 0,
    waveform: () => {
      if (!analyser) return null;
      if (!waveBuffer || waveBuffer.length !== analyser.fftSize) {
        waveBuffer = new Uint8Array(analyser.fftSize);
      }
      analyser.getByteTimeDomainData(waveBuffer);
      return waveBuffer;
    },
    resume: async () => {
      await context?.resume();
    },
    play: (pcm, sampleRate, rate, lowpass, onStart, onEnded) => {
      const audio = ensure();
      stopActive();
      if (audio.state === "suspended") void audio.resume().catch(() => {});
      if (!filter || !gain) throw new Error("speech audio graph unavailable");
      filter.frequency.value = lowpass || audio.sampleRate / 2;
      const buffer = audio.createBuffer(1, pcm.length, sampleRate);
      buffer.getChannelData(0).set(pcm instanceof Float32Array ? pcm : Float32Array.from(pcm));
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      source.connect(filter);
      const duration = pcm.length / sampleRate / rate;
      let finished = false;
      const playback: SpeechPlayback = {
        duration,
        startedAt: audio.currentTime,
        stop: () => {
          try {
            source.stop();
          } catch {
            // Already stopped or ended.
          }
        },
        disconnect: () => {
          try {
            source.disconnect();
          } catch {
            // Already disconnected.
          }
        },
      };
      source.onended = () => {
        if (finished) return;
        finished = true;
        if (active === playback) active = null;
        onEnded();
      };
      active = playback;
      onStart(duration);
      source.start();
      return playback;
    },
    unlock: () => {
      const audio = ensure();
      if (audio.state === "suspended") void audio.resume().catch(() => {});
    },
    dispose: () => {
      stopActive();
      if (context) void context.close().catch(() => {});
      context = null;
      analyser = null;
      filter = null;
      gain = null;
      waveBuffer = null;
    },
  };
}

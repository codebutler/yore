import { ensureAudio, primeAudioForGesture } from "./audio.ts";
import { getAudioCtx, getMasterGain } from "./web-audio.ts";
import type { SpeechAudio, SpeechPlayback } from "./speech.ts";

export function createBrowserSpeechAudio(): SpeechAudio {
  let disposed = false;
  let context: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let filter: BiquadFilterNode | null = null;
  let gain: GainNode | null = null;
  let active: SpeechPlayback | null = null;
  let waveBuffer: Uint8Array<ArrayBuffer> | null = null;

  const ensure = (): AudioContext => {
    if (context) return context;
    if (disposed) throw new Error("Speech audio disposed");
    ensureAudio();
    context = getAudioCtx();
    if (!context) throw new Error("Web Audio is unavailable");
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
    const master = getMasterGain();
    if (!master) throw new Error("Web Audio master gain is unavailable");
    gain.connect(master);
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
      const audio = ensure();
      if (audio.state !== "running") {
        if (!primeAudioForGesture())
          throw new Error("Speech requires audio activation; click the speech button again");
        await audio.resume();
      }
      if (audio.state !== "running") throw new Error("Speech audio is not running");
    },
    play: (pcm, sampleRate, rate, lowpass, onStart, onEnded) => {
      const audio = ensure();
      stopActive();
      if (audio.state !== "running") throw new Error("Speech audio is not running");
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
      try {
        source.start();
        onStart(duration);
      } catch (error) {
        if (active === playback) active = null;
        playback.stop();
        playback.disconnect();
        throw error;
      }
      return playback;
    },
    unlock: () => {
      const audio = ensure();
      if (audio.state === "suspended") void audio.resume().catch(() => {});
    },
    dispose: () => {
      disposed = true;
      stopActive();
      filter?.disconnect();
      analyser?.disconnect();
      gain?.disconnect();
      context = null;
      analyser = null;
      filter = null;
      gain = null;
      waveBuffer = null;
    },
  };
}

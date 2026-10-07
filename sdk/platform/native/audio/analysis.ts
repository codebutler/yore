import {
  AUDIO_ANALYSIS,
  createAudioSpectrum,
  type AudioAnalysisReader,
} from "../../audio-analysis.ts";

/** Bounded input-side history, indexed by SDL's consumed input frames. This is
 * an observation of submitted PCM, not a hardware/postmix capture. */
export class AudioHistory {
  private samples = new Float32Array(0);
  private written = 0;
  private rate = 0;
  private expectedEnd = 0;

  write(data: Float32Array, rate: number, channels: number, queued: number, now: number) {
    if (rate !== this.rate || queued === 0) {
      this.rate = rate;
      this.written = 0;
      // Retain the submitted queue plus the longest analysis window. Streaming
      // queues are bounded to two seconds; complete finite clips to thirty.
      const capacity =
        Math.ceil(
          Math.max(rate * 2, queued + data.length / channels) +
            (rate * AUDIO_ANALYSIS.waveSize) / 48000,
        ) + 2;
      if (this.samples.length !== capacity) this.samples = new Float32Array(capacity);
    }
    const frames = data.length / channels;
    for (let i = 0; i < frames; i++) {
      const at = i * channels;
      // Web Audio speakers downmix. Nonstandard layouts use discrete channel 0.
      const mono =
        channels === 2
          ? (data[at] + data[at + 1]) / 2
          : channels === 4
            ? (data[at] + data[at + 1] + data[at + 2] + data[at + 3]) / 4
            : channels === 6
              ? Math.SQRT1_2 * (data[at] + data[at + 1]) +
                data[at + 2] +
                0.5 * (data[at + 4] + data[at + 5])
              : data[at];
      this.samples[this.written++ % this.samples.length] = mono;
    }
    this.expectedEnd = now + (queued + frames) / rate;
  }
  clear() {
    this.samples = new Float32Array(0);
    this.written = this.rate = this.expectedEnd = 0;
  }
  addTo(target: Float32Array, queued: number, now: number, gain: number) {
    if (!this.rate || !gain) return;
    if (queued > 0) this.expectedEnd = now + queued / this.rate;
    const cursor =
      this.written - queued + (queued === 0 ? Math.max(0, now - this.expectedEnd) * this.rate : 0);
    const oldest = Math.max(0, this.written - this.samples.length);
    const value = (at: number) =>
      at < oldest || at >= this.written ? 0 : this.samples[at % this.samples.length];
    for (let i = 0; i < target.length; i++) {
      const at = cursor - ((target.length - i) * this.rate) / 48000;
      const left = Math.floor(at),
        fraction = at - left;
      target[i] += gain * (value(left) * (1 - fraction) + value(left + 1) * fraction);
    }
  }
}

export function nativeAudioAnalysis(
  mix: (samples: Float32Array, now: number) => boolean,
  now: () => number,
): AudioAnalysisReader & { invalidate(): void } {
  const spectrum = createAudioSpectrum();
  let epoch = -1;
  let frequency = new Uint8Array(AUDIO_ANALYSIS.frequencySize / 2);
  let wave = new Uint8Array(AUDIO_ANALYSIS.waveSize / 2).fill(128);
  function update() {
    const time = now();
    const next = Math.floor((time * 48000) / 128);
    if (next === epoch) return;
    const samples = new Float32Array(AUDIO_ANALYSIS.waveSize);
    if (!mix(samples, time)) spectrum.reset();
    frequency = spectrum.read(samples);
    // Browser callers request frequencyBinCount samples from the waveform
    // analyser, which copies the first half of its most recent 4096 frames.
    wave = Uint8Array.from(samples.subarray(0, wave.length), (value) =>
      Math.max(0, Math.min(255, Math.floor(128 * (1 + value)))),
    );
    epoch = next;
  }
  return {
    invalidate() {
      epoch = -1;
    },
    frequency() {
      update();
      return frequency.slice();
    },
    wave() {
      update();
      return wave.slice();
    },
  };
}

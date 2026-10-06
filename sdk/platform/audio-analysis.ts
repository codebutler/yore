/** Shared analyser shape and settings. Browser AnalyserNode and native PCM
 * observation both project this contract; visualizations never own DSP. */
export const AUDIO_ANALYSIS = Object.freeze({
  frequencySize: 128,
  waveSize: 4096,
  smoothing: 0.75,
  minDecibels: -100,
  maxDecibels: -30,
});
export interface AudioAnalysisReader {
  frequency(): Uint8Array;
  wave(): Uint8Array;
}

/** Bounded 128-point spectrum. Matches Web Audio's Blackman/normalized DFT,
 * magnitude smoothing and byte scaling, without a device or runtime dependency.
 * https://webaudio.github.io/web-audio-api/#fft-windowing-and-smoothing-over-time
 */
export function createAudioSpectrum() {
  const { frequencySize: size, smoothing, minDecibels, maxDecibels } = AUDIO_ANALYSIS;
  const real = new Float64Array((size * size) / 2);
  const imaginary = new Float64Array(real.length);
  for (let bin = 0; bin < size / 2; bin++)
    for (let i = 0; i < size; i++) {
      const angle = (2 * Math.PI * i) / size;
      const window = (0.42 - 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle)) / size;
      real[bin * size + i] = window * Math.cos(bin * angle);
      imaginary[bin * size + i] = window * Math.sin(bin * angle);
    }
  const previous = new Float64Array(size / 2);
  return {
    reset() {
      previous.fill(0);
    },
    read(samples: Float32Array): Uint8Array<ArrayBuffer> {
      if (samples.length < size) throw new RangeError("Audio analysis window too short");
      const out = new Uint8Array(size / 2);
      for (let bin = 0; bin < out.length; bin++) {
        let re = 0,
          im = 0;
        for (let i = 0; i < size; i++) {
          const value = samples[samples.length - size + i];
          re += value * real[bin * size + i];
          im += value * imaginary[bin * size + i];
        }
        const magnitude = smoothing * previous[bin] + (1 - smoothing) * Math.hypot(re, im);
        previous[bin] = magnitude;
        out[bin] = Math.max(
          0,
          Math.min(
            255,
            Math.floor(
              (255 * (20 * Math.log10(magnitude) - minDecibels)) / (maxDecibels - minDecibels),
            ),
          ),
        );
      }
      return out;
    },
  };
}

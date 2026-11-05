export interface ToneRenderer {
  readonly sampleRate: number;
  readonly frames: number;
  readonly done: boolean;
  read(frames: number): Float32Array<ArrayBuffer>;
}

export function toneDuration(options: ToneRenderOptions): number {
  return options.decay > 0
    ? (options.attack ?? 0.004) + options.decay + (options.tail ?? 0.02)
    : options.duration;
}

/** Render the complete finite effect before handing ownership to an output. */
export function renderTone(
  options: ToneRenderOptions,
  sampleRate = 48000,
  random: () => number = Math.random,
): Float32Array<ArrayBuffer> {
  const source = createToneRenderer(options, sampleRate, 0, random);
  const data = new Float32Array(source.frames);
  let offset = 0;
  while (!source.done) {
    const chunk = source.read(2048);
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

export interface SystemToneOptions {
  readonly frequency: number;
  readonly duration: number;
  readonly volume: number;
  /** An oscillator shape, or "noise": white noise high-passed at `frequency`. */
  readonly waveform: "sine" | "square" | "sawtooth" | "triangle" | "noise";
  readonly decay: number;
  /** Seconds from now before the tone starts. */
  readonly delay?: number;
  /** When to start, on the audio clock (`audioNow()`); wins over `delay`. A
   *  time already past starts it now. */
  readonly at?: number;
  /** Glide exponentially to this frequency over the tone's length. */
  readonly endFrequency?: number;
  /** A noise tone's colour: white (flat) or pink (softer highs). */
  readonly noise?: NoiseColor;
  /** A filter the tone plays through; for noise it replaces the high-pass
   *  at `frequency`. */
  readonly filter?: SystemToneFilter;
}

/** White noise is flat; pink noise loses power toward the highs (rain, paper). */
export type NoiseColor = "white" | "pink";

/** A biquad filter a tone plays through, gliding when given an end. */
export interface SystemToneFilter {
  readonly type: "lowpass" | "highpass" | "bandpass";
  readonly frequency: number;
  readonly endFrequency?: number;
  /** Its resonance (1 when none): narrower and peakier as it grows. */
  readonly q?: number;
}

/** Fills `data` with noise of `color`, from -1 to 1. Pink is Paul Kellet's
 *  economy filter over white: three one-pole stages, -3 dB an octave. */
export function fillNoise(data: Float32Array, color: NoiseColor, random: () => number): void {
  if (color === "white") {
    for (let i = 0; i < data.length; i++) data[i] = random() * 2 - 1;
    return;
  }
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < data.length; i++) {
    const white = random() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.1848) * 0.25));
  }
}

/** Authored one-shot envelopes; omitted fields retain the system tone sound. */
export interface ToneRenderOptions extends SystemToneOptions {
  readonly attack?: number;
  readonly linearAttack?: boolean;
  readonly tail?: number;
  readonly glideDuration?: number;
  /** A finite noise source can end before its envelope (paper/card effects). */
  readonly sourceDuration?: number;
}

const TAU = 2 * Math.PI;

/** Polynomial corrections across a discontinuity suppress aliased harmonics
 * in constant work per sample, even for subsonic pitches. */
function polyBlep(phase: number, step: number): number {
  if (phase < step) {
    const t = phase / step;
    return 2 * t - t * t - 1;
  }
  if (phase > 1 - step) {
    const t = (phase - 1) / step;
    return t * t + 2 * t + 1;
  }
  return 0;
}
function polyBlamp(phase: number, step: number): number {
  if (phase < step) return (1 - phase / step) ** 3 / 3;
  if (phase > 1 - step) return (1 + (phase - 1) / step) ** 3 / 3;
  return 0;
}

/** Web Audio sine-series phases and Gibbs-peak normalization. Polynomial
 * band limiting replaces host-specific oscillator tables without aliasing
 * the naive native square/saw discontinuities into the audible spectrum.
 * https://www.w3.org/TR/webaudio/#oscillatornode
 */
function wave(shape: SystemToneOptions["waveform"], phase: number, hz: number, rate: number) {
  if (hz >= rate / 2) return 0;
  if (shape === "sine") return Math.sin(TAU * phase);
  const step = hz / rate;
  const shifted = phase < 0.5 ? phase + 0.5 : phase - 0.5;
  if (shape === "square")
    return ((phase < 0.5 ? 1 : -1) + polyBlep(phase, step) - polyBlep(shifted, step)) * 0.8489;
  if (shape === "sawtooth") return (2 * shifted - 1 - polyBlep(shifted, step)) * 0.8489;
  return (
    1 -
    4 * Math.abs(((phase + 0.25) % 1) - 0.5) -
    4 * step * polyBlamp((phase + 0.75) % 1, step) +
    4 * step * polyBlamp((phase + 0.25) % 1, step)
  );
}

/** Pure, incremental mono PCM. Randomness and the scheduling clock are inputs;
 * chunk boundaries never reset oscillator, noise, filter or envelope state. */
export function createToneRenderer(
  options: ToneRenderOptions,
  sampleRate = 48000,
  now = 0,
  random: () => number = Math.random,
): ToneRenderer {
  const { frequency, waveform, volume, duration, decay } = options;
  const attack = options.attack ?? 0.004;
  const tail = options.tail ?? 0.02;
  const length = toneDuration(options);
  const delay = Math.max(0, options.at !== undefined ? options.at - now : (options.delay ?? 0));
  const end = options.endFrequency ?? frequency;
  const glideLength = options.glideDuration ?? (decay > 0 ? attack + decay : duration);
  const filter =
    options.filter ??
    (waveform === "noise"
      ? {
          type: "highpass" as const,
          frequency,
          endFrequency: end,
          q: 1,
        }
      : undefined);
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate < 4000 ||
    sampleRate > 192000 ||
    ![
      frequency,
      end,
      volume,
      duration,
      decay,
      attack,
      tail,
      delay,
      now,
      glideLength,
      options.at ?? 0,
      options.delay ?? 0,
      options.sourceDuration ?? 0,
    ].every(Number.isFinite) ||
    frequency <= 0 ||
    end <= 0 ||
    duration < 0 ||
    decay < 0 ||
    attack <= 0 ||
    tail < 0 ||
    glideLength < 0 ||
    (options.sourceDuration ?? 0) < 0 ||
    volume < 0 ||
    volume > 1 ||
    !["sine", "square", "sawtooth", "triangle", "noise"].includes(waveform) ||
    !["white", "pink"].includes(options.noise ?? "white") ||
    (filter &&
      (!["lowpass", "highpass", "bandpass"].includes(filter.type) ||
        ![filter.frequency, filter.endFrequency ?? filter.frequency, filter.q ?? 1].every(
          Number.isFinite,
        ) ||
        filter.frequency <= 0 ||
        (filter.endFrequency ?? filter.frequency) <= 0 ||
        (filter.q ?? 1) <= 0))
  )
    throw new RangeError("Invalid system tone");
  if (length + delay > 30) throw new RangeError("System tone exceeds thirty seconds");
  const noise =
    waveform === "noise"
      ? new Float32Array(Math.min(sampleRate, Math.ceil(length * sampleRate)))
      : null;
  if (noise) fillNoise(noise, options.noise ?? "white", random);
  const start = Math.ceil(delay * sampleRate);
  const count = length === 0 ? 0 : start + Math.ceil(length * sampleRate);
  const peak = Math.max(volume, 0.0001);
  const decayStep = decay > 0 ? (0.0001 / peak) ** (1 / (decay * sampleRate)) : 1;
  let decayAmplitude: number | undefined;
  let index = 0,
    phase = 0,
    x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  return {
    sampleRate,
    frames: count,
    get done() {
      return index >= count;
    },
    read(frames) {
      if (!Number.isInteger(frames) || frames < 1 || frames > 2048)
        throw new RangeError("PCM synthesis chunks must contain 1–2048 frames");
      const data = new Float32Array(Math.min(frames, count - index));
      for (let i = 0; i < data.length; i++, index++) {
        if (index < start) continue;
        const t = (index - start) / sampleRate;
        const progress = glideLength > 0 ? Math.min(t / glideLength, 1) : 1;
        const hz = end === frequency ? frequency : frequency * (end / frequency) ** progress;
        let sample =
          options.sourceDuration !== undefined && t >= options.sourceDuration
            ? 0
            : noise
              ? (noise[(index - start) % noise.length] ?? 0)
              : wave(waveform, phase, hz, sampleRate);
        phase = (phase + hz / sampleRate) % 1;
        if (filter) {
          // Web Audio interprets low/high-pass Q in dB; band-pass Q is linear.
          const cutoff = Math.min(
            sampleRate * 0.49999,
            filter.frequency *
              ((filter.endFrequency ?? filter.frequency) / filter.frequency) ** progress,
          );
          const w = (TAU * cutoff) / sampleRate,
            cos = Math.cos(w);
          const q = filter.q ?? 1;
          const alpha = Math.sin(w) / (2 * (filter.type === "bandpass" ? q : 10 ** (q / 20)));
          const a0 = 1 + alpha;
          const b0 =
            filter.type === "bandpass"
              ? alpha
              : (1 + (filter.type === "highpass" ? cos : -cos)) / 2;
          const b1 =
            filter.type === "bandpass" ? 0 : filter.type === "highpass" ? -(1 + cos) : 1 - cos;
          const b2 = filter.type === "bandpass" ? -alpha : b0;
          const value = (b0 * sample + b1 * x1 + b2 * x2 + 2 * cos * y1 - (1 - alpha) * y2) / a0;
          x2 = x1;
          x1 = sample;
          y2 = y1;
          y1 = value;
          sample = value;
        }
        let amplitude = volume;
        if (decay > 0) {
          if (t < attack) {
            amplitude = options.linearAttack
              ? (volume * t) / attack
              : 0.0001 * (peak / 0.0001) ** (t / attack);
          } else if (t >= attack + decay) {
            amplitude = 0.0001;
          } else {
            // One exponent at the first decay sample, then the exact per-sample
            // ratio. No repeated pow() over the long body of a chime.
            decayAmplitude ??= peak * (0.0001 / peak) ** ((t - attack) / decay);
            amplitude = decayAmplitude;
            decayAmplitude *= decayStep;
          }
        }
        data[i] = volume === 0 ? 0 : sample * amplitude;
      }
      return data;
    },
  };
}

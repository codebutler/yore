import type { PcmSource } from "./audio-host.ts";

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

/** Web Audio's sine-series phases, with harmonics above Nyquist removed.
 * Recurrence avoids a sin() per harmonic. The finite series normalization
 * preserves the built-in oscillator's Gibbs-peak normalization.
 * https://www.w3.org/TR/webaudio/#oscillatornode
 */
function wave(shape: SystemToneOptions["waveform"], phase: number, hz: number, rate: number) {
  const angle = TAU * phase;
  const sine = Math.sin(angle);
  if (shape === "sine") return sine;
  const cosine = Math.cos(angle);
  let sn = sine,
    cn = cosine,
    sum = 0;
  const harmonics = Math.min(2048, Math.ceil(rate / (2 * hz)) - 1);
  for (let n = 1; n <= harmonics; n++) {
    if (shape === "sawtooth") sum += ((n % 2 ? 1 : -1) * sn) / n;
    else if (n % 2) sum += shape === "square" ? sn / n : ((n % 4 === 1 ? 1 : -1) * sn) / (n * n);
    const next = sn * cosine + cn * sine;
    cn = cn * cosine - sn * sine;
    sn = next;
  }
  return (
    sum *
    (shape === "triangle" ? 8 / Math.PI ** 2 : ((shape === "square" ? 4 : 2) / Math.PI) * 0.8489)
  );
}

/** Pure, incremental mono PCM. Randomness and the scheduling clock are inputs;
 * chunk boundaries never reset oscillator, noise, filter or envelope state. */
export function createToneRenderer(
  options: ToneRenderOptions,
  sampleRate = 48000,
  now = 0,
  random: () => number = Math.random,
): PcmSource {
  const { frequency, waveform, volume, duration, decay } = options;
  const attack = options.attack ?? 0.004;
  const tail = options.tail ?? 0.02;
  const length = decay > 0 ? attack + decay + tail : duration;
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
  const noise = waveform === "noise" ? new Float32Array(sampleRate) : null;
  if (noise) fillNoise(noise, options.noise ?? "white", random);
  const start = Math.ceil(delay * sampleRate);
  const count = length === 0 ? 0 : start + Math.ceil(length * sampleRate);
  let index = 0,
    phase = 0,
    x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  return {
    sampleRate,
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
        const hz = frequency * (end / frequency) ** progress;
        let sample =
          options.sourceDuration !== undefined && t >= options.sourceDuration
            ? 0
            : noise
              ? noise[(index - start) % noise.length]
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
          const peak = Math.max(volume, 0.0001);
          amplitude =
            t < attack
              ? options.linearAttack
                ? (volume * t) / attack
                : 0.0001 * (peak / 0.0001) ** (t / attack)
              : peak * (0.0001 / peak) ** Math.min((t - attack) / decay, 1);
        }
        data[i] = volume === 0 ? 0 : sample * amplitude;
      }
      return data;
    },
  };
}

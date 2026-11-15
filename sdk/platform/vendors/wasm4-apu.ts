// WASM-4's four-channel APU, rendered as PCM in the cartridge worker. The
// original v2.7.1 worklet uses the same 44.1 kHz sample clock and 60 Hz tick
// envelope; keeping synthesis here makes browser and native playback agree.
export const WASM4_AUDIO_RATE = 44_100;
const SAMPLES_PER_TICK = WASM4_AUDIO_RATE / 60;
const SHORT_RELEASE = Math.floor(WASM4_AUDIO_RATE / 1_000);

interface Channel {
  frequency: number;
  targetFrequency: number;
  start: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  endTick: number;
  sustainVolume: number;
  peakVolume: number;
  phase: number;
  pan: number;
  duty: number;
  noiseSeed: number;
  noiseValue: number;
}

function channel(): Channel {
  return {
    frequency: 0,
    targetFrequency: 0,
    start: 0,
    attack: 0,
    decay: 0,
    sustain: 0,
    release: 0,
    endTick: 0,
    sustainVolume: 0,
    peakVolume: 0,
    phase: 0,
    pan: 0,
    duty: 0.25,
    noiseSeed: 1,
    noiseValue: 0,
  };
}

function note(value: number): number {
  return Math.pow(2, ((value & 255) + (value >>> 8) / 256 - 69) / 12) * 440;
}

function ramp(from: number, to: number, at: number, start: number, end: number): number {
  if (at >= end) return to;
  return from + ((to - from) * (at - start)) / (end - start);
}

function antialias(phase: number, width: number): number {
  if (phase < width) {
    const t = phase / width;
    return t + t - t * t;
  }
  if (phase > 1 - width) {
    const t = (phase - (1 - width)) / width;
    return 1 - (t + t - t * t);
  }
  return 1;
}

export class Wasm4Apu {
  readonly #channels = Array.from({ length: 4 }, channel);
  #sample = 0;
  #tick = 0;

  tone(frequency: number, duration: number, volume: number, flags: number): void {
    const index = flags & 3;
    const voice = this.#channels[index];
    if (!voice) throw new Error("WASM-4 tone channel is missing");
    const first = frequency & 0xffff;
    const second = (frequency >>> 16) & 0xffff;
    const sustain = duration & 255;
    const release = (duration >>> 8) & 255;
    const decay = (duration >>> 16) & 255;
    const attack = (duration >>> 24) & 255;
    if (this.#sample > voice.release && this.#tick !== voice.endTick)
      voice.phase = index === 2 ? 0.25 : 0;
    const noteMode = (flags & 64) !== 0;
    voice.frequency = noteMode ? note(first) : first;
    voice.targetFrequency = second ? (noteMode ? note(second) : second) : 0;
    voice.start = this.#sample;
    voice.attack = voice.start + attack * SAMPLES_PER_TICK;
    voice.decay = voice.attack + decay * SAMPLES_PER_TICK;
    voice.sustain = voice.decay + sustain * SAMPLES_PER_TICK;
    voice.release = voice.sustain + release * SAMPLES_PER_TICK;
    voice.endTick = this.#tick + attack + decay + sustain + release;
    voice.pan = (flags >>> 4) & 3;
    const scale = index === 2 ? 0.25 : 0.15;
    voice.sustainVolume = (scale * Math.min(volume & 255, 100)) / 100;
    const peak = Math.min((volume >>> 8) & 255, 100);
    voice.peakVolume = peak ? (scale * peak) / 100 : scale;
    if (index <= 1)
      voice.duty = ((flags >>> 2) & 3) === 0 ? 0.125 : (flags & 12) === 8 ? 0.5 : 0.25;
    if (index === 2 && release === 0) voice.release += SHORT_RELEASE;
  }

  /** One cartridge update advances the original worklet's tick clock. */
  tick(): void {
    this.#tick++;
  }

  active(): boolean {
    return this.#channels.some(
      (voice) => this.#sample < voice.release || this.#tick === voice.endTick,
    );
  }

  render(frames = SAMPLES_PER_TICK): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    for (let index = 0; index < frames; index++, this.#sample++) {
      // The worklet mixes voices at JS number precision, then rounds once
      // when storing the final sample in its Float32Array output buffers.
      let leftSample = 0;
      let rightSample = 0;
      for (const [number, voice] of this.#channels.entries()) {
        if (this.#sample >= voice.release && this.#tick !== voice.endTick) continue;
        const frequency = voice.targetFrequency
          ? ramp(voice.frequency, voice.targetFrequency, this.#sample, voice.start, voice.release)
          : voice.frequency;
        const volume =
          this.#sample >= voice.sustain && voice.release - voice.sustain > SHORT_RELEASE
            ? ramp(voice.sustainVolume, 0, this.#sample, voice.sustain, voice.release)
            : this.#sample >= voice.decay
              ? voice.sustainVolume
              : this.#sample >= voice.attack
                ? ramp(
                    voice.peakVolume,
                    voice.sustainVolume,
                    this.#sample,
                    voice.attack,
                    voice.decay,
                  )
                : ramp(0, voice.peakVolume, this.#sample, voice.start, voice.attack);
        let sample: number;
        if (number === 3) {
          voice.phase += (frequency * frequency) / 1_000_000;
          while (voice.phase > 0) {
            voice.phase--;
            let seed = voice.noiseSeed;
            seed ^= seed >> 7;
            seed ^= seed << 9;
            seed ^= seed >> 13;
            voice.noiseSeed = seed;
            voice.noiseValue = ((seed & 1) << 1) - 1;
          }
          sample = volume * voice.noiseValue;
        } else {
          const step = frequency / WASM4_AUDIO_RATE;
          let phase = voice.phase + step;
          if (phase >= 1) phase--;
          voice.phase = phase;
          if (number === 2) sample = volume * (2 * Math.abs(2 * phase - 1) - 1);
          else {
            const high = phase < voice.duty;
            const normalized = high ? phase / voice.duty : (phase - voice.duty) / (1 - voice.duty);
            const width = high ? step / voice.duty : step / (1 - voice.duty);
            sample = (high ? volume : -volume) * antialias(normalized, width);
          }
        }
        if (voice.pan !== 2) leftSample += sample;
        if (voice.pan !== 1) rightSample += sample;
      }
      left[index] = leftSample;
      right[index] = rightSample;
    }
    return [left, right];
  }
}

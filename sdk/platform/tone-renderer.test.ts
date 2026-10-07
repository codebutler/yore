import { expect, test } from "bun:test";
import { createToneRenderer, type ToneRenderOptions } from "./tone-renderer.ts";

const defaults: ToneRenderOptions = {
  frequency: 1000,
  duration: 0.1,
  volume: 0.5,
  waveform: "sine",
  decay: 0,
};
function seeded() {
  let state = 1;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}
function render(options: Partial<ToneRenderOptions> = {}, chunk = 2048, now = 0) {
  const source = createToneRenderer({ ...defaults, ...options }, 48000, now, seeded());
  const values: number[] = [];
  while (!source.done) values.push(...source.read(chunk));
  return Float32Array.from(values);
}
function rms(data: Float32Array) {
  return Math.sqrt(data.reduce((s, x) => s + x * x, 0) / data.length);
}

test("all waveforms, noise colors, glides and filters are deterministic across chunk boundaries", () => {
  for (const waveform of ["sine", "square", "triangle", "sawtooth", "noise"] as const)
    for (const noise of ["white", "pink"] as const) {
      const options = {
        waveform,
        noise,
        endFrequency: 220,
        decay: 0.03,
        filter: { type: "lowpass" as const, frequency: 6000, endFrequency: 300, q: 2 },
      };
      const data = render(options);
      expect(data).toEqual(render(options, 137));
      expect(data.every(Number.isFinite)).toBe(true);
      expect(rms(data)).toBeGreaterThan(0.001);
    }
});

test("sine phase and exponential pitch glide integrate the specified frequency", () => {
  const data = render();
  expect(data.length).toBe(4800);
  for (let i = 0; i < data.length; i++)
    expect(data[i]).toBeCloseTo(0.5 * Math.sin((2 * Math.PI * 1000 * i) / 48000), 6);
  const glide = render({ endFrequency: 2000 });
  let phase = 0;
  for (let i = 0; i < glide.length; i++) {
    expect(glide[i]).toBeCloseTo(0.5 * Math.sin(phase), 6);
    phase += (2 * Math.PI * 1000 * 2 ** (i / 4800)) / 48000;
  }
});

test("waveforms retain Web Audio phases, normalization and harmonic content", () => {
  // At 1 kHz, bin 100 is the fundamental and bin 300 the third harmonic.
  const amplitude = (data: Float32Array, harmonic: number) => {
    let re = 0,
      im = 0;
    for (let i = 0; i < data.length; i++) {
      re += data[i] * Math.cos((2 * Math.PI * 1000 * harmonic * i) / 48000);
      im += data[i] * Math.sin((2 * Math.PI * 1000 * harmonic * i) / 48000);
    }
    return (2 * Math.hypot(re, im)) / data.length;
  };
  for (const waveform of ["square", "sawtooth", "triangle"] as const) {
    const data = render({ waveform });
    expect(data[0]).toBe(0);
    expect(data[1]).toBeGreaterThan(0);
    expect(amplitude(data, 3) / amplitude(data, 1)).toBeCloseTo(
      waveform === "triangle" ? 1 / 9 : 1 / 3,
      2,
    );
    expect(amplitude(data, 2) / amplitude(data, 1)).toBeCloseTo(
      waveform === "sawtooth" ? 0.5 : 0,
      2,
    );
  }
});

test("at wins over delay, past times start now, and silence does not advance synthesis", () => {
  const direct = render();
  const future = render({ at: 10.02, delay: 2 }, 137, 10);
  expect(future.length).toBe(5760);
  expect(future.slice(0, 960).every((x) => x === 0)).toBe(true);
  expect(future.slice(960)).toEqual(direct);
  expect(render({ at: 2, delay: 2 }, 2048, 10)).toEqual(direct);
  expect(render({ delay: 0.02 })).toEqual(future);
});

test("system exponential attack and card linear attack retain their authored envelopes", () => {
  for (const linearAttack of [false, true]) {
    const attack = linearAttack ? 0.005 : 0.004;
    const data = render({ decay: 0.1, attack, linearAttack });
    const i = 60,
      t = i / 48000;
    const gain = linearAttack ? (0.5 * t) / attack : 0.0001 * 5000 ** (t / attack);
    expect(data[i]).toBeCloseTo(gain, 6); // sine is +1 at sample 60
    expect(data.length).toBe(Math.ceil((attack + 0.1 + 0.02) * 48000));
    expect(
      Math.max(...data.slice(Math.ceil((attack + 0.1) * 48000)).map(Math.abs)),
    ).toBeLessThanOrEqual(0.000101);
  }
  expect(render({ volume: 0, decay: 0.1 }).every((x) => x === 0)).toBe(true);
});

test("biquads attenuate rejected frequencies and gliding filters change the signal", () => {
  const plain = rms(render().slice(1000));
  for (const type of ["lowpass", "highpass", "bandpass"] as const) {
    const rejected = render({ filter: { type, frequency: type === "lowpass" ? 100 : 10000 } });
    expect(rms(rejected.slice(1000)) / plain).toBeLessThan(0.11);
  }
  const passed = render({ filter: { type: "bandpass", frequency: 1000, q: 1.2 } });
  expect(rms(passed.slice(1000)) / plain).toBeCloseTo(1, 5);
  expect(render({ filter: { type: "lowpass", frequency: 6000, endFrequency: 100 } })).not.toEqual(
    render({ filter: { type: "lowpass", frequency: 6000 } }),
  );
});

test("bounded duration, input validation and finite source exhaustion", () => {
  for (const options of [
    { duration: 31 },
    { frequency: NaN },
    { at: Infinity },
    { volume: -1 },
    { filter: { type: "lowpass" as const, frequency: 0 } },
  ])
    expect(() => createToneRenderer({ ...defaults, ...options })).toThrow(RangeError);
  const source = createToneRenderer({ ...defaults, duration: 0 });
  expect(source.done).toBe(true);
  expect(source.read(2048).length).toBe(0);
  expect(() => source.read(2049)).toThrow(RangeError);
});

test("fractional phase rounding at a discontinuity never doubles a waveform's peak", () => {
  for (const waveform of ["square", "sawtooth", "triangle"] as const)
    for (const frequency of [4000, 8000, 12000, 23999]) {
      const data = render({ waveform, frequency, volume: 1 });
      expect(Math.max(...data.map(Math.abs))).toBeLessThanOrEqual(1);
    }
});

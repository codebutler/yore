import { test, expect } from "bun:test";
import { VOICES } from "./voices.ts";

test("eight voices with unique ids + labels", () => {
  expect(VOICES.length).toBe(8);
  const ids = new Set(VOICES.map((v) => v.id));
  expect(ids.size).toBe(8);
  expect(VOICES.map((v) => v.id)).toEqual(["kick", "snare", "hatc", "hato", "clap", "tom", "perc", "ride"]);
  for (const v of VOICES) expect(v.label.length).toBeGreaterThan(0);
});

test("every layer is a valid, finite, ordered envelope", () => {
  for (const v of VOICES) {
    expect(v.spec.layers.length).toBeGreaterThan(0);
    for (const l of v.spec.layers) {
      // Exactly one sound source per layer (oscillator or noise).
      expect(!!l.osc !== !!l.noise).toBe(true);
      for (const n of [l.peak, l.attack, l.decay, l.stop]) {
        expect(Number.isFinite(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
      }
      // The envelope must run attack → decay → stop in order.
      expect(l.decay).toBeGreaterThanOrEqual(l.attack);
      expect(l.stop).toBeGreaterThanOrEqual(l.decay - 1e-9);
      if (l.osc) expect(l.osc.freq).toBeGreaterThan(0);
      if (l.filter) expect(l.filter.freq).toBeGreaterThan(0);
      if (l.delay !== undefined) expect(l.delay).toBeGreaterThanOrEqual(0);
    }
  }
});

test("clap retriggers three offset noise bursts", () => {
  const clap = VOICES.find((v) => v.id === "clap");
  expect(clap).toBeDefined();
  const delays = (clap?.spec.layers ?? []).map((l) => l.delay ?? 0).sort((a, b) => a - b);
  // Three bursts at increasing offsets (0 / 12ms / 24ms) + a 0-delay tail.
  expect(delays.filter((d) => d > 0).length).toBe(2);
  expect(Math.max(...delays)).toBeCloseTo(0.024, 5);
});

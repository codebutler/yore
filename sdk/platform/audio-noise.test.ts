// The noise a tone plays (B6): white is flat, pink loses power toward the
// highs. Pure over its random source, so tested headless.
import { expect, test } from "bun:test";
import { fillNoise } from "./tone-renderer.ts";

/** A fixed random stream, so the measurement is repeatable. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** How much of a signal's power is in its fast changes: the mean squared
 *  step between samples over the mean squared sample (2 for white noise,
 *  near 0 for a slow signal). */
function roughness(data: Float32Array): number {
  let steps = 0;
  let power = 0;
  for (let i = 1; i < data.length; i++) {
    steps += (data[i]! - data[i - 1]!) ** 2;
    power += data[i]! ** 2;
  }
  return steps / power;
}

test("white noise is flat; pink noise loses power toward the highs", () => {
  const white = new Float32Array(48000);
  const pink = new Float32Array(48000);
  fillNoise(white, "white", seeded(1));
  fillNoise(pink, "pink", seeded(1));
  expect(roughness(white)).toBeGreaterThan(1.8);
  expect(roughness(pink)).toBeLessThan(0.6);
  for (const data of [white, pink]) {
    expect(Math.max(...data.map(Math.abs))).toBeLessThanOrEqual(1);
    expect(Math.abs(data.reduce((a, b) => a + b, 0) / data.length)).toBeLessThan(0.1);
  }
});

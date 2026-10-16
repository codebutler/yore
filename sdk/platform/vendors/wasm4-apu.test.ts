import { expect, test } from "bun:test";
import { Wasm4Apu, WASM4_AUDIO_RATE } from "./wasm4-apu.ts";

test("WASM-4 tone renders at the cartridge clock and expires after release", () => {
  const apu = new Wasm4Apu();
  apu.tone(440, 2 | (2 << 8), 100, 0);
  apu.tick();
  const [left, right] = apu.render();
  expect(left.length).toBe(WASM4_AUDIO_RATE / 60);
  expect([...left]).toEqual([...right]);
  expect(Math.max(...left)).toBeGreaterThan(0);
  expect(Math.min(...left)).toBeLessThan(0);
  for (let index = 0; index < 4; index++) {
    apu.tick();
    apu.render();
  }
  expect(apu.active()).toBe(false);
  expect(apu.render()[0].every((sample) => sample === 0)).toBe(true);
});

test("WASM-4 pan flags isolate the requested stereo side", () => {
  const apu = new Wasm4Apu();
  apu.tone(440, 2, 100, 1 << 4);
  apu.tick();
  const [left, right] = apu.render(100);
  expect(left.some((sample) => sample !== 0)).toBe(true);
  expect(right.every((sample) => sample === 0)).toBe(true);
});

test("mixed voices round only after the full sample, as in the vendored worklet", () => {
  const apu = new Wasm4Apu();
  apu.tone(440, 2 | (2 << 8), 100, 0);
  apu.tick();
  apu.render();
  apu.tone(440, 2, 100, 1 << 4);
  apu.tick();
  apu.render();
  apu.tone(1000, 2, 100, 3);
  apu.tick();
  const [left, right] = apu.render();
  expect(Array.from(left.slice(0, 8))).toEqual([
    0, 0, -0.30000001192092896, 0, -0.30000001192092896, 0, 0, -0.30000001192092896,
  ]);
  expect(Array.from(right.slice(0, 4))).toEqual([
    0.15000000596046448, 0.15000000596046448, -0.15000000596046448, 0.15000000596046448,
  ]);
});

import { expect, test } from "bun:test";
import {
  framePacingDelay,
  initialCapturePressure,
  nextCapturePressure,
} from "./capture-pressure.ts";

test("sustained slow capture reduces resolution without oscillating", () => {
  let pressure = initialCapturePressure();
  for (const now of [100, 200, 300]) pressure = nextCapturePressure(pressure, 110, now, true);
  expect(pressure.scale).toBe(0.75);
  for (const now of [400, 500, 600]) pressure = nextCapturePressure(pressure, 110, now, true);
  expect(pressure.scale).toBe(0.75);
  for (const now of [3400, 3500, 3600]) pressure = nextCapturePressure(pressure, 110, now, true);
  expect(pressure.scale).toBe(0.5);
  for (let i = 0; i < 30; i++) pressure = nextCapturePressure(pressure, 30, 3700 + i * 100, true);
  expect(pressure.scale).toBe(0.5);
  for (let i = 0; i < 30; i++) pressure = nextCapturePressure(pressure, 30, 14_000 + i * 100, true);
  expect(pressure.scale).toBe(0.75);
});

test("non-scalable sources stay at full resolution and ACK backpressure supplies pacing", () => {
  const slow = nextCapturePressure(initialCapturePressure(), 200, 100, false);
  expect(slow.scale).toBe(1);
  expect(framePacingDelay(20)).toBe(47);
  expect(framePacingDelay(100)).toBe(0);
});

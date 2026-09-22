import { expect, test } from "bun:test";
import { BOOT_PHASES, bootFloorRemaining, phaseFraction, phaseLabel } from "./boot-readout.ts";

test("fractions are monotonic and end at 1", () => {
  const f = BOOT_PHASES.map(([id]) => phaseFraction(id));
  expect(f[0]).toBe(0);
  expect(f[f.length - 1]).toBe(1);
  for (let i = 1; i < f.length; i++) expect(f[i]!).toBeGreaterThan(f[i - 1]!);
});

test("labels come from the phase table", () => {
  expect(phaseLabel("vfs")).toBe("MOUNTING YOREFS");
  expect(phaseLabel("desktop")).toBe("DESKTOP");
});

test("floor holds until 1200ms, skip bypasses", () => {
  expect(bootFloorRemaining(1000, 1500, false)).toBe(700);
  expect(bootFloorRemaining(1000, 2500, false)).toBe(0);
  expect(bootFloorRemaining(1000, 1500, true)).toBe(0);
});

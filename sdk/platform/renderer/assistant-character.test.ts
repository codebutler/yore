import { expect, test } from "bun:test";
import {
  assistantMouthColors,
  assistantMouthColumnHalves,
  assistantMouthPathD,
  waveformIsSilent,
} from "./assistant-character.ts";

test("mouth is an SVG path over the CSS robot, not a canvas", async () => {
  const source = await Bun.file(new URL("./assistant-character.ts", import.meta.url)).text();
  expect(source).toContain("img/icons/noun-project/robot.svg");
  expect(source).toContain("createElementNS");
  expect(source).toContain("mask-composite:subtract");
  expect(source).not.toContain('createElement("canvas")');
  expect(source).toContain("invalidateHostedDescendant");
});

test("mouth path traces a closed lip from column halves", () => {
  const d = assistantMouthPathD([2, 3, 2], 23, 13);
  expect(d.startsWith("M")).toBe(true);
  expect(d.endsWith("Z")).toBe(true);
  expect(d).toContain("L");
});

test("idle mouth is a slit; a loud frame opens the center", () => {
  const idle = assistantMouthColumnHalves(null);
  const loud = assistantMouthColumnHalves(Array.from({ length: 32 }, () => 0));
  const mid = Math.floor(idle.length / 2);
  expect(idle[mid]).toBeLessThan(3.6);
  expect(loud[mid]).toBeGreaterThan(idle[mid] + 2);
});

test("silent speaking buffer still chatters across time", () => {
  const silent = Array.from({ length: 16 }, () => 128);
  expect(waveformIsSilent(silent)).toBe(true);
  expect(waveformIsSilent([128, 40, 128])).toBe(false);
  const a = assistantMouthColumnHalves(silent, { nowMs: 0 });
  const b = assistantMouthColumnHalves(silent, { nowMs: 71 });
  const drift = a.reduce((max, half, index) => Math.max(max, Math.abs(half - b[index])), 0);
  expect(drift).toBeGreaterThan(0.8);
});

test("mouth lip mixes silhouette and hole so dark-mode accent cannot hide it", () => {
  const dark = assistantMouthColors({
    bgWindow: "#151e2c",
    fg: "180 215 255",
    accent: "120 180 255",
  });
  expect(dark.fill).toBe("#151e2c");
  expect(dark.stroke).toBe("color-mix(in srgb, rgb(180 215 255) 45%, #151e2c)");
  expect(dark.stroke).not.toContain("120 180 255");
});

test("mouth falls back to accent when foreground is missing", () => {
  const colors = assistantMouthColors({
    bgWindow: "  ",
    fg: "",
    accent: "40 70 140",
  });
  expect(colors.fill).toBe("#f2f6fa");
  expect(colors.stroke).toBe("rgb(40 70 140)");
});

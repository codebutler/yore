import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Paint } from "../../gui/drawing.ts";
import { makePainter } from "../../gui/internal/painters.ts";
import { themePalette } from "../theme-palette.ts";
import { KitSurface } from "./canvaskit-surface.ts";
import { registerSurface, unregisterSurface } from "./surfaces.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function surface(scheme: "light" | "dark" = "light", density = 1) {
  const s = new KitSurface(
    kit,
    (w, h) => kit.MakeSurface(w, h),
    { width: 20, height: 10, density },
    { colorScheme: scheme, palette: themePalette(scheme) },
    new Map(),
  );
  registerSurface(1, s);
  return s;
}

function pixel(s: KitSurface, x: number, y: number, width = 20): number[] {
  const px = s.snapshot()!;
  const i = (y * width + x) * 4;
  return Array.from(px.subarray(i, i + 4));
}

test("a Painter draws on the surface it names; theme colours resolve at draw time", () => {
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  p.clear(Color.hex("#102030"));
  p.drawRect(10, 0, 10, 10, new Paint().color(Color.accent));
  expect(s.flush()).toBe(true);
  expect(pixel(s, 2, 5)).toEqual([0x10, 0x20, 0x30, 255]);
  const [r, g, b] = themePalette("light").accent.rgb;
  expect(pixel(s, 15, 5)).toEqual([r, g, b, 255]);
  unregisterSurface(1);
  s.dispose();
});

test("an adaptive colour follows the mode; a new appearance repaints it", () => {
  const s = surface("dark");
  makePainter(1, 1, 20, 10, 1).clear(Color.adaptive("#ffffff", "#000000"));
  s.flush();
  expect(pixel(s, 0, 0)).toEqual([0, 0, 0, 255]);
  s.appearance({ colorScheme: "light", palette: themePalette("light") });
  makePainter(1, 2, 20, 10, 1).clear(Color.adaptive("#ffffff", "#000000"));
  s.flush();
  expect(pixel(s, 0, 0)).toEqual([255, 255, 255, 255]);
  unregisterSurface(1);
  s.dispose();
});

test("each frame starts transparent; a painter from a shown frame is refused", () => {
  const s = surface();
  const first = makePainter(1, 1, 20, 10, 1);
  first.drawRect(0, 0, 20, 10, new Paint().color(Color.hex("#ff0000")));
  s.flush();
  expect(() => first.drawRect(0, 0, 1, 1, new Paint())).toThrow(/frame has ended/);
  makePainter(1, 2, 20, 10, 1).drawCircle(15, 5, 2, new Paint());
  s.flush();
  expect(pixel(s, 1, 1)[3]).toBe(0);
  unregisterSurface(1);
  s.dispose();
});

test("the device scale is applied under the painter's pixels", () => {
  const s = surface("light", 2);
  const p = makePainter(1, 1, 20, 10, 2);
  p.drawRect(10, 0, 10, 10, new Paint().color(Color.hex("#00ff00")));
  s.flush();
  expect(pixel(s, 25, 5, 40)).toEqual([0, 255, 0, 255]);
  expect(pixel(s, 15, 5, 40)[3]).toBe(0);
  unregisterSurface(1);
  s.dispose();
});

test("a surface this thread does not hold names the fix", () => {
  expect(() => makePainter(99, 1, 1, 1, 1).clear()).toThrow(/Paint event/);
});

test("a translucent Color paints at its opacity (times the paint's alpha)", () => {
  const s = surface();
  const p = makePainter(1, 1, 20, 10, 1);
  p.drawRect(0, 0, 10, 10, new Paint().color(Color.hex("#ff0000").withOpacity(0.5)));
  p.drawRect(10, 0, 10, 10, new Paint().color(Color.accent.withOpacity(0.5)).alpha(0.5));
  s.flush();
  const [red, , , redAlpha] = pixel(s, 2, 5);
  expect(redAlpha).toBeGreaterThanOrEqual(126);
  expect(redAlpha).toBeLessThanOrEqual(129);
  expect(red).toBeGreaterThan(0);
  const quarter = pixel(s, 15, 5)[3];
  expect(quarter).toBeGreaterThanOrEqual(62);
  expect(quarter).toBeLessThanOrEqual(66);
  unregisterSurface(1);
  s.dispose();
});

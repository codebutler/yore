import { expect, test } from "bun:test";
import { radialGeometry, radialRamp } from "./radial-gradient.ts";
import type { RgbColor, ThemeColor } from "./types.ts";
const black: RgbColor = { rgb: [0, 0, 0], opacity: 1 };
const white: RgbColor = { rgb: [255, 255, 255], opacity: 1 };
const color = (value: ThemeColor): RgbColor => {
  if (!("rgb" in value)) throw new Error("Unexpected color");
  return value;
};

test("radial stops fill missing runs and clamp decreasing positions", () => {
  const ramp = radialRamp(
    [
      { color: black },
      { color: white, position: 20 },
      { color: black },
      { color: white, position: 80 },
      { color: black, position: 50 },
      { color: white },
    ],
    color,
  );
  expect(ramp.stops.map((stop) => stop.position)).toEqual([0, 0.2, 0.5, 0.8, 0.8, 1]);
});

test("negative stops interpolate at the center and stops beyond 100 extend the radius", () => {
  const ramp = radialRamp(
    [
      { color: black, position: -100 },
      { color: white, position: 200 },
    ],
    color,
  );
  expect(ramp.extent).toBe(2);
  expect(ramp.stops[0]).toEqual({ position: 0, color: { rgb: [85, 85, 85], opacity: 1 } });
  expect(ramp.stops[1].position).toBe(1);
  expect(
    radialRamp(
      [
        { color: black, position: -50 },
        { color: white, position: -10 },
      ],
      color,
    ).stops,
  ).toEqual([
    { position: 0, color: white },
    { position: 1, color: white },
  ]);
});

test("circle and ellipse use the farthest corner from the authored center", () => {
  const rect = { left: 0, top: 0, right: 80, bottom: 40, width: 80, height: 40 };
  const stops = [{ color: black }, { color: white }];
  expect(radialGeometry({ shape: "circle", center: [50, 50], stops }, rect).rx).toBeCloseTo(
    Math.sqrt(2000),
  );
  expect(radialGeometry({ shape: "ellipse", center: [25, 25], stops }, rect)).toEqual({
    x: 20,
    y: 10,
    rx: 60 * Math.SQRT2,
    ry: 30 * Math.SQRT2,
  });
});
